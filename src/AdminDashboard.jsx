import { useEffect, useRef, useState } from "react";
import { formatUnits, hexlify, toUtf8Bytes, verifyMessage } from "ethers";
import { guardian, handoff, moves, recommendation, signInMessage, statuses } from "./admin-policy.mjs";
import { same, windowSeconds } from "./claim-request.mjs";
import { useTracker } from "./ClaimTracker.jsx";
import "./AdminDashboard.css";
import PartnerBoard from "./PartnerBoard.jsx";

const short=value=>value.slice(0,8)+"…"+value.slice(-6);
const date=value=>new Date(value).toLocaleString(undefined,{day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"});
const scan="https://testnet.bscscan.com";
const stages=Object.keys(statuses);

function Icon({name,size=18}) {
  const paths={
    lock:"M6 10V7a6 6 0 0 1 12 0v3M4 10h16v11H4zM12 14v3",
    shield:"M12 2 3 6v5q0 7 9 11 9-4 9-11V6zM8 12l3 3 5-6",
    list:"M5 4h14v16H5zM9 9h6M9 13h6M9 17h3",
    check:"M3 12l6 6L21 6",
    search:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0zM15 15l6 6",
    refresh:"M20 10a8 8 0 1 0-2 7M20 4v6h-6",
    wallet:"M4 7V5h13v2M3 7h18v14H3zM21 12h-6v4h6",
    clock:"M12 3a9 9 0 1 0 .1 0M12 7v6l4 2",
  };
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}

async function request(body,token) {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),32000);
  try {
    const res=await fetch("/.netlify/functions/claim-admin",{method:"POST",cache:"no-store",credentials:"same-origin",
      headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body),signal:controller.signal});
    if(res.status===429) throw Error("Too many requests. Wait a minute and try again.");
    if(!res.headers.get("content-type")?.includes("application/json")) throw Error("Dashboard service unavailable. Try again later.");
    const data=await res.json();
    if(!res.ok) throw Object.assign(Error(data.error || "Request failed."),{status:res.status});
    return data;
  } catch(e) {
    if(e.name==="AbortError" || e instanceof TypeError) throw Error("Connection interrupted. Refresh to check the latest saved state.");
    throw e;
  } finally { clearTimeout(timer); }
}

export default function AdminDashboard({wallet,connect,connecting,getProvider,ensureNetwork}) {
  const [session,setSession]=useState(null), [problem,setProblem]=useState(""), [busy,setBusy]=useState(false);
  const [area,setArea]=useState(window.location.hash==="#admin/partners"?"partners":"claims");
  useEffect(()=>{
    const sync=()=>setArea(window.location.hash==="#admin/partners"?"partners":"claims");
    window.addEventListener("hashchange",sync);
    return ()=>window.removeEventListener("hashchange",sync);
  },[]);
  const active=useRef(null),version=useRef(0);
  const authorized=same(wallet,guardian);
  const revoke=()=>{
    version.current++;
    const prior=active.current;
    active.current=null;
    if(prior) request({action:"logout"},prior.token).catch(()=>{});
  };
  const lock=(message="")=>{ revoke();setSession(null);setBusy(false);setProblem(message); };
  useEffect(()=>{
    const provider=getProvider();
    const reset=()=>lock("Wallet changed. Sign in again.");
    const hide=()=>lock();
    provider?.on?.("accountsChanged",reset);
    provider?.on?.("disconnect",reset);
    provider?.on?.("chainChanged",reset);
    window.addEventListener("pagehide",hide);
    return ()=>{
      revoke();
      window.removeEventListener("pagehide",hide);
      for(const event of ["accountsChanged","disconnect","chainChanged"]) provider?.removeListener?.(event,reset);
    };
  },[getProvider]);
  useEffect(()=>{
    if(!session) return;
    const expire=()=>{ if(Date.now()>=session.expires*1000) lock("Session expired. Sign in again."); };
    const timer=setInterval(expire,1000);
    document.addEventListener("visibilitychange",expire);
    return ()=>{ clearInterval(timer); document.removeEventListener("visibilitychange",expire); };
  },[session]);

  async function signIn() {
    if(busy || !authorized) return;
    const attempt=++version.current, current=()=>attempt===version.current;
    setBusy(true);setProblem("");
    try {
      const provider=getProvider();
      if(!provider) throw Error("Open SafeFi in the MetaMask browser or install the browser extension.");
      await ensureNetwork(provider);
      async function check() {
        const accounts=await provider.request({method:"eth_accounts"});
        const chain=await provider.request({method:"eth_chainId"});
        if(!current() || Number(chain)!==97 || !same(accounts?.[0],guardian)) throw Error("Select the guardian account on BSC Testnet.");
      }
      await check();
      const {nonce,issued}=await request({action:"challenge"});
      if(!/^[0-9a-f]{64}$/.test(nonce) || !Number.isSafeInteger(issued)) throw Error("Invalid sign-in challenge.");
      const message=signInMessage(window.location.origin,guardian,nonce,issued);
      await check();
      const signature=await provider.request({method:"personal_sign",params:[hexlify(toUtf8Bytes(message)),guardian]});
      await check();
      if(!same(verifyMessage(message,signature),guardian)) throw Error("The signature did not match the guardian.");
      const result=await request({action:"login",nonce,issued,signature});
      if(!current()) {request({action:"logout"},result.token).catch(()=>{});return;}
      active.current=result;
      setSession(result);
    } catch(err) {
      if(current()) setProblem(err.code===4001?"Signature cancelled. The dashboard remains locked.":err.code?"Check your wallet and switch to BSC Testnet.":err.message);
    } finally { if(current()) setBusy(false); }
  }
  const api=async body=>{
    if(!active.current || active.current!==session || Date.now()>=session.expires*1000) {
      lock("Session expired. Sign in again.");throw Error("Session expired.");
    }
    try { return await request(body,session.token); }
    catch(e) { if(e.status===401) lock("Session expired. Sign in again."); throw e; }
  };
  if(session && authorized) return <>
    <nav className="pm-nav" aria-label="Admin sections">
      <a href="#admin" aria-current={area==="claims"?"page":undefined}>Claim reviews</a>
      <a href="#admin/partners" aria-current={area==="partners"?"page":undefined}>Partner management</a>
    </nav>
    {area==="partners" ? <PartnerBoard api={api} exit={()=>lock()} expires={session.expires} getProvider={getProvider}/> :
      <ReviewBoard api={api} exit={()=>lock()} expires={session.expires}/>}
  </>;
  return <section className="sf-review ad-gate">
    <div className="ad-panel ad-gatecard">
      <div className="ad-mark"><Icon name="shield" size={32}/></div>
      <div className="ad-kicker">SafeFi · BSC Testnet</div>
      <h1>Admin dashboard</h1>
      <p>{area==="partners"?"Review partner applications, assess risk and manage verification badges.":"Review private claims, monitor approvals and manage partner applications."}</p>
      <div className="ad-access">
        <div className="ad-row"><span><Icon name="lock"/> Guardian access only</span><code>{short(guardian)}</code></div>
        <p>Connect the settlement guardian wallet and sign a message to start a 15-minute session. Sign-in costs no gas.</p>
        {wallet && !authorized && <div className="ad-error" role="alert">This wallet has no review access. Switch to the guardian account in your wallet.</div>}
        {problem && <div className="ad-error" role="alert">{problem}</div>}
        {(!wallet || authorized) && <button className="ad-primary" disabled={connecting||busy} onClick={wallet?signIn:connect}>
          <Icon name={wallet?"lock":"wallet"}/>{busy?"Waiting for signature…":connecting?"Connecting…":wallet?"Sign in to review":"Connect guardian wallet"}</button>}
        <small>On mobile, open safefi.net in MetaMask’s browser.</small>
      </div>
      <a href="#claims">Go to public claim tracker →</a>
    </div>
  </section>;
}

function Badge({value}) {return <span className={"ad-badge ad-"+value}>{statuses[value]}</span>}

export function ReviewBoard({api,exit,expires}) {
  const tracker=useTracker();
  const [rows,setRows]=useState(null),[filter,setFilter]=useState("all"),[query,setQuery]=useState("");
  const [focus,setFocus]=useState(null),[busy,setBusy]=useState(false),[problem,setProblem]=useState("");
  const [time,setTime]=useState(0), [limit,setLimit]=useState(12);
  const current=useRef(0);
  async function refresh() {
    const sequence=++current.current;
    setBusy(true);setProblem("");
    try {
      let offset=0;
      const items=new Map();
      do {
        const page=await api({action:"queue",offset});
        if(sequence!==current.current) return;
        for(const row of page.rows) items.set(row.coverageId,row);
        offset=page.next;
      } while(offset!=null);
      setRows([...items.values()].sort((a,b)=>b.receivedAt.localeCompare(a.receivedAt)));
      setTime(Date.now());
    } catch(e) { if(sequence===current.current) setProblem(e.message); }
    finally { if(sequence===current.current) setBusy(false); }
  }
  useEffect(()=>{ refresh(); return ()=>{current.current++;}; },[]);
  const chain=tracker.data;
  const offline=tracker.error || !chain || !!chain.behind || Math.abs(Date.now()/1000-chain.time)>180;
  const filtered=(rows||[]).filter(r=>(filter==="all"||r.status===filter) &&
    [r.reference,r.recipient,r.category,r.purchaseHash,r.coverageId].some(v=>v.toLowerCase().includes(query.trim().toLowerCase())));
  const count=stage=>rows?rows.filter(r=>stage==="all"||stage===r.status).length:"–";
  const selected=filtered.find(r=>r.coverageId===focus) || filtered[0];
  const update=summary=>{
    setRows(old=>old.map(r=>r.coverageId===summary.coverageId?summary:r));
    setFilter("all");setFocus(summary.coverageId);
  };
  const paid=(chain?.rows||[]).filter(r=>r.payout);
  return <section className="sf-review">
    <div className="ad-top"><div><div className="ad-kicker">Administration / BSC Testnet</div><h1>Claim reviews</h1></div>
      <div className="ad-inline"><div className="ad-right"><b>{short(guardian)}</b><small>Locks at {new Date(expires*1000).toLocaleTimeString()}</small></div>
        <button onClick={exit}><Icon name="lock"/> Lock</button></div>
    </div>
    <div className="ad-stats">
      {[["all","All reports","list"],["received","New reports","clock"],["review","In review","search"],["ready","Ready for monitors","shield"]].map(([s,label,icon])=>
        <button key={s} aria-pressed={filter===s} onClick={()=>{setFilter(s);setQuery("");setLimit(12);}}>
          <span><Icon name={icon}/>{label}</span><strong>{count(s)}</strong>
        </button>)}
    </div>
    <div className="ad-bar">
      <span className={offline||chain.paused?"ad-warn":"ad-green"}>{offline?tracker.busy?"Checking testnet…":"Live verification unavailable":chain.paused?"Settlement paused":"Settlement active"}</span>
      {chain && <><span>{offline?"Last indexed":"Finalized"} block {chain.block.toLocaleString()}</span>
        <span>{paid.length} payouts · {formatUnits(paid.reduce((sum,r)=>sum+r.payout.amount,0n),6)} TestUSDT across pilot</span></>}
      <button disabled={tracker.busy} onClick={tracker.refresh}><Icon name="refresh" size={15}/> Check chain</button>
    </div>
    {problem && <div role="alert" className="ad-error">{problem} {rows && "Showing the last queue loaded."}</div>}
    <div className="ad-board">
      <aside className="ad-panel ad-inbox">
        <div className="ad-row"><h2>Review queue</h2><button disabled={busy} onClick={refresh}><Icon name="refresh" size={15}/>{busy?"Loading…":"Refresh"}</button></div>
        <div className="ad-tools"><label><Icon name="search" size={16}/><input type="search" aria-label="Search reports" placeholder="Reference, wallet or transaction" value={query} onChange={e=>{setQuery(e.target.value);setLimit(12);}}/></label>
        <select aria-label="Filter by review status" value={filter} onChange={e=>{setFilter(e.target.value);setLimit(12);}}>
          <option value="all">All statuses</option>{stages.map(s=><option key={s} value={s}>{statuses[s]} ({count(s)})</option>)}
        </select></div>
        {time>0 && <small>{filtered.length} of {rows.length} · Updated {new Date(time).toLocaleTimeString()}</small>}
        <div className="ad-cases">
        {filtered.slice(0,limit).map(r=><button key={r.coverageId} aria-pressed={selected?.coverageId===r.coverageId} onClick={()=>setFocus(r.coverageId)}>
          <div className="ad-row"><code>{r.reference}</code><Badge value={r.status}/></div>
          <b>{r.category}</b><small>{r.loss} TestUSDC · {date(r.receivedAt)}</small>
        </button>)}
        {filtered.length>limit && <button onClick={()=>setLimit(n=>n+12)}>Show more reports</button>}</div>
        {!filtered.length && rows && <p>{rows.length?"No reports match these filters.":"No signed reports received."}</p>}
      </aside>
      {selected ? <CasePanel key={selected.coverageId} item={selected} api={api} update={update} busy={busy} synced={time}
        receipt={chain?.rows.find(r=>r.id===selected.coverageId)} offline={offline} paused={chain?.paused}/> :
        <div className="ad-panel ad-empty"><Icon name="list" size={32}/><h2>{!rows?problem?"Could not load reports":"Loading reports…":rows.length?"No matching reports":"Your queue is clear"}</h2>
        <p>{!rows?"Refresh the queue to try again.":rows.length?"Try a different search or review status.":"Signed reports will appear here when you refresh. A protected purchase alone does not create a report."}</p></div>}
    </div>
  </section>;
}
function CasePanel({item,api,update,busy,synced,receipt,offline,paused}) {
  const [detail,setDetail]=useState(null),[problem,setProblem]=useState(""),[notice,setNotice]=useState("");
  const [note,setNote]=useState(""),[amount,setAmount]=useState(""),[to,setTo]=useState("");
  const [saving,setSaving]=useState(false),[reload,setReload]=useState(0);
  const [copied,setCopied]=useState(false);
  useEffect(()=>{
    let live=true;
    setProblem("");setDetail(null);setNotice("");setCopied(false);
    api({action:"detail",coverageId:item.coverageId}).then(data=>{
      if(!live) return;
      setDetail(data);setTo(data.summary.status);
    }).catch(e=>{if(live)setProblem(e.message);});
    return ()=>{live=false;};
  },[item.coverageId,synced,reload]);

  if(!detail) return <div className="ad-panel ad-empty">{problem?<><div className="ad-error" role="alert">{problem}</div><button onClick={()=>setReload(x=>x+1)}>Reload case</button></>:<p>Opening report…</p>}</div>;
  const {report,summary,history}=detail;
  const from=summary.status, last=history.at(-1);
  const matches=receipt && receipt.purchase.hash===report.purchaseHash && same(receipt.recipient,report.recipient);
  const expired=matches && Date.now()/1000>receipt.purchase.time+windowSeconds;
  const approvals=matches ? Math.max(0,...receipt.claims.map(c=>c.approvals.length)):0;
  const blocked=offline || !matches?"Wait for a verified receipt.":receipt.payout?"Already paid.":expired?"The 30-day window has closed.":paused?"Settlement is paused.":same(guardian,report.recipient)?"You cannot recommend your own claim.":"";
  const proposing=to==="ready" && from!=="ready";
  const proposed=matches && recommendation(amount,report.loss,receipt.gross-receipt.premium);
  const packet=from==="ready" && last?.amount && handoff(report,last.amount);
  const other=packet && receipt?.claims.some(c=>c.id!==packet.claimId);
  const reloadCase=()=>{setReload(x=>x+1);setAmount("");};
  async function save(e) {
    e.preventDefault();
    if(saving || busy) return;
    setSaving(true);setProblem("");setNotice("");
    try {
      const result=await api({action:"review",coverageId:report.coverageId,revision:summary.revision,to,note,amount});
      setDetail(result);update(result.summary);setNote("");setAmount("");setCopied(false);
      setNotice("Saved in the private review history.");
    } catch(err) {setProblem(err.message);}
    finally {setSaving(false);}
  }
  return <article className="ad-panel ad-detail">
    <div className="ad-row"><code>{summary.reference}</code><Badge value={from}/></div>
    <h2>{report.category}</h2>
    <small>Received {date(summary.receivedAt)} · Recipient signature verified</small>
    <div className="ad-facts">
      <div><small>Reported loss</small><b>{report.loss} TestUSDC</b></div>
      <div><small>Incident time</small><b>{date(report.incidentTime*1000)}</b></div>
      <div><small>Monitor approvals{offline?" · last seen":""}</small><b>{matches?approvals+" / 2":"Unavailable"}</b></div>
      <div><small>On-chain payment{offline?" · last seen":""}</small><b>{!matches?"Unavailable":receipt.payout?<a href={scan+"/tx/"+receipt.payout.hash} target="_blank" rel="noreferrer">{formatUnits(receipt.payout.amount,6)} TestUSDT ↗</a>:expired?"Window closed":"Unpaid"}</b></div>
    </div>
    <h3>Incident report</h3><p className="ad-note" dir="auto">{report.description}</p>
    {report.evidence && <div className="ad-evidence"><small>External evidence from claimant · unverified</small><a target="_blank" rel="noopener noreferrer nofollow" href={report.evidence}>{report.evidence} ↗</a></div>}
    <details><summary>Purchase &amp; verification</summary>
      <dl>{[["Recipient",report.recipient],["Coverage ID",report.coverageId],["Purchase",report.purchaseHash]].map(([label,v])=>
        <div key={label}><dt>{label}</dt><dd>{label==="Coverage ID"?v:<a href={scan+(label==="Purchase"?"/tx/":"/address/")+v} rel="noreferrer" target="_blank">{v} ↗</a>}</dd></div>)}
        {matches && <><div><dt>Net after premium</dt><dd>{formatUnits(receipt.gross-receipt.premium,6)} TestUSDC</dd></div>
        <div><dt>Window ends</dt><dd>{date((receipt.purchase.time+windowSeconds)*1000)}</dd></div></>}
      </dl>
      {matches && receipt.claims.map(claim=><div key={claim.id}><small>On-chain claim</small><code>{claim.id}</code>
        {claim.approvals.map(a=><p key={a.hash}><a href={scan+"/tx/"+a.hash} target="_blank" rel="noreferrer">{short(a.monitor)} · {date(a.time*1000)} ↗</a></p>)}</div>)}
    </details>
    {packet && <div className="ad-handoff">
      <h3>Monitor handoff · {last.amount} TestUSDT</h3>
      {blocked || other ? <p>{blocked || "A different on-chain claim exists. Check the transaction first."}</p>:
        <><p>Both monitors must check these details independently. The second matching on-chain approval pays the recipient. Amounts below use six-decimal token units.</p>
        <details><summary>View contract arguments</summary><pre>{JSON.stringify(packet,null,2)}</pre></details>
        <button onClick={async()=>{try {await navigator.clipboard.writeText(JSON.stringify(packet,null,2));setCopied(true);} catch {setProblem("Open the contract arguments and copy them manually.");}}}>{copied?"Copied":"Copy monitor details"}</button></>}
    </div>}
    <form onSubmit={save}>
      <h3>Record review</h3>
      <p>Changes stay private. No message, approval or payment is sent.</p>
      <label>Next step<select value={to} onChange={e=>{setTo(e.target.value);setNotice("");setProblem("");}} disabled={saving}>
        <option value={from}>Add a note · {statuses[from]}</option>
        {moves[from].map(s=><option key={s} value={s}>{s==="review"?from==="received"?"Start review":"Reopen review":statuses[s]}</option>)}
      </select></label>
      {proposing && <>{blocked || approvals ? <p className="ad-warn">{blocked || "Monitor approval has already started."}</p>:
        <label>Proposed payout in TestUSDT<input value={amount} inputMode="decimal" placeholder="0.00" disabled={saving} onChange={e=>setAmount(e.target.value)} required/>
          <small>Up to the reported loss or 100 TestUSDT, whichever is lower. Test tokens have no cash value.</small></label>}</>}
      <label>Private reason or note<textarea value={note} onChange={e=>setNote(e.target.value)} minLength={5} maxLength={800} rows={3} required disabled={saving} placeholder="What did you check, and why? Leave out secrets and personal details."/></label>
      {problem && <div className="ad-error" role="alert">{problem} <button type="button" onClick={reloadCase}>Reload case</button></div>}
      {notice && <p role="status" className="ad-green">{notice}</p>}
      <button type="submit" className="ad-primary" disabled={busy||saving||note.trim().length<5||!!(proposing && (blocked || approvals || !proposed))}>
        <Icon name="check"/>{saving?"Saving…":from===to?"Save note":"Save review"}</button>
    </form>
    <h3>Review history</h3>
    <ol className="ad-history">{[...history].reverse().map((entry,i)=><li key={history.length-i}>
      <b>{entry.from===entry.to?"Note added":statuses[entry.from]+" → "+statuses[entry.to]}</b>
      {entry.amount && <small>{entry.amount} TestUSDT proposed · Block {entry.block}</small>}
      <p className="ad-note">{entry.note}</p>
      <small><a target="_blank" rel="noreferrer" href={scan+"/address/"+entry.actor}>{short(entry.actor)}</a> · {date(entry.at)}</small>
    </li>)}<li><b>Report received</b><small>{short(report.recipient)} · {date(summary.receivedAt)}</small></li></ol>
  </article>;
}
