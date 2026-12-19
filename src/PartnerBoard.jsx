import { useEffect, useState } from "react";
import TokenSetup from "./TokenSetup.jsx";
import { guardian } from "./admin-policy.mjs";
import { partnerFields, factors, findings, riskOf, partnerStages, badgePath, ratings } from "./partner-policy.mjs";
import { disableIntegration, readRoute } from "./partner-route.mjs";
import { Risk, scan, short, when } from "./PartnerPublic.jsx";
import { pilot } from "./claim-index.mjs";

const labels={start:"Start review",assess:"Save assessment",approve:"Approve partner",reject:"Reject application",reopen:"Reopen review",
  suspend:"Suspend partner",restore:"Reinstate partner",reassess:"Update rating",suspendNote:"Add incident note"};
const choices={submitted:["start","reject"],review:["assess","approve","reject"],rejected:["reopen"],
  approved:["reassess","suspend"],suspended:["suspendNote","restore"]};
const blank=Object.fromEntries(Object.keys(factors).map(k=>[k,"unknown"]));
const summaryFields=["entity","control","treasury","liquidity","permissions","audit","plan"];
export default function PartnerBoard({api,exit,expires,getProvider}){
  const [rows,setRows]=useState(null),[filter,setFilter]=useState("all"),[query,setQuery]=useState(""),[focus,setFocus]=useState("");
  const [revision,reload]=useState(0),[problem,setProblem]=useState(""),[risk,setRisk]=useState("");
  useEffect(()=>{
    let alive=true;
    (async()=>{
      setRows(null);setProblem("");
      try {
        const items=new Map();let offset=0;
        do{
          const page=await api({action:"partnerQueue",offset});
          if(!alive)return;
          for(const r of page.rows)items.set(r.key,r);
          offset=page.next;
        }while(offset!=null);
        setRows([...items.values()].sort((a,b)=>b.received.localeCompare(a.received)));
      }catch(e){if(alive)setProblem(e.message);}
    })();
    return ()=>{alive=false;};
  },[revision]);
  const shown=(rows||[]).filter(r=>(filter==="all"||filter===r.status)&&(!risk||risk===r.rating)&&
    [r.name,r.symbol,r.reference,r.token].some(v=>v.toLowerCase().includes(query.trim().toLowerCase())));
  const selected=shown.find(r=>r.key===focus)||shown[0];
  function update(r){setRows(old=>old?.map(row=>r.key===row.key?r:row));setFocus(r.key);setFilter("all");setRisk("");}
  return <section className="sf-review pm">
    <div className="ad-top"><div><div className="ad-kicker">Administration / BSC Testnet</div><h1>Partner management</h1></div>
      <div className="ad-inline"><div className="ad-right"><b>{short(guardian)}</b><small>Locks at {new Date(expires*1000).toLocaleTimeString()}</small></div><button onClick={exit}>Lock</button></div>
    </div>
    <div className="ad-stats">{[["all","All applications"],["submitted","New applications"],["approved","Approved"],["suspended","Suspended"]].map(([s,l])=>
      <button key={s} aria-pressed={filter===s} onClick={()=>{setFilter(s);setRisk("");setQuery("");}}>
        <span>{l}</span><strong>{rows?rows.filter(r=>s==="all"||r.status===s).length:"–"}</strong></button>)}</div>
    <div className="ad-bar"><span>Application decisions are private until a listing is approved.</span>
      <a href="#verify" target="_blank" rel="noreferrer">Public register ↗</a><a href="#partner" target="_blank" rel="noreferrer">Application form ↗</a></div>
    <div className="ad-board">
      <aside className="ad-panel ad-inbox">
        <div className="ad-row"><h2>Applications</h2><button onClick={()=>reload(x=>x+1)}>Refresh</button></div>
        <div className="ad-tools">
          <input type="search" aria-label="Search applications" placeholder="Project, contract or reference" value={query} onChange={e=>setQuery(e.target.value)}/>
          <select aria-label="Application status" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All statuses</option>
            {Object.entries(partnerStages).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select>
          <select aria-label="Risk rating" value={risk} onChange={e=>setRisk(e.target.value)}><option value="">All risk ratings</option>
            {Object.entries(ratings).map(([k,v])=><option value={k} key={k}>{k.toUpperCase()} · {v}</option>)}</select>
        </div>
        {problem && <p className="ad-error" role="alert">{problem}</p>}
        {rows && <small>{shown.length} of {rows.length} applications</small>}
        <div className="ad-cases">{shown.map(r=><button key={r.key} aria-pressed={selected?.key===r.key} onClick={()=>setFocus(r.key)}>
          <div className="ad-row"><b>{r.name} · {r.symbol}</b><span className="ad-badge">{partnerStages[r.status]}</span></div>
          <code>{r.reference}</code><small>{when(r.received)}</small>{r.rating && <Risk value={r.rating}/>}
        </button>)}</div>
      </aside>
      {selected?<PartnerCase key={selected.key} item={selected} update={update} api={api} getProvider={getProvider}/>:
        <div className="ad-panel ad-empty"><h2>{problem?"Queue unavailable":!rows?"Loading applications…":rows.length?"No matching applications":"No applications yet"}</h2>
        <p>{problem?"Refresh to retry.":rows?.length?"Change the filters to see other applications.":"New signed applications will appear here. Earlier Netlify Forms submissions are separate."}</p></div>}
    </div>
  </section>;
}

function PartnerCase({item,update,api,getProvider}){
  const [entry,setEntry]=useState(null),[problem,setProblem]=useState(""),[revision,reload]=useState(0);
  const [decision,choose]=useState(""),[reason,setReason]=useState(""),[checks,setChecks]=useState(blank),[evidence,setEvidence]=useState("");
  const [identity,setIdentity]=useState(false),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
  const [guidance,setGuidance]=useState("");
  function adopt(result){
    const last=result.history.at(-1);
    setEntry(result);setChecks(last?.checks||blank);setEvidence(last?.evidence||"");
    choose(choices[result.summary.status][0]);setReason("");setGuidance("");setIdentity(false);setConfirm(false);
  }
  useEffect(()=>{
    let alive=true;
    setEntry(null);setProblem("");setNotice("");
    api({action:"partnerDetail",key:item.key}).then(data=>{if(alive){adopt(data);if(data.summary.revision!==item.revision)update(data.summary);}}).catch(e=>{if(alive)setProblem(e.message);});
    return ()=>{alive=false;};
  },[item.key,revision]);
  const retry=<button type="button" onClick={()=>reload(x=>x+1)}>Reload application</button>;
  if(!entry)return <div className="ad-panel ad-empty">{problem?<><p role="alert">{problem}</p>{retry}</>:<p>Opening application…</p>}</div>;
  const {summary:r,data,history}=entry;
  const official=["approved","suspended"].includes(r.status);
  const publish=["approve","reassess","restore"].includes(decision);
  const evaluate=publish||decision==="assess",danger=decision==="suspend"||decision==="reject";
  const rating=riskOf(checks),missing=Object.values(checks).includes("unknown");
  const invalid=publish && (!identity||missing||rating==="red"||data.wallet===guardian);
  const ready=!busy && !invalid && reason.trim().length>=8 && (!(evaluate||decision==="suspend")||evidence.trim().length>=8) && (!(publish||danger)||confirm);
  const reset=()=>{setNotice("");setProblem("");setConfirm(false);};
  async function save(e){
    e.preventDefault(); if(!ready)return;
    setBusy(true);setProblem("");setNotice("");
    try {
      const result=await api({action:"partnerDecision",key:r.key,revision:r.revision,decision,checks,evidence,reason,identity,confirm,guidance:guidance.trim()});
      adopt(result);update(result.summary);
      setNotice(decision==="suspend"?"Suspended on SafeFi. Check the route below for any remaining on-chain access.":"Saved to review history.");
    }catch(e){setProblem(e.message);}finally{setBusy(false);}
  }
  return <article className="ad-panel ad-detail">
    <div className="ad-row"><code>{r.reference}</code><span className="ad-badge">{partnerStages[r.status]}</span></div>
    <h2>{r.name} · {r.symbol}</h2><small>Received {when(r.received)} · BSC Testnet · Wallet signature verified</small>
    <div className="ad-facts"><div><small>Current assessment</small><Risk value={r.rating}/></div>
      <div><small>Public verification</small>{official?<a href={badgePath(data.token)} target="_blank" rel="noreferrer">{r.status==="suspended"?"View suspension":"View badge"} ↗</a>:"Unpublished"}</div>
    </div>
    <dl className="pm-data">
      <div><dt>Token contract</dt><dd><a href={scan+data.token} target="_blank" rel="noreferrer">{data.token} ↗</a></dd></div>
      <div><dt>Applicant wallet</dt><dd>{data.wallet}</dd></div>
      <div><dt>Contact email</dt><dd>{data.email}</dd></div>
      <div><dt>Website · unverified</dt><dd><a href={data.website} target="_blank" rel="noopener noreferrer nofollow">{data.website} ↗</a></dd></div>
    </dl>
    <details><summary>Ownership, security and integration disclosures</summary>
      <dl className="pm-data">{summaryFields.map(k=><div key={k}><dt>{partnerFields[k][0]}</dt><dd>{data[k]}</dd></div>)}
        <div><dt>Applicant accepted</dt><dd>{data.policy} · {when(data.issued*1000)}</dd></div></dl>
    </details>
    {notice && <p role="status" className="ad-green pm-notice">{notice}</p>}
    {official && <RouteControl key={r.revision} token={data.token} suspended={r.status==="suspended"||r.rating==="yellow"} getProvider={getProvider}/>}
    {r.status==="approved"&&["green","blue"].includes(r.rating)&&data.token!==pilot.partnerToken&&<TokenSetup key={r.revision+"-setup"} data={data} admin getProvider={getProvider}/>}

    <form onSubmit={save}>
      <h3>{r.status==="submitted"?"Review application":"Partner decision"}</h3>
      <label>Action<select value={decision} disabled={busy} onChange={e=>{choose(e.target.value);reset();setIdentity(false);setReason("");if(e.target.value==="suspend")setEvidence("");}}>
        {choices[r.status].map(a=><option value={a} key={a}>{labels[a]}</option>)}</select></label>
      {evaluate && <div className="pm-riskbox">
        <div className="ad-row"><h3>Risk assessment</h3><Risk value={rating}/></div>
        <p>The highest concern sets the rating. Missing evidence blocks approval. Use monitoring for unresolved signals and document confirmed incidents separately.</p>
        {Object.entries(factors).map(([k,v])=><label key={k}>{v}<select disabled={busy} value={checks[k]} onChange={e=>{setChecks({...checks,[k]:e.target.value});reset();}}>
          {Object.entries(findings).map(([a,b])=><option value={a} key={a}>{b}</option>)}</select></label>)}
        {missing && <small>Save an assessment to record missing evidence before a final decision.</small>}
        {rating==="red" && <p className="ad-warn">Critical risk blocks publication. Reject a new application or suspend an existing partner.</p>}
      </div>}
      {(evaluate||decision==="suspend")&&<label>Evidence and sources<input disabled={busy} value={evidence} onChange={e=>{setEvidence(e.target.value);reset();}} maxLength={600} placeholder="Record sources, confirmed findings and unverified signals"/></label>}
      {publish && <>
        <label className="pm-check"><input type="checkbox" checked={identity} disabled={busy} onChange={e=>{setIdentity(e.target.checked);reset();}}/>I independently verified the project, contract and applicant authority.</label>
        {data.wallet===guardian && <p className="ad-warn">You cannot approve your own application.</p>}
        <p>Publishing a badge does not activate a router. Yellow restricts new purchases on SafeFi.</p>
      </>}
      <label>Private reason<input value={reason} disabled={busy} onChange={e=>{setReason(e.target.value);reset();}} maxLength={600} placeholder="Explain the decision in at least eight characters"/></label>
      <label>Applicant instructions (optional)
        <input value={guidance} disabled={busy} onChange={e=>{setGuidance(e.target.value);reset();}} minLength={8} maxLength={480} placeholder="Request audit evidence or describe the next step"/>
        <small>Visible to this applicant in their dashboard. Leave out internal notes, customer data and sensitive findings.</small>
      </label>
      {decision==="suspend" && <p className="ad-warn">Suspension changes the public record to red and blocks new website purchases. Disabling the router requires a separate wallet transaction. Earlier receipts remain valid for review.</p>}
      {(publish||danger)&&<label className="pm-check"><input type="checkbox" checked={confirm} disabled={busy} onChange={e=>setConfirm(e.target.checked)}/>
        {publish?"Publish this decision and project details to the testnet register.":decision==="reject"?"Reject this application privately.":"Publish the suspension immediately."}</label>}
      {problem&&<div className="ad-error" role="alert">{problem} {retry}</div>}
      <button className={danger?"pm-danger":"ad-primary"} disabled={!ready}>{busy?"Saving…":labels[decision]}</button>
    </form>
    <h3>Decision history</h3><ol className="ad-history">
      {[...history].reverse().map((event,i)=><li key={history.length-i}><b>{labels[event.decision]} · {partnerStages[event.from]} → {partnerStages[event.status]}</b>
        <p>{event.reason}</p><small>{short(event.actor)} · {when(event.at)}</small>
        {event.guidance&&<p><b>Shared with applicant</b> · {event.guidance}</p>}
        {event.rating&&<details><summary>{event.rating.toUpperCase()} · Evidence and checks</summary>
          <p>{event.evidence}</p>{event.identity&&<small>Identity and authority confirmed by reviewer</small>}
          {event.checks && Object.entries(event.checks).map(([k,v])=><p key={k}>{factors[k]} · {findings[v]}</p>)}</details>}</li>)}
      <li><b>Application signed</b><small>{short(data.wallet)} · {when(r.received)}</small></li></ol>
  </article>;
}

function RouteControl({token,suspended,getProvider}){
  const [route,setRoute]=useState(null),[error,setError]=useState(""),[rev,refresh]=useState(0);
  const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[hash,setHash]=useState("");
  useEffect(()=>{
    let alive=true;setError("");setRoute(null);
    readRoute(token).then(r=>{if(alive)setRoute(r);}).catch(()=>{if(alive)setError("Unable to check the testnet router.");});
    return ()=>{alive=false;};
  },[token,rev]);
  async function stop(){
    if(busy||!confirm||!suspended)return;
    setBusy(true);setError("");
    try{
      const provider=getProvider(),tx=await disableIntegration(provider,token);setHash(tx);setConfirm(false);
      for(let n=0;n<24;n++){
        const receipt=await provider.request({method:"eth_getTransactionReceipt",params:[tx]});
        if(receipt){if(BigInt(receipt.status)!==1n)throw Error("Transaction reverted.");refresh(v=>v+1);return;}
        await new Promise(done=>setTimeout(done,2000));
      }
      setError("Confirmation pending. Check BscScan before retrying.");
    }catch(e){setError(e.code===4001?"Transaction cancelled. Check the on-chain route.":"Router change unconfirmed. Recheck the owner, network and transaction status.");}
    finally{setBusy(false);}
  }
  return <div className="pm-route">
    <div className="ad-row"><b>On-chain purchase route</b><button disabled={busy} onClick={()=>refresh(x=>x+1)}>Check route</button></div>
    {route && <p>{!route.configured?"Not configured":route.enabled?"Enabled":"Disabled"}{route.paused?" · Router paused":""} · Block {route.block}</p>}
    {suspended && route?.enabled && <>
      <p className="ad-warn">Direct router access is still configured. Disable only this token on BSC Testnet. This requires the router owner and testnet gas.</p>
      <a href={scan+pilot.protectedPurchaseRouter} target="_blank" rel="noreferrer">Check purchase router ↗</a>
      <label className="pm-check"><input type="checkbox" checked={confirm} disabled={busy} onChange={e=>setConfirm(e.target.checked)}/>Disable the integration for {token}.</label>
      <button className="pm-danger" disabled={!confirm||busy} onClick={stop}>{busy?"Waiting for wallet and confirmation…":"Disable route in wallet"}</button>
    </>}
    {hash&&<a href={"https://testnet.bscscan.com/tx/"+hash} target="_blank" rel="noreferrer">View transaction ↗</a>}
    {error&&<p role="alert" className="ad-warn">{error}</p>}
  </div>;
}
