import { useEffect, useRef, useState } from "react";
import { formatUnits, hexlify, toUtf8Bytes, verifyMessage } from "ethers";
import { useTracker } from "./ClaimTracker.jsx";
import { isProduction, savedReport, normalize, reference, ReportError, same, statement, storageKey, types, unavailable, validateReceipt, windowSeconds } from "./claim-request.mjs";
import "./ClaimForm.css";
import { EvidencePicker, useEvidence } from "./ClaimEvidence.jsx";

const short=v=>v.slice(0,8)+"…"+v.slice(-6);
const amount=v=>formatUnits(v,6).replace(/\.0$/, "");
const when=t=>new Date(t*1000).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
const localInput=t=>{
  const d=new Date(t*1000);
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,19);
};
const now=()=>Math.floor(Date.now()/1000);
const empty={category:"",loss:"",incident:"",description:"",evidence:"",agreed:false};

function DataRow({name,children}) {
  return <div className="cf-field"><dt>{name}</dt><dd>{children}</dd></div>;
}
function Status({children}) {
  return <div className="cf-info" role="status">{children}</div>;
}

export default function ClaimForm({wallet,connectWallet,connecting,getProvider,ensureNetwork,purchaseHash,onTrack,onBuy}) {
  const {data,error,busy,refresh}=useTracker();
  const [selected,setSelected]=useState(purchaseHash || "");
  const [form,setForm]=useState(empty);
  const attachments=useEvidence();
  const fileBusy=attachments.reading||!!attachments.error;
  const [review,setReview]=useState(false);
  const [sending,setSending]=useState("");
  const [problem,setProblem]=useState("");
  const [result,setResult]=useState(null);
  const inFlight=useRef(false);
  const mounted=useRef(true);
  const heading=useRef(null);
  const selectedTx=selected.toLowerCase();
  const previousWallet=useRef(wallet);
  useEffect(()=>{
    if(previousWallet.current&&!same(previousWallet.current,wallet)){
      attachments.reset();setReview(false);setForm(empty);setProblem("");
    }
    previousWallet.current=wallet;
  },[wallet]);
  const rows=data?.rows || [];
  const row=rows.find(r=>r.purchase.hash===selectedTx);
  const owned=r=>same(wallet,r.recipient);
  const active=rows.filter(r=>!unavailable(r,now()));
  const choices=wallet ? active.filter(owned) : active;
  const stale=!!error || data?.behind>0 || (data && now()-data.time>180);
  const blocked=row && unavailable(row,now());
  const local=row && savedReport(row);
  const problemText=problem || (stale ? "The tracker is out of date. Refresh the records to continue." : "");
  const preview=!isProduction(window.location.hostname);
  const complete=result || local;
  const allowed=row && !blocked && !complete;
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);
  useEffect(()=>{
    if (review || result) {heading.current?.focus({preventScroll:true});window.scrollTo({top:0,behavior:"instant"});}
  },[review,result]);
  function change(name,value) {
    setForm(old=>({...old,[name]:value})); setProblem("");
  }
  function choose(value) {
    attachments.reset();
    setSelected(value);setProblem("");setReview(false);setResult(null);setForm(empty);
    window.history.replaceState(null,"","#submit-claim"+(value?"/"+value:""));
  }
  function build() {
    const time=now();
    const report=normalize({
      coverageId:row.id,purchaseHash:row.purchase.hash,recipient:row.recipient,category:form.category,
      incidentTime:Math.floor(new Date(form.incident).getTime()/1000),loss:form.loss.trim(),description:form.description,
      evidence:form.evidence,signedAt:time,agreed:form.agreed,...attachments.metadata,
    },time);
    validateReceipt(report,row,time);
    return report;
  }
  function confirm(e) {
    e.preventDefault();
    if(fileBusy)return;
    try {build();setProblem("");setReview(true);}
    catch(err) {setProblem(err.message);}
  }
  async function submit() {
    if(inFlight.current || stale || !allowed || !owned(row) || fileBusy) return;
    inFlight.current=true;
    setProblem("");
    try {
      setSending("Checking wallet…");
      const provider=getProvider();
      if(!provider) throw new ReportError("Open SafeFi in your wallet browser or install a compatible wallet extension.");
      await ensureNetwork(provider);
      const checkAccount=async()=>{
        const [accounts,chain]=await Promise.all([provider.request({method:"eth_accounts"}),provider.request({method:"eth_chainId"})]);
        if(!mounted.current || !same(accounts?.[0],row.recipient) || Number(chain)!==97)
          throw new ReportError("Switch to the original recipient account on BSC Testnet and try again.");
      };
      await checkAccount();
      const report=build();
      const message=statement(report,window.location.origin);
      setSending("Check the message in your wallet…");
      const signature=await provider.request({method:"personal_sign",params:[hexlify(toUtf8Bytes(message)),row.recipient]});
      await checkAccount();
      if(!same(verifyMessage(message,signature),row.recipient)) throw new ReportError("The wallet signature did not match the recipient.");
      setSending(report.files?"Uploading evidence and report…":"Sending for review…");
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),report.files?90000:30000);
      let payload;
      try {
        const res=await fetch("/.netlify/functions/submit-claim",{method:"POST",signal:controller.signal,
          headers:{"Content-Type":"application/json"},body:JSON.stringify({report,signature,...attachments.payload})});
        if(res.status===413)throw new ReportError("Files are too large. Edit the report and try smaller copies.");
        if(res.status===429) throw new ReportError("Please wait a minute before trying again.");
        payload=await res.json();
        if(!res.ok) throw new ReportError(payload.error || "The report was not accepted. Check the details and try again.");
        if(![200,201].includes(res.status) || payload.reference!==reference(row.id) ||
          !Number.isFinite(Date.parse(payload.receivedAt)) || typeof payload.duplicate!=="boolean") throw Error();
      } finally {clearTimeout(timeout);}
      const acknowledgement={reference:payload.reference,receivedAt:payload.receivedAt};
      try {localStorage.setItem(storageKey(row),JSON.stringify(acknowledgement));} catch { /* reference still visible */ }
      setResult({...acknowledgement,duplicate:payload.duplicate,fileCount:report.files?.length});setForm(empty);attachments.reset();
    } catch(err) {
      setProblem(err?.code===4001?"Signature cancelled. Your report was not sent." :
        err instanceof ReportError ? err.message :
        "We could not confirm your submission. Retry with the same receipt to avoid duplicates.");
    } finally {setSending("");inFlight.current=false;}
  }
  const goBack=()=>onTrack(row?.purchase.hash);
  const title=row?.payout?"Claim paid":complete?"Report received":review?"Review your claim":"Submit a claim";
  return <section className="cf" aria-label="Testnet claim submission">
    <button type="button" className="cf-back" onClick={goBack} disabled={!!sending}>← Back to claims</button>
    <div className="cf-heading"><h1 ref={heading} tabIndex={-1}>{title}</h1><span>BSC Testnet</span></div>
    <p className="cf-intro">Request a manual review of a protected purchase. The pilot uses mock tokens with no cash value.</p>
    {preview && <Status>Preview only. Reports submitted here stay outside SafeFi’s live review queue.</Status>}
    <div className="cf-grid">
      <div className="cf-card cf-main">
        {row?.payout ? <>
          <div className="cf-success" role="status">
            <span aria-hidden="true">✓</span><h2>Paid · {amount(row.payout.amount)} TestUSDT</h2>
            <p>{when(row.payout.time)} · This receipt has been used.</p>
            <a href={"https://testnet.bscscan.com/tx/"+row.payout.hash} target="_blank" rel="noreferrer">View payout transaction ↗</a>
          </div>
          <div className="cf-actions"><button className="cf-primary" onClick={goBack}>View claim history →</button>
            <a href="#claims/inbox">Email a receipt for a submitted claim →</a>
            <button className="cf-secondary" onClick={()=>choose("")}>Choose another purchase</button></div>
        </> : complete ? <>
          <div className="cf-success" role="status">
            <span aria-hidden="true">✓</span><h2>{result?.duplicate || !result?"Already submitted":"Submitted for review"}</h2>
            <p>{result?.duplicate?"Your original report is on file. No new information was saved.":"Save this reference for your records."}</p>
            <strong>{complete.reference}</strong>
            {!result?.duplicate&&!!result?.fileCount&&<p>{result.fileCount} {result.fileCount===1?"file":"files"} saved privately. View in My claim updates.</p>}
            <p>Received {new Date(complete.receivedAt).toLocaleString()}</p>
          </div>
          <p>Submission does not guarantee a payout. The public tracker shows monitor approvals and mock payments. Your incident details stay out of that feed.</p>
          <div className="cf-actions">
            <button className="cf-primary" onClick={goBack}>Track this purchase →</button>
            <a href="#claims/inbox">My claim updates · Set up email alerts →</a>
            <button className="cf-secondary" onClick={()=>choose("")}>Choose another purchase</button>
          </div>
        </> : <>
          <ol className="cf-steps" aria-label="Claim progress">
            <li aria-current={!review?"step":undefined}><span>{review?"✓":"1"}</span>Details</li>
            <li aria-current={review?"step":undefined}><span>2</span>Review &amp; sign</li>
          </ol>
          {!review && <div className="cf-group">
            <label htmlFor="cf-purchase">Protected purchase</label>
            <select id="cf-purchase" value={selected} onChange={e=>choose(e.target.value)} disabled={!data}>
              <option value="">{!data?"Checking testnet receipts…":"Select a purchase"}</option>
              {selected && !choices.some(r=>r.purchase.hash===selected) && <option value={selected}>{short(selected)} · Selected receipt</option>}
              {choices.map(r=><option key={r.id} value={r.purchase.hash}>{amount(r.gross)} TestUSDC · {when(r.purchase.time)} · {short(r.purchase.hash)}</option>)}
            </select>
            <small>{wallet?"Showing open purchases for your wallet.":"Choose an open receipt to preview the form. Only the recipient can sign."}</small>
          </div>}
          {data && !row && selected && <Status>We could not find that purchase in the current records. Check the transaction or choose another receipt.</Status>}
          {data && !row && !choices.length && !stale && <Status>
            {wallet?"This account has no open purchases. Switch to the recipient account or make a test purchase.":"No purchases are open for a new testnet claim."}
            <button className="cf-back" onClick={onBuy}>Buy with SafeFi Protection →</button>
          </Status>}
          {!wallet && !blocked && <div className="cf-wallet"><p>Use the recipient wallet on BSC Testnet. On mobile, open this page in MetaMask’s browser.</p>
            <button type="button" className="cf-secondary" disabled={connecting} onClick={connectWallet}>{connecting?"Connecting…":"Connect wallet"}</button></div>}
          {row && wallet && !owned(row) && <Status>Switch to the recipient wallet {short(row.recipient)} to sign for this receipt.</Status>}
          {blocked && <Status>{blocked} <button className="cf-back" onClick={goBack}>View receipt →</button></Status>}
          {data?.paused && <Status>Settlement is paused. Reports can still be reviewed, but approvals and payouts are on hold.</Status>}
          {row && !blocked && !review && <form onSubmit={confirm}>
            <div className="cf-group">
              <label htmlFor="cf-type">Incident type</label>
              <select required id="cf-type" value={form.category} onChange={e=>change("category",e.target.value)}>
                <option value="">Select what happened</option>{types.map(type=><option key={type}>{type}</option>)}
              </select>
            </div>
            <div className="cf-pair">
              <div className="cf-group"><label htmlFor="cf-time">Incident date and time</label>
                <input id="cf-time" type="datetime-local" step="1" required min={localInput(row.purchase.time)}
                  max={localInput(Math.min(now(),row.purchase.time+windowSeconds))} value={form.incident}
                  onFocus={e=>{e.target.max=localInput(Math.min(now(),row.purchase.time+windowSeconds));}} onInput={e=>change("incident",e.currentTarget.value)} onChange={e=>change("incident",e.target.value)} />
                <small>Your local time · {Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
                <button type="button" className="cf-use-time" onClick={()=>change("incident",localInput(row.purchase.time))}>Use purchase time</button>
              </div>
              <div className="cf-group"><label htmlFor="cf-loss">Estimated loss (TestUSDC)</label>
                <input id="cf-loss" inputMode="decimal" type="text" required maxLength={25} placeholder="0.00" value={form.loss} onChange={e=>change("loss",e.target.value)} />
                <small>Up to {amount(row.gross-row.premium)} TestUSDC after premium</small>
              </div>
            </div>
            <div className="cf-group"><label htmlFor="cf-narrative">What happened?</label>
              <textarea required id="cf-narrative" rows={5} minLength={30} maxLength={1600} value={form.description} onChange={e=>change("description",e.target.value)}
                placeholder="Describe what you did, what you expected and what happened instead."/>
              <small>At least 30 characters · {form.description.length}/1,600</small>
            </div>
            <EvidencePicker state={attachments}/>
            <div className="cf-group"><label htmlFor="cf-evidence">Public evidence link <span>Optional</span></label>
              <input type="url" id="cf-evidence" maxLength={512} value={form.evidence} onChange={e=>change("evidence",e.target.value)} placeholder="https://testnet.bscscan.com/tx/…"/>
              <small>Your purchase receipt is attached automatically. You can add a public explorer or incident report link.</small>
            </div>
            <p className="cf-warning">Never include private keys, seed phrases, passwords, personal details or private links.</p>
            <label className="cf-check"><input required type="checkbox" checked={form.agreed} onChange={e=>change("agreed",e.target.checked)}/>
              <span>I confirm this report is accurate and consent to SafeFi storing it and any attached files for manual testnet review. I understand payment is not guaranteed.</span>
            </label>
            <button type="submit" className="cf-primary" disabled={!allowed||fileBusy}>Review claim →</button>
          </form>}
          {review && !blocked && <>
            <h2>Incident details</h2>
            <dl>
              <DataRow name="Incident">{form.category}</DataRow>
              <DataRow name="Local time">{new Date(form.incident).toLocaleString()}</DataRow>
              <DataRow name="Estimated loss">{form.loss} TestUSDC</DataRow>
            </dl>
            <p className="cf-narrative">{form.description}</p>
            <EvidencePicker state={attachments} review/>
            {form.evidence && <p className="cf-link">Evidence · {form.evidence}</p>}
            <p>Check the receipt and sign one message to confirm the report. No transaction, gas fee or spending approval is required.</p>
            <div className="cf-actions">
              <button className="cf-secondary" disabled={!!sending} onClick={()=>{setReview(false);setProblem("");}}>Edit details</button>
              <button className="cf-primary" disabled={!!stale || !allowed || !owned(row) || !!sending} onClick={submit}>{sending || "Sign and submit"}</button>
            </div>
          </>}
          {problemText && <div className="cf-error" role="alert">{problemText}</div>}
          {stale && <button className="cf-secondary" disabled={busy} onClick={refresh}>{busy?"Checking…":"Refresh records"}</button>}
        </>}
      </div>
      <aside>
        <div className="cf-card cf-proof">
          <h2>Purchase receipt</h2>
          {row ? <>
            <dl>
              <DataRow name="Purchase">{amount(row.gross)} TestUSDC</DataRow>
              <DataRow name="Premium">{amount(row.premium)} TestUSDC</DataRow>
              <DataRow name="Recipient"><a target="_blank" rel="noreferrer" href={"https://testnet.bscscan.com/address/"+row.recipient}>{short(row.recipient)} ↗</a></DataRow>
              <DataRow name="Purchased">{when(row.purchase.time)}</DataRow>
              <DataRow name="Window ends">{when(row.purchase.time+windowSeconds)}</DataRow>
            </dl>
            <small>Coverage ID</small><code>{row.id}</code>
            <a href={"https://testnet.bscscan.com/tx/"+row.purchase.hash} target="_blank" rel="noreferrer">View purchase on BscScan ↗</a>
          </> : <p>Select a purchase to see the recipient, premium and 30-day deadline.</p>}
        </div>
        <div className="cf-card"><h2>After submission</h2>
          <p>SafeFi stores your signed report privately for review. Save the reference shown after submission.</p>
          <p>Two monitors must approve the same claim within 30 days of purchase. Submitting a report does not extend that window.</p>
          <p>Any approved payment goes to the receipt recipient in mock TestUSDT.</p>
        </div>
      </aside>
    </div>
  </section>;
}
