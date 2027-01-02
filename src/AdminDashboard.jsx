import { useEffect, useMemo, useRef, useState } from "react";
import { assessClaims } from "./claim-screening.mjs";
import { imageQueue,scanImages } from "./visual-scan.mjs";
import { formatUnits } from "ethers";
import { guardian, moves, recommendation, statuses, paymentFor, withPayment, mergePayments } from "./admin-policy.mjs";
import { Findings, PaymentRecord } from "./ReviewCentre.jsx";
import { questions, exerciseReceipt } from "./review-centre.mjs";
import { same, windowSeconds } from "./claim-request.mjs";
import { useTracker } from "./ClaimTracker.jsx";
import { pilot } from "./claim-index.mjs";
import "./AdminDashboard.css";
import { EvidenceDownloads } from "./ClaimEvidence.jsx";
import ScreenshotComparison from "./ScreenshotComparison.jsx";
import EvidenceDecisions from "./EvidenceDecisions.jsx";
import { useDashboardSession } from "./useDashboardSession.js";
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

export default function AdminDashboard({wallet,connect,connecting,getProvider,ensureNetwork}) {
  const [area,setArea]=useState(window.location.hash==="#admin/partners"?"partners":"claims");
  useEffect(()=>{
    const sync=()=>setArea(window.location.hash==="#admin/partners"?"partners":"claims");
    window.addEventListener("hashchange",sync);
    return ()=>window.removeEventListener("hashchange",sync);
  },[]);
  const {session,authorized,api,lock,signIn,busy,problem}=useDashboardSession({wallet,getProvider,ensureNetwork});
  if(session && authorized) return <>
    <nav className="pm-nav" aria-label="Admin sections">
      <a href="#admin" aria-current={area==="claims"?"page":undefined}>Claim reviews</a>
      <a href="#admin/monitors">Monitor centre</a>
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
      <div className="rc-links"><a href="#claims">Public tracker →</a><a href="#admin/monitors">Monitor centre →</a></div>
    </div>
  </section>;
}

function Badge({value}) {return <span className={"ad-badge ad-"+value}>{statuses[value]}</span>}

const reasons={
  purchase:["Same purchase transaction","Check whether one purchase produced multiple valid receipts."],
  file:["Identical file on another claim","Compare the original files and follow-up attachments. A shared screenshot may document a wider incident."],
  visual:["Similar screenshot on another claim","This may be a crop, resize or edit. Compare the amounts, addresses and transaction references in both files. Shared layouts can look alike."],
  transaction:["Transaction cited on another claim","Check the linked testnet transaction against each recipient and purchase."],
  incident:["Matching incident details","The same wallet reported the same incident time, category and loss. Verify each loss separately."],
  burst:["Three or more claims in 24 hours","This recipient submitted several reports in one day. Check for a shared incident or test run."]
};

function RiskPanel({risk,openCase,stale,rows,item,api,imageNote,assessFile}){
  const [expanded,setExpanded]=useState(false);
  const [selection,setSelection]=useState(null);
  if(!risk || stale)return <div className="ad-risk ad-warn" role="status">Checks unavailable or out of date. Refresh the review queue before relying on the score.</div>;
  const total=rows.length;
  const other=selection&&rows.find(r=>r.coverageId===selection.pair.id);
  const valid=other&&item.revision===selection.revision&&other.revision===selection.otherRevision&&
    risk.flags.some(f=>f.kind===selection.kind&&f.pairs?.some(p=>p.id===other.coverageId&&
      p.own===selection.pair.own&&p.theirs===selection.pair.theirs));
  return <section className="ad-risk" aria-label="Fraud checks">
    <div className="ad-row">
      <h3><Icon name="shield"/> Fraud checks</h3>
      <strong className={"ad-priority ad-priority-"+risk.level}>{risk.level} · {risk.score}/100</strong>
    </div>
    <small>Checked against {Math.max(0,total-1)} other signed {total===2?"report":"reports"} · Guardian only</small>
    {imageNote&&<small className="ad-warn">{imageNote}</small>}
    {risk.flags.length===0 ? <p>{imageNote?"No matches in completed checks.":"No matching patterns in this queue."} Verify the loss separately.</p> :
      risk.flags.map(({kind,points,related,pairs})=><div key={kind} className="ad-match">
        <div className="ad-row"><b>{reasons[kind][0]}</b><strong>{points?"+"+points:"Included"}</strong></div>
        <p>{reasons[kind][1]}</p>
        <div className="ad-related">{related.map(id=>{
          const match=rows.find(r=>r.coverageId===id);
          const links=pairs?.filter(p=>p.id===id)||[];
          return <div className="ad-links" key={id}>
            <button type="button" onClick={()=>openCase(id)}>
              {links.length===1&&<span>File {links[0].own} here · File {links[0].theirs} there</span>}
              Open SF97-{id.slice(2,18).toUpperCase()} →
            </button>
            {match&&links.map(pair=><button className="ad-compare" key={pair.own+"-"+pair.theirs} type="button"
              aria-haspopup="dialog" aria-label={"Compare screenshots with "+match.reference+", files "+pair.own+" and "+pair.theirs}
              onClick={()=>setSelection({kind,pair,revision:item.revision,otherRevision:match.revision})}>
              <svg aria-hidden="true" width="18" height="18" fill="none" viewBox="0 0 20 20" stroke="currentColor" strokeWidth="1.6"><rect x="1.5" y="3" width="7" height="14" rx="1.5"/><rect x="11.5" y="3" width="7" height="14" rx="1.5"/></svg>
              Compare screenshots{links.length>1&&(" · "+pair.own+" / "+pair.theirs)}
            </button>)}
          </div>;
        })}</div>
      </div>)}
    <small>Use this score to prioritize review. Only the existing review and settlement rules can block a payout.</small>
    <button className="ad-explain" type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?"Hide scoring rules":"How scoring works"} {expanded?"−":"+"}</button>
    {expanded&&<div className="ad-rules">
      <p>Each rule counts once, up to 100 points. Routine is 0, Review is 1–59 and High starts at 60. A high score alone cannot establish fraud.</p>
      <p>Same purchase +70 · Identical file +45 · Shared testnet transaction +30 · Matching incident +25 · Wallet burst +20.</p>
      <p>A similar screenshot adds 30 points. If an identical file already adds 45, visual matches add no further points.</p>
      <p>Includes paid and closed reports and follow-up files. Visual checks compare PNG, JPEG and WebP images. Large edits, tight crops or sparse images may be missed. Up to three related cases appear per rule.</p>
    </div>}
    {valid&&<ScreenshotComparison api={api} current={item} related={other} pair={selection.pair}
      onAssess={()=>{assessFile(selection.pair.own);setSelection(null);}}
      exact={selection.kind==="file"} onClose={()=>setSelection(null)}/>}
  </section>;
}

function useImageChecks(rows,api,refreshTime){
  const [state,setState]=useState(null);
  const items=useMemo(()=>imageQueue(rows||[]),[rows]);
  const needed=items.some(item=>item[0]!==items[0][0]);
  // Never apply matches from a previous queue to newly arrived evidence.
  const key=needed?JSON.stringify([items,refreshTime]):"";
  useEffect(()=>{
    if(!key){setState(null);return;}
    const controller=new AbortController();
    const run=async()=>{
      try{
        const result=await scanImages(items,api,controller.signal,(done,total)=>{
          if(!controller.signal.aborted&&done<total)setState({key,progress:done+" of "+total});
        });
        if(!controller.signal.aborted)setState({key,...result});
      }catch{if(!controller.signal.aborted)setState({key,failed:true});}
    };
    run();
    return ()=>controller.abort();
  },[key]);
  if(!needed)return {};
  const current=state?.key===key?state:null;
  if(current?.failed)return {note:"Image checks incomplete. Refresh the queue to retry."};
  if(!current?.pairs)return {note:"Comparing screenshots… "+(current?.progress||"")};
  if(current.skipped)return {pairs:current.pairs,note:"Image checks partial. "+current.skipped+" of "+items.length+" images could not be compared. Review the originals."};
  return {pairs:current.pairs,complete:items.length};
}

export function ReviewBoard({api,exit,expires}) {
  const tracker=useTracker();
  const [rows,setRows]=useState(null),[filter,setFilter]=useState("all"),[query,setQuery]=useState("");
  const [focus,setFocus]=useState(null),[busy,setBusy]=useState(false),[problem,setProblem]=useState("");
  const [time,setTime]=useState(0), [limit,setLimit]=useState(12);
  const [riskFilter,setRiskFilter]=useState("all");
  const images=useImageChecks(rows,api,time);
  const scores=useMemo(()=>assessClaims(rows||[],images.pairs),[rows,images.pairs]);
  const incomplete=!!problem||!!rows&&rows.length!==scores.size;
  const current=useRef(0);
  async function refresh(background=false) {
    const sequence=++current.current;
    setBusy(true);setProblem("");
    try {
      let offset=0,total=null;
      const items=new Map();
      do {
        const page=await api({action:"queue",offset});
        if(sequence!==current.current) return;
        if(total===null)total=page.total;
        if(page.total!==total || (page.next!=null&&page.next<=offset))throw Error("Reports changed during loading. Refresh the queue.");
        for(const row of page.rows) items.set(row.coverageId,row);
        offset=page.next;
      } while(offset!=null);
      if(items.size!==total)throw Error("Some reports are missing. Refresh the queue.");
      const list=[...items.values()].sort((a,b)=>b.receivedAt.localeCompare(a.receivedAt));
      setRows(old=>mergePayments(list,old));
      if(background!==true)setTime(Date.now());
    } catch(e) { if(sequence===current.current) setProblem(e.message); }
    finally { if(sequence===current.current) setBusy(false); }
  }
  useEffect(()=>{ refresh(); return ()=>{current.current++;}; },[]);
  const chain=tracker.data;
  const offline=tracker.error || !chain || !!chain.behind || Math.abs(Date.now()/1000-chain.time)>180;
  useEffect(()=>{
    if(!offline||busy)return;
    const check=()=>{if(!document.hidden)refresh(true);};
    const timer=setInterval(check,30000);
    document.addEventListener("visibilitychange",check);
    return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",check);};
  },[offline,busy]);
  // Follow the same finalized blocks as the public tracker without replacing
  // the guardian's draft or refetching the signed reports on every tick.
  const remember=(id,payout)=>setRows(old=>old?.map(r=>r.coverageId===id?withPayment(r,payout):r));
  useEffect(()=>{
    if(!rows||!chain||offline)return;
    const index=new Map(chain.rows.filter(r=>r.payout).map(r=>[r.id,r]));
    const next=rows.map(r=>{
      if(r.payout||!index.has(r.coverageId))return r;
      try{return withPayment(r,paymentFor(r,index.get(r.coverageId),chain.block));}
      catch{return r;}
    });
    if(next.some((r,i)=>r!==rows[i]))setRows(old=>mergePayments(old,next));
  },[chain,rows,offline]);
  const flagged=r=>scores.get(r.coverageId)?.score>0;
  const active=r=>!["closed","paid"].includes(r.status);
  const priority=r=>active(r)?scores.get(r.coverageId)?.score||0:0;
  const filtered=(rows||[]).filter(r=>(filter==="all"||r.status===filter) &&
    (incomplete||riskFilter==="all"||(riskFilter==="flagged"?flagged(r):riskFilter==="visual"?
      scores.get(r.coverageId)?.flags.some(f=>f.kind==="visual"):scores.get(r.coverageId)?.level===riskFilter)) &&
    [r.reference,r.recipient,r.category,r.purchaseHash,r.coverageId,r.payout?.hash].some(v=>v?.toLowerCase().includes(query.trim().toLowerCase())));
  if(!incomplete)filtered.sort((a,b)=>priority(b)-priority(a));
  const count=stage=>rows?rows.filter(r=>stage==="all"||stage===r.status).length:"–";
  const selected=filtered.find(r=>r.coverageId===focus) || filtered[0];
  const update=summary=>{
    setRows(old=>old.map(r=>r.coverageId===summary.coverageId?withPayment({...summary,screen:r.screen},r.payout):r));
    setFilter("all");setRiskFilter("all");setFocus(summary.coverageId);
  };
  const openCase=id=>{
    setFilter("all");setRiskFilter("all");setQuery("");setFocus(id);
    setLimit(rows.length);
    requestAnimationFrame(()=>document.querySelector(".ad-detail, .ad-board > .ad-empty")?.scrollIntoView({block:"start"}));
  };
  const paid=(chain?.rows||[]).filter(r=>r.payout);
  return <section className="sf-review">
    <div className="ad-top"><div><div className="ad-kicker">Administration / BSC Testnet</div><h1>Claim reviews</h1></div>
      <div className="ad-inline"><div className="ad-right"><b>{short(guardian)}</b><small>Locks at {new Date(expires*1000).toLocaleTimeString()}</small></div>
        <button onClick={exit}><Icon name="lock"/> Lock</button></div>
    </div>
    <div className="ad-stats">
      {[["all","All reports","list"],["received","New reports","clock"],["review","In review","search"],["ready","Ready for monitors","shield"],["paid","Paid","check"]].map(([s,label,icon])=>
        <button key={s} aria-pressed={filter===s} onClick={()=>{setFilter(s);setRiskFilter("all");setQuery("");setLimit(12);}}>
          <span><Icon name={icon}/>{label}</span><strong>{count(s)}</strong>
        </button>)}
    </div>
    <div className="ad-bar">
      <span className={offline||chain.paused?"ad-warn":"ad-green"}>{offline?tracker.busy?"Checking testnet…":"Live verification unavailable":chain.paused?"Settlement paused":"Settlement active"}</span>
      {chain && <><span>{offline?"Last indexed":"Finalized"} block {chain.block.toLocaleString()}</span>
        <span>{paid.length} payouts · {formatUnits(paid.reduce((sum,r)=>sum+r.payout.amount,0n),6)} TestUSDT across pilot</span></>}
      <button disabled={tracker.busy} onClick={tracker.refresh}><Icon name="refresh" size={15}/> Check chain</button>
    </div>
    <small>Payments refresh every 30 seconds while visible. The Paid count includes signed reports only. Pilot totals include all payments. <a href={scan+"/address/"+pilot.usdtClaimSettlement} target="_blank" rel="noreferrer">Current settlement ↗</a> · Keep the <a href={scan+"/address/"+pilot.legacySettlement} target="_blank" rel="noreferrer">original settlement</a> paused.</small>
    {problem && <div role="alert" className="ad-error">{problem} {rows && "Showing the last queue loaded."}</div>}
    <div className="ad-board">
      <aside className="ad-panel ad-inbox">
        <div className="ad-row"><h2>Review queue</h2><button disabled={busy} onClick={refresh}><Icon name="refresh" size={15}/>{busy?"Loading…":"Refresh"}</button></div>
        <div className="ad-tools"><label><Icon name="search" size={16}/><input type="search" aria-label="Search reports" placeholder="Reference, wallet or transaction" value={query} onChange={e=>{setQuery(e.target.value);setLimit(12);}}/></label>
        <select aria-label="Filter by review status" value={filter} onChange={e=>{setFilter(e.target.value);setLimit(12);}}>
          <option value="all">All statuses</option>{stages.map(s=><option key={s} value={s}>{statuses[s]} ({count(s)})</option>)}
        </select>
        <select aria-label="Filter by risk" value={incomplete?"all":riskFilter} disabled={!rows||incomplete} onChange={e=>{setRiskFilter(e.target.value);setLimit(12);}}>
          <option value="all">All risk levels</option>
          <option value="flagged">Flagged reports</option>
          <option value="visual">Similar screenshots</option>
          {["High","Review","Routine"].map(level=><option key={level} value={level}>{level} priority</option>)}
        </select></div>
        {rows && (incomplete ? <small className="ad-warn">Risk checks incomplete · Refresh queue</small> :
          <small className="ad-screen-summary"><Icon name="shield" size={15}/> {rows.filter(r=>active(r)&&flagged(r)).length} open reports flagged · Highest scores first</small>)}
        {!incomplete&&(images.note||images.complete)&&<small role="status" className={images.note?"ad-warn":"ad-green"}>
          {images.note||("Visual checks complete · "+images.complete+" images")}
        </small>}
        {time>0 && <small>{filtered.length} of {rows.length} · Updated {new Date(time).toLocaleTimeString()}</small>}
        <div className="ad-cases">
        {filtered.slice(0,limit).map(r=><button key={r.coverageId} aria-pressed={selected?.coverageId===r.coverageId} onClick={()=>setFocus(r.coverageId)}>
          <div className="ad-row"><code>{r.reference}</code><Badge value={r.status}/></div>
          {!incomplete&&flagged(r)&&<span className={"ad-priority ad-priority-"+scores.get(r.coverageId).level}>{scores.get(r.coverageId).level} · {scores.get(r.coverageId).score}/100</span>}
          <b>{r.category}</b><small>{r.payout?formatUnits(r.payout.amount,6)+" TestUSDT paid · "+date(r.payout.time*1000):r.loss+" TestUSDC · "+date(r.receivedAt)}</small>
        </button>)}
        {filtered.length>limit && <button onClick={()=>setLimit(n=>n+12)}>Show more reports</button>}</div>
        {!filtered.length && rows && <p>{rows.length?"No reports match these filters.":"No signed reports received."}</p>}
      </aside>
      {selected ? <CasePanel key={selected.coverageId} item={selected} api={api} update={update} remember={remember} busy={busy} synced={time}
        risk={scores.get(selected.coverageId)} imageNote={images.note} openCase={openCase} stale={incomplete} rows={rows}
        receipt={chain?.rows.find(r=>r.id===selected.coverageId)} offline={offline} paused={chain?.paused}/> :
        <div className="ad-panel ad-empty"><Icon name="list" size={32}/><h2>{!rows?problem?"Could not load reports":"Loading reports…":rows.length?"No matching reports":"Your queue is clear"}</h2>
        <p>{!rows?"Refresh the queue to try again.":rows.length?"Try a different search or review status.":"Signed reports will appear here when you refresh. A protected purchase alone does not create a report."}</p></div>}
    </div>
  </section>;
}
function CasePanel({item,api,update,remember,busy,synced,receipt,offline,paused,risk,openCase,stale,rows,imageNote}) {
  const [fileRequest,setFileRequest]=useState(null),[deciding,setDeciding]=useState(false);
  const decisionDraft=useRef(false);
  const [detail,setDetail]=useState(null),[problem,setProblem]=useState(""),[notice,setNotice]=useState("");
  const [note,setNote]=useState(""),[amount,setAmount]=useState(""),[to,setTo]=useState("");
  const [saving,setSaving]=useState(false),[reload,setReload]=useState(0);
  const [brief,setBrief]=useState(""),[question,setQuestion]=useState("incident");
  useEffect(()=>{
    let live=true;
    setProblem("");setDetail(null);setNotice("");setBrief("");setNote("");setAmount("");
    api({action:"detail",coverageId:item.coverageId}).then(data=>{
      if(!live) return;
      if(data.summary.payout)remember(item.coverageId,data.summary.payout);
      setDetail(data);setTo(data.summary.status);setQuestion(data.analysis?.mismatch?"delivery":"incident");
    }).catch(e=>{if(live)setProblem(e.message);});
    return ()=>{live=false;};
  },[item.coverageId,synced,reload]);

  if(!detail) return <div className="ad-panel ad-empty">{problem?<><div className="ad-error" role="alert">{problem}</div><button onClick={()=>setReload(x=>x+1)}>Reload case</button></>:<p>Opening report…</p>}</div>;
  const {report,summary,history}=detail;
  const paid=item.payout||summary.payout;
  const from=paid?"paid":summary.status, last=history.at(-1);
  const matches=receipt && receipt.purchase.hash===report.purchaseHash && same(receipt.recipient,report.recipient);
  const expired=matches && Date.now()/1000>receipt.purchase.time+windowSeconds;
  const approvals=matches ? Math.max(0,...receipt.claims.map(c=>c.approvals.length)):0;
  const audit=detail.analysis;
  const blocked=offline || !matches||!audit?"Wait for a verified receipt.":receipt.payout?"Already paid.":expired?"The 30-day window has closed.":paused?"Settlement is paused.":same(guardian,report.recipient)||same(guardian,receipt.buyer)?"You cannot recommend your own purchase.":audit.blocked;
  const proposing=to==="ready" && from!=="ready";
  const proposed=matches && recommendation(amount,report.loss,receipt.gross-receipt.premium);
  const reloadCase=()=>{setReload(x=>x+1);setAmount("");};
  async function save(e) {
    e.preventDefault();
    if(saving || deciding || busy || paid || receipt?.payout) return;
    setSaving(true);setProblem("");setNotice("");
    try {
      const result=await api({action:"review",coverageId:report.coverageId,revision:summary.revision,to,note,amount,question,brief});
      setDetail({...result,analysis:audit});update(result.summary);setNote("");setAmount("");setBrief("");
      setNotice(from===to?"Private note saved.":"Review saved. The claimant can see the new status in My claim updates.");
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
      <div><small>Monitor approvals{offline&&!paid?" · last seen":""}</small><b>{paid?"2 / 2":matches?approvals+" / 2":"Unavailable"}</b></div>
      <div><small>On-chain payment</small><b>{paid?formatUnits(paid.amount,6)+" TestUSDT":!matches||offline?"Unavailable":expired?"Window closed":"Unpaid"}</b></div>
    </div>
    {paid&&<PaymentRecord paid={paid} purchaseHash={report.purchaseHash} exercise={paid.exercise||!!(matches&&exerciseReceipt(receipt))}/>}
    <RiskPanel risk={risk} imageNote={imageNote} assessFile={number=>setFileRequest({number})} openCase={id=>{
      if((decisionDraft.current||note||amount||brief||to!==from)&&!window.confirm("Discard this unsaved review and open the related report?"))return;
      openCase(id);
    }} stale={stale||summary.revision!==item.revision} rows={rows} item={item} api={api}/>
    <h3>Incident report</h3><p className="ad-note" dir="auto">{report.description}</p>
    <EvidenceDownloads files={detail.attachments} api={api} coverageId={report.coverageId} guardian/>
    <EvidenceDecisions detail={detail} api={api} fileRequest={fileRequest} draft={decisionDraft}
      disabled={busy||saving||stale||summary.revision!==item.revision} saving={deciding} setSaving={setDeciding}
      onSaved={decisions=>setDetail(old=>old&&({...old,decisions}))}/>
    {!paid&&<Findings audit={audit} block={audit?.block}/>}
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
    {from==="ready" && <div className="ad-handoff">
      <h3>Monitor review · {last.amount} TestUSDT</h3>
      {last.assigned?<><p>{last.brief}</p><small>Assigned to {last.assigned.map(short).join(" / ")}</small>
        <a href="#admin/monitors">Open monitor centre →</a></>:<p>Reopen and recommend again to assign eligible monitors.</p>}
    </div>}
    {!paid&&<form onSubmit={save}>
      <h3>Record review</h3>
      <p>Claimants see status changes in their inbox and can opt into email alerts. Private notes stay with the guardian. Saving a review sends no payment.</p>
      {approvals>0&&!receipt?.payout&&<p className="ad-warn">One approval is already on-chain. Reopening or closing stops further approvals on this site. You cannot replace the proposal or revoke that vote.</p>}
      <label>Next step<select value={to} onChange={e=>{setTo(e.target.value);setNotice("");setProblem("");}} disabled={saving}>
        <option value={from}>Add a note · {statuses[from]}</option>
        {moves[from].map(s=><option key={s} value={s}>{s==="review"?from==="received"?"Start review":"Reopen review":statuses[s]}</option>)}
      </select></label>
      {proposing && <>{blocked || approvals ? <p className="ad-warn">{blocked || "Monitor approval has already started."}</p>:
        <label>Proposed payout in TestUSDT<input value={amount} inputMode="decimal" placeholder="0.00" disabled={saving} onChange={e=>setAmount(e.target.value)} required/>
          <small>Up to the reported loss or 100 TestUSDT, whichever is lower. Test tokens have no cash value.</small></label>}</>}
      {proposing&&!blocked&&!approvals&&<label>Summary for the two assigned monitors<textarea required minLength={10} maxLength={800} rows={3} disabled={saving} value={brief} onChange={e=>setBrief(e.target.value)} placeholder="Explain the verified loss and supporting facts. Exclude personal details and private notes."/></label>}
      {to==="evidence"&&from!==to&&<label>Question for the claimant<select value={question} onChange={e=>setQuestion(e.target.value)}>
        <option value="delivery">Transfer details</option><option value="amount">Token amount</option><option value="incident">Incident evidence</option>
      </select><p>{questions[question]}</p></label>}
      <label>Private reason or note<textarea value={note} onChange={e=>setNote(e.target.value)} minLength={5} maxLength={800} rows={3} required disabled={saving} placeholder="What did you check, and why? Leave out secrets and personal details."/></label>
      {problem && <div className="ad-error" role="alert">{problem} <button type="button" onClick={reloadCase}>Reload case</button></div>}
      {notice && <p role="status" className="ad-green">{notice}</p>}
      <button type="submit" className="ad-primary" disabled={busy||saving||deciding||note.trim().length<5||!!(proposing && (blocked || approvals || !proposed))}>
        <Icon name="check"/>{saving?"Saving…":from===to?"Save note":"Save review"}</button>
    </form>}
    <h3>Review history</h3>
    <ol className="ad-history">
    {paid&&<li><b>Paid on BSC Testnet</b><small>{formatUnits(paid.amount,6)} TestUSDT · {date(paid.time*1000)}</small></li>}
    {[...history].reverse().map((entry,i)=><li key={history.length-i}>
      <b>{entry.from===entry.to?"Note added":statuses[entry.from]+" → "+statuses[entry.to]}</b>
      {entry.amount && <small>{entry.amount} TestUSDT proposed · Block {entry.block}</small>}
      {entry.question&&<p>Requested · {questions[entry.question]}</p>}
      {entry.kind&&<strong>{entry.kind==="response"?"Claimant response":"Monitor rejection"}</strong>}
      <p className="ad-note">{entry.note}</p>
      {entry.link&&<a href={entry.link} target="_blank" rel="noreferrer">Evidence on BscScan ↗</a>}
      <small><a target="_blank" rel="noreferrer" href={scan+"/address/"+entry.actor}>{short(entry.actor)}</a> · {date(entry.at)}</small>
    </li>)}<li><b>Report received</b><small>{short(report.recipient)} · {date(summary.receivedAt)}</small></li></ol>
  </article>;
}
