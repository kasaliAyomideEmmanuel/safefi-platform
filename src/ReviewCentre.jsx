import { useEffect, useRef, useState } from "react";
import { isHexString } from "ethers";
import { useDashboardSession } from "./useDashboardSession.js";
import { statuses, mergePayments, paymentUpdate, withPayment } from "./admin-policy.mjs";
import { pilot } from "./claim-index.mjs";
import { isProduction, same } from "./claim-request.mjs";
import { amountText, prepareApproval, exerciseMode, reviewAck } from "./review-centre.mjs";
import "./ReviewCentre.css";
import { ClaimEmail } from "./ClaimEmail.jsx";
import { EvidencePicker, EvidenceDownloads, useEvidence } from "./ClaimEvidence.jsx";

const short=a=>a.slice(0,8)+"…"+a.slice(-6);
const time=t=>new Date(t).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
const explorer="https://testnet.bscscan.com/";
function Mark({monitor}) {
  return <svg className="rc-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {monitor?<path d="M12 2 3 6v6q0 6 9 10 9-4 9-10V6zM8 12l3 3 5-6"/>:<path d="M3 5h18v14H3zM3 6l9 7 9-7"/>}
  </svg>;
}
export function PaymentRecord({paid,purchaseHash,exercise=paid.exercise}){
  return <section className="ad-payment" role="status">
    <strong>Paid · {amountText(paid.amount)} TestUSDT</strong>
    <small>{time(paid.time*1000)} · BSC Testnet block {paid.block.toLocaleString()}</small>
    <a href={explorer+"tx/"+paid.hash} target="_blank" rel="noreferrer">Payout transaction ↗<code>{paid.hash}</code></a>
    <small>Receipt used. No further approval is possible.</small>
    {exercise&&<small>Single-operator test. One tester controlled both monitors and the recipient.</small>}
    <a href={"#claims/"+purchaseHash}>View both approvals and receipt →</a>
  </section>;
}
export function Findings({audit,block}) {
  if(!audit)return <p className="ad-warn">Purchase checks unavailable. Reload before deciding.</p>;
  return <section className="rc-findings">
    <div className="ad-row"><h3>Purchase investigation</h3><small>Block {block?.toLocaleString()}</small></div>
    {audit.checks.map(([name,value,ok])=><div className="rc-check" key={name}>
      <span><i className={ok?"ok":""}>{ok?"✓":"!"}</i>{name}</span><b>{value}</b>
    </div>)}
    {audit.mismatch&&<div className="rc-flag"><strong>Delivery recorded for a reported transfer failure</strong>
      <p>The receipt records {audit.output} delivered at purchase. Check whether the report concerns a later transfer.</p>
      {audit.reply&&<p>The claimant replied. Review the new evidence below before deciding.</p>}</div>}
    {audit.blocked&&<p className="ad-warn">{audit.blocked}</p>}
    <small>{audit.assigned.length===2?"Monitor assignment":"Eligible monitors"} · {audit.assigned.map(short).join(" / ")||"None"}</small>
    <small>The buyer and recipient are excluded. The receipt alone cannot establish a later loss.</small>
  </section>;
}

export default function ReviewCentre(props){
  const {role,wallet,connecting,connect}=props;
  const monitor=role==="monitor";
  const {session,authorized,api,lock,signIn,busy,problem}=useDashboardSession(props);
  const title=monitor?"Monitor centre":"My claim updates";
  const signed=session&&authorized;
  return <section className="sf-review rc">
    <nav aria-label="Claim sections" className="pm-nav">
      <a href="#claims">Public tracker</a><a href="#claims/inbox" aria-current={!monitor?"page":undefined}>My claim updates</a>
      <a href="#admin/monitors" aria-current={monitor?"page":undefined}>Monitor centre</a>
      {monitor&&<a href="#admin">Guardian reviews</a>}
    </nav>
    {!signed?<div className="rc-entry">
      <article className="ad-panel rc-gate">
        <Mark monitor={monitor}/><div className="ad-kicker">SafeFi · BSC Testnet</div>
        <h1>{title}</h1>
        <p>{monitor?"Review the purchase record and proposed payment for cases assigned to your monitor wallet.":"See review decisions, reply to evidence requests and track test payments with the wallet that received your purchase."}</p>
        {monitor&&<small>The <a href={explorer+"address/"+pilot.usdtClaimSettlement} target="_blank" rel="noreferrer">settlement contract ↗</a> blocks the buyer and recipient wallets from voting. Decline any case in which you have a personal interest. Only the marked single-operator test allows one tester to use both assigned monitor wallets.</small>}
        {wallet&&<div className="rc-id"><span>Connected wallet</span><code>{short(wallet)}</code></div>}
        {wallet&&!authorized?<div className="ad-error" role="alert">This wallet is not a configured monitor. Switch accounts to continue.</div>:
          <button className="ad-primary" disabled={connecting||busy} onClick={wallet?signIn:connect}>
            {connecting?"Connecting…":busy?"Waiting for signature…":wallet?monitor?"Sign in as monitor":"Sign in for updates":monitor?"Connect monitor wallet":"Connect recipient wallet"}</button>}
        {problem&&<div className="ad-error" role="alert">{problem}</div>}
        <small>Sign in for 15 minutes. The sign-in message costs no gas and cannot transfer tokens.</small>
      </article>
      <aside><h2>{monitor?"How decisions work":"What happens next"}</h2>
        {(monitor?[
          ["Check the facts","Compare the receipt, delivery amount and coverage dates with the guardian’s summary."],
          ["Make a decision","Return a disputed case to the guardian or approve the exact terms in your wallet."],
          ["Confirm settlement","The second matching approval releases mock TestUSDT. Each monitor signs separately."]
        ]:[
          ["Follow your report","Choose a claim to see its history, set up optional email alerts or request a paid receipt."],
          ["Respond privately","If the guardian requests evidence, reply with details, files or a transaction link."],
          ["Check the outcome","A review is separate from a payout. Confirm payment in the public tracker."]
        ]).map(([label,desc],i)=><div className="rc-step" key={label}><b>0{i+1}</b><div><strong>{label}</strong><p>{desc}</p></div></div>)}
      </aside>
    </div>:<>
      <div className="ad-top"><div><div className="ad-kicker">BSC Testnet · Private</div><h1>{title}</h1></div>
        <div className="ad-inline"><span>{short(wallet)} · Locks at {new Date(session.expires*1000).toLocaleTimeString()}</span><button onClick={()=>lock()}>Lock</button></div></div>
      <Inbox {...props} api={api} monitor={monitor}/>
    </>}
  </section>;
}
export function Inbox({api,monitor,wallet,getProvider}) {
  const [rows,setRows]=useState(null),[focus,select]=useState(""),[refresh,reload]=useState(0);
  const [error,fail]=useState(""),[notice,notify]=useState(""),[busy,loading]=useState(false);
  const previous=useRef(null);
  const [unavailable,setUnavailable]=useState(false);
  function recordPayment(id,paid){
    setRows(old=>old?.map(row=>row.coverageId===id?withPayment(row,paid):row));
  }
  useEffect(()=>{
    let live=true,reading=false;
    async function load(force){
      if(!live||reading||(document.hidden&&force!==true))return;
      reading=true;loading(true);
      try{
        const cases=new Map();
        let offset=0,missing=false;
        do{
          const page=await api({action:"caseQueue",offset});
          if(!live)return;
          missing ||= !!page.unavailable;
          page.rows.forEach(r=>cases.set(r.coverageId,r));
          offset=page.next;
        }while(offset!=null);
        const list=mergePayments([...cases.values()],previous.current).sort((a,b)=>b.update.at.localeCompare(a.update.at));
        if(previous.current){
          const before=new Map(previous.current.map(p=>[p.coverageId,p]));
          const updated=list.find(r=>before.get(r.coverageId)?.update.at!==r.update.at||before.get(r.coverageId)?.status!==r.status);
          if(updated)notify(updated.reference+" · "+updated.update.text);
        }
        previous.current=list;
        setRows(old=>mergePayments(list,old));setUnavailable(missing);fail("");
      }catch(e){if(live)fail(e.message);}
      finally{reading=false;if(live)loading(false);}
    }
    load(true);const timer=setInterval(load,30000);document.addEventListener("visibilitychange",load);
    return ()=>{live=false;clearInterval(timer);document.removeEventListener("visibilitychange",load);};
  },[refresh]);
  const open=rows?.filter(r=>!r.payout)||[],settled=rows?.filter(r=>r.payout)||[];
  const current=rows?.find(r=>r.coverageId===focus)||open[0]||settled[0];
  useEffect(()=>{if(current)select(current.coverageId);},[current?.coverageId]);
  const entries=group=>group.map(r=><button key={r.coverageId} aria-pressed={current===r} onClick={()=>{select(r.coverageId);notify("");}}>
    <div className="ad-row"><code>{r.reference}</code><span className={"ad-badge ad-"+r.status}>{statuses[r.status]}</span></div>
    <strong>{r.category}</strong><small>{r.payout&&amountText(r.payout.amount)+" TestUSDT · "}{time(r.update.at)}</small></button>);
  return <>
    {notice&&<div className="rc-message" role="status">{notice}</div>}
    {error&&<div className="ad-error" role="alert">{error}</div>}
    {unavailable&&<p className="ad-warn" role="status">Some payments could not be checked. Review stages may be out of date. Retrying automatically.</p>}
    <div className="ad-board">
      <aside className="ad-panel ad-inbox">
        <div className="ad-row"><h2>{monitor?"Assigned cases":"My reports"}</h2><button disabled={busy} onClick={()=>reload(v=>v+1)}>{busy?"Checking…":"Refresh"}</button></div>
        <small>Updates every 30 seconds while open.</small>
        {rows&&<div className="ad-cases">
          <small>{monitor?"Pending approvals":"Other reports"} · {open.length}</small>
          {entries(open)}
          {settled.length>0&&<><small>Paid · {settled.length}</small>{entries(settled)}</>}
        </div>}
      </aside>
      {current?<FileView key={current.coverageId} {...{api,monitor,wallet,getProvider,current,refresh,notify,recordPayment}} reload={()=>reload(v=>v+1)}/>:
        <article className="ad-panel ad-empty"><Mark monitor={monitor}/><h2>{rows?monitor?"No assigned cases":"No reports for this wallet":error?"Inbox unavailable":"Checking your inbox…"}</h2>
        {rows&&<p>{monitor?"Eligible cases appear when the guardian recommends a payment.":"Submit a claim using your purchase receipt to see updates here."}</p>}
        <a href={monitor?"#claims":"#submit-claim"}>{monitor?"View public tracker":"Submit a claim"} →</a></article>}
    </div>
  </>;
}
function FileView({api,monitor,wallet,getProvider,current,refresh,notify,reload,recordPayment}){
  const attachments=useEvidence();
  const [file,display]=useState(null),[error,fail]=useState(""),[busy,lock]=useState(false);
  const [note,write]=useState(""),[link,attach]=useState(""),[confirm,check]=useState(false),[tx,setTx]=useState("");
  const alive=useRef(false),pending=useRef(false),payment=useRef(null),settled=useRef(false);
  const coverageId=current.coverageId;
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{
    let live=true,reading=false;
    async function load(force){
      if(!live||reading||pending.current||(document.hidden&&force!==true))return;
      reading=true;
      try{
        const data=await api({action:"caseRead",coverageId});
        if(!live||pending.current)return;
        const now=data.payment?.paid?.hash||"";
        if(now)recordPayment(coverageId,data.payment.paid);
        if(now&&payment.current==="")notify(current.reference+" · TestUSDT payment confirmed.");
        payment.current=now;
        display(data);
      }catch(e){if(live){fail(e.message);display(null);}}
      finally{reading=false;}
    }
    check(false);fail("");load(true);
    const timer=setInterval(load,30000);
    document.addEventListener("visibilitychange",load);
    return ()=>{live=false;clearInterval(timer);document.removeEventListener("visibilitychange",load);};
  },[current.revision,refresh]);
  const summary=file?.summary,proposal=file?.proposal,paid=current.payout||file?.payment?.paid;
  useEffect(()=>{if(paid)settled.current=true;},[paid]);
  const updates=paid?[...(file?.updates||[]).filter(item=>item.status!=="paid"),paymentUpdate(paid)]:file?.updates;
  const mode=proposal?exerciseMode(proposal):null;
  const exercise=mode==="exercise";
  const changed=summary?.revision!==current.revision;
  const revision=summary?.revision;
  useEffect(()=>{check(false);},[revision,proposal?.approvals,mode,wallet]);
  const [mined,setMined]=useState(false);
  useEffect(()=>{
    if(!tx||paid)return;
    let live=true,timer;
    async function confirmTx(){
      try{
        const provider=getProvider();
        if(Number(await provider.request({method:"eth_chainId"}))!==97)return;
        const receipt=await provider.request({method:"eth_getTransactionReceipt",params:[tx]});
        if(!live)return;
        if(receipt?.transactionHash===tx&&receipt.status==="0x1"){
          setMined(true);notify(current.reference+" · Approval mined. Checking for final settlement.");reload();return;
        }
        if(receipt?.transactionHash===tx&&receipt.status==="0x0"){
          setTx("");notify(current.reference+" · Transaction failed. Check the case before trying again.");reload();return;
        }
      }catch{ /* Wait for a verifiable wallet receipt. */ }
      if(live)timer=setTimeout(confirmTx,6500);
    }
    confirmTx();
    return ()=>{live=false;clearTimeout(timer);};
  },[tx,paid?.hash]);
  async function act(event,approve=false){
    event.preventDefault();
    if(pending.current||changed||!alive.current||paid||attachments.reading||attachments.error)return;
    pending.current=true;lock(true);fail("");
    try{
      if(approve){
        if(!confirm||!proposal||mode==="blocked"||file.blocked||!monitor||tx||!isProduction(location.hostname))throw Error("Approval unavailable.");
        const ack=reviewAck(proposal);
        const provider=getProvider();
        if(!provider)throw Error("Open your wallet and reconnect.");
        const verify=async()=>{
          const {proposal:fresh}=await api({action:"casePrepare",coverageId,revision,exerciseAck:ack});
          if(settled.current||!alive.current||JSON.stringify(fresh)!==JSON.stringify(proposal))throw Error("Terms or approval count changed. Refresh the case.");
        };
        await verify();
        const request=await prepareApproval(provider,wallet,proposal,ack);
        await verify();
        const [chain,accounts]=await Promise.all([provider.request({method:"eth_chainId"}),provider.request({method:"eth_accounts"})]);
        if(settled.current||!alive.current||Number(chain)!==97||!same(wallet,accounts?.[0]))throw Error("Payment status, wallet or network changed.");
        const hash=await provider.request({method:"eth_sendTransaction",params:[request]});
        if(!isHexString(hash,32))throw Error("Check the wallet activity before retrying.");
        if(alive.current)setTx(hash);
      }else{
        await api({action:monitor?"caseReturn":"caseReply",coverageId,revision,note,link,
          ...(!monitor?{...attachments.metadata,...attachments.payload}:{})});
        if(!alive.current)return;
        write("");attach("");attachments.reset();display(null);
        notify(monitor?"Recommendation rejected and returned to the guardian.":"Evidence sent to the guardian. Review resumed.");
        reload();
      }
    }catch(e){if(alive.current)fail(e.code===4001?"Cancelled in wallet.":e.code?"Could not complete this request. Verify the wallet and settlement before retrying.":e.message);}
    finally{pending.current=false;if(alive.current){lock(false);check(false);}}
  }
  return <article className="ad-panel ad-detail">
    <div className="ad-row"><code>{current.reference}</code><span className={"ad-badge ad-"+(paid?"paid":current.status)}>{paid?"Paid":statuses[current.status]}</span></div>
    <h2>{current.category}</h2>
    {paid?<PaymentRecord paid={paid} purchaseHash={current.purchaseHash}/>:
      <a href={"#claims/"+current.purchaseHash}>View purchase and payment history →</a>}
    {!monitor&&<ClaimEmail key={coverageId} api={api} coverageId={coverageId} paid={!!paid}/>}
    {!monitor&&<EvidenceDownloads files={file?.attachments} api={api} coverageId={coverageId}/>}
    {error&&<div className="ad-error" role="alert">{error} <button onClick={reload}>Refresh case</button></div>}
    {changed&&<p>{file?"Status changed. Refresh your inbox.":!error?"Opening case…":""}</p>}
    {!changed&&<>
      {file.payment&&(!paid||file.payment.paid)&&<div className="ad-facts">
        <div><small>Monitor approvals</small><strong>{file.payment.approvals} / 2</strong></div>
        <div><small>Settlement</small><strong>{paid?"Paid":"Unpaid"}</strong></div>
        <div><small>Coverage ends</small>{time(file.payment.end*1000)}</div><div><small>Checked at block</small>{file.payment.block.toLocaleString()}</div>
      </div>}
      {!paid&&file.blocked&&<p className="ad-warn">{file.blocked}</p>}
      {!paid&&tx&&<a href={explorer+"tx/"+tx} target="_blank" rel="noreferrer">{mined?"Approval mined":"Transaction submitted"} · Check confirmation ↗</a>}
      {monitor&&proposal&&!paid&&<>
        <h3>Guardian summary</h3><p className="ad-note">{file.brief}</p>
        <Findings audit={file.audit} block={file.payment.block}/>
        <div className="ad-handoff"><h3>Proposed payment · {proposal.amount} TestUSDT</h3>
          <small>Recipient</small><code>{proposal.report.recipient}</code>
          <small>Incident · {time(proposal.report.incidentTime*1000)} · Reported loss {proposal.report.loss} TestUSDC</small>
          <small>Settlement contract</small><a href={explorer+"address/"+pilot.usdtClaimSettlement} target="_blank" rel="noreferrer"><code>{proposal.packet.contract} ↗</code></a>
          <p>Your approval can pay the recipient immediately if the other vote arrives first. Use BSC Testnet only.</p>
          {tx?null:
            !isProduction(location.hostname)?<p className="ad-warn">Preview only. Transactions disabled.</p>:
            mode==="blocked"&&!file.blocked?<p className="ad-warn">The test terms changed. Refresh the case.</p>:
            !file.blocked&&<form onSubmit={e=>act(e,true)}>
              {exercise&&<div className="rc-flag"><strong>Single-operator test · BSC Testnet</strong>
                <p>One tester controls the recipient and both monitor wallets. The second signature pays {proposal.amount} mock TestUSDT and permanently uses this receipt. No loss has been verified.</p></div>}
              <label className="rc-choice"><input type="checkbox" required checked={confirm} onChange={e=>check(e.target.checked)}/>{exercise?
                "I confirm this single-operator test of two wallet signatures. It does not establish independent review.":
                "I reviewed the evidence independently and have no personal interest in this claim."}</label>
              <button className="ad-primary" disabled={busy||!confirm}>{busy?"Checking…":exercise?
                proposal.approvals?"Sign test and pay "+proposal.amount+" TestUSDT":"Sign first test approval":
                proposal.approvals?"Approve and pay "+proposal.amount+" TestUSDT":"Approve in wallet"}</button>
            </form>}
        </div>
      </>}
      {!paid&&!tx&&(monitor&&proposal&&!file.blocked||!monitor&&file.payment&&summary.status==="evidence")&&<form onSubmit={e=>act(e)}>
        <h3>{monitor?"Reject recommendation":"Respond to evidence request"}</h3>
        <p>{monitor?"Return this proposal to the guardian for review. Once a vote is recorded, returning the proposal stops further approvals on this site and cannot undo the vote.":summary.update.text}</p>
        <label>{monitor?"Reason for the guardian":"Your response"}<textarea value={note} onChange={e=>write(e.target.value)} required minLength={10} maxLength={800} rows={4}/></label>
        {!monitor&&<label>BscScan testnet transaction link (optional)<input type="url" placeholder="https://testnet.bscscan.com/tx/…" value={link} onChange={e=>attach(e.target.value)}/></label>}
        {!monitor&&<EvidencePicker state={attachments} disabled={busy}/>}
        <small>Leave out personal details, recovery phrases, private keys and passwords.</small>
        <button disabled={busy||note.trim().length<10||attachments.reading||!!attachments.error}>{monitor?"Reject and return":busy?"Sending evidence…":"Send evidence"}</button>
      </form>}
      <h3>Claim updates</h3>
      <ol className="ad-history">{[...updates].reverse().map((entry,i)=><li key={i}><strong>{statuses[entry.status]}</strong><p>{entry.text}</p><small>{time(entry.at)}</small></li>)}</ol>
      {file.responses?.map((r,i)=><div key={i} className="ad-note"><small>Your response · {time(r.at)}</small>{r.note}{r.link&&<a href={r.link} target="_blank" rel="noreferrer"> View evidence ↗</a>}</div>)}
    </>}
  </article>;
}
