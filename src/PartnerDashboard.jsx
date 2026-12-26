import TokenSetup from "./TokenSetup.jsx";
import { useEffect, useState } from "react";
import { formatUnits } from "ethers";
import { useTracker } from "./ClaimTracker.jsx";
import { pilot } from "./claim-index.mjs";
import { same } from "./claim-request.mjs";
import { useDashboardSession } from "./useDashboardSession.js";
import { canIssue, badgePath, partnerFields, partnerStages } from "./partner-policy.mjs";
import { projectActivity } from "./portal-policy.mjs";
import { directory, pilotRestriction, readRoute } from "./partner-route.mjs";
import { Risk, scan, short, when } from "./PartnerPublic.jsx";
import "./PartnerDashboard.css";

const amount=n=>formatUnits(n,6).replace(/\.0$/,"");
const statusLabels={paid:"Paid",pending:"Awaiting approval",expired:"Window closed",none:"Open"};
const guidance={
  submitted:"SafeFi has received your application. Keep your reference for follow-up.",
  review:"SafeFi is checking the project and its disclosures. Look below for requests from the reviewer.",
  rejected:"This application was declined. Check the review history before asking SafeFi to reopen it.",
  suspended:"New purchases are blocked on SafeFi. Earlier receipts remain available for review.",
  approved:"SafeFi has published your review. Check the purchase route separately before testing."
};
function Signal({kind="idle",children}) {
  return <span className={"pd-signal pd-"+kind}>{children}</span>;
}

export default function PartnerDashboard(props) {
  const {wallet,connect,connecting,initialToken}=props;
  const [contract,setContract]=useState(initialToken);
  const [demo,setDemo]=useState(false);
  const {session,api,signIn,busy,problem,lock}=useDashboardSession({...props,partner:true,contract});
  if(session && same(session.project.wallet,wallet)) return <Project getProvider={props.getProvider} session={session} api={api} exit={()=>lock()}/>;
  if(demo)return <section className="sf-review pm pd">
    <div className="ad-row"><div><div className="ad-kicker">BSC Testnet · Public pilot</div>
      <h1>Testnet activity</h1></div><button onClick={()=>setDemo(false)}>Back to sign in</button></div>
    <p>Public transactions for SafeFi’s mock partner token. These records show how the pilot works. They have no monetary value.</p>
    <Activity/>
  </section>;
  return <section className="sf-review pm pd pd-landing">
    <header><div className="ad-kicker">SafeFi · BSC Testnet</div>
      <h1>Partner dashboard</h1>
      <p>Track your application, set up your token and view protected purchases.</p>
      <a href="#developers/embeds">Preview website badges and the protection widget →</a>
    </header>
    <div className="pd-columns">
      <form className="ad-panel pd-login" onSubmit={e=>{e.preventDefault();if(wallet)signIn();else connect();}}>
        <h2>Open your project</h2>
        <p>Use the wallet that signed your application.</p>
        <label>Testnet token contract
          <input required={!!wallet} spellCheck={false} autoCapitalize="none" autoComplete="off" maxLength={42}
            placeholder="0x… contract from your application" disabled={busy||connecting} value={contract} onChange={e=>setContract(e.target.value)}/>
        </label>
        {wallet&&<div className="ad-row"><small>Connected wallet</small><code>{short(wallet)}</code></div>}
        {problem&&<div role="alert" className="ad-error">{problem}</div>}
        <button className="ad-primary" disabled={busy||connecting}>{busy?"Waiting for signature…":connecting?"Connecting…":wallet?"Sign in to dashboard":"Connect applicant wallet"}</button>
        <small>Read-only access for 15 minutes. Signing costs no gas. On mobile, open this page in MetaMask’s browser.</small>
        <a href="#partner">New project? Apply to SafeFi →</a>
      </form>
      <aside className="ad-panel pd-demo">
        <div className="ad-row"><div className="ad-kicker">Public pilot</div><Signal kind="ok">No wallet needed</Signal></div>
        <svg viewBox="0 0 336 82" width="100%" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
          <path strokeDasharray="3 6" opacity=".6" d="M64 39h64m80 0h64"/>
          <path d="m119 34 6 5-6 5m143-10 6 5-6 5"/>
          <g fill="#0c2233"><circle cx="37" cy="39" r="26"/><circle cx="299" cy="39" r="26"/></g>
          <path d="M26 32h22v15H26zm0 5h22m-17 6h4m-8-15h18M288 39l8 8 15-16"/>
          <path fill="#0c3b42" d="m168 4 31 11v21q0 24-31 40-31-16-31-40V15z"/>
          <path d="M157 53V24h22v29l-6-4-5 4-5-4zm6-21h10m-10 7h7"/>
        </svg>
        <div><h2>Explore a protected purchase</h2>
        <p>Follow the premium, coverage receipt and mock payout for SafeFi’s test token.</p></div>
        <button type="button" disabled={busy||connecting} onClick={()=>setDemo(true)}>View testnet activity →</button>
        <small>Uses public BSC Testnet records. No real funds or insurance coverage.</small>
      </aside>
    </div>
  </section>;
}

function Project({session,api,exit,getProvider}) {
  const [model,setModel]=useState(null),[error,setError]=useState(""),[revision,refresh]=useState(0),[busy,setBusy]=useState(false);
  const {token,wallet}=session.project;
  useEffect(()=>{
    let active=true,running=false;
    async function load(){
      if(running||document.hidden)return;
      running=true;setBusy(true);
      try{
        const result=await api({action:"portalView"});
        if(!same(result.data.token,token)||!same(result.data.wallet,wallet))throw Error("Project mismatch. Sign in again.");
        if(active){setModel(result);setError("");}
      }catch(e){
        if(active){setModel(null);setError(e.status===404?"No signed application found for this wallet and token. Check the contract and applicant account. Earlier unsigned forms are separate.":e.message);}
      }finally{running=false;if(active)setBusy(false);}
    }
    load();
    const interval=setInterval(load,60000);
    document.addEventListener("visibilitychange",load);
    return ()=>{active=false;clearInterval(interval);document.removeEventListener("visibilitychange",load);};
  },[revision,session]);
  return <section className="sf-review pm pd">
    <header className="ad-row">
      <div><div className="ad-kicker">Private partner dashboard · BSC Testnet</div>
        <h1>{model?model.data.name+" · "+model.data.symbol:"Partner dashboard"}</h1>
        <small>{short(wallet)} · Locks at {new Date(session.expires*1000).toLocaleTimeString()}</small>
      </div>
      <div className="ad-inline"><button disabled={busy} onClick={()=>refresh(x=>x+1)}>{busy?"Checking…":"Refresh project"}</button><button onClick={exit}>Sign out</button></div>
    </header>
    {error&&<div className="ad-error" role="alert">{error} <button onClick={exit}>Change project</button></div>}
    {!model&&!error&&<p role="status">Looking up your signed application…</p>}
    {model&&<Profile getProvider={getProvider} model={model} revision={revision}/>}
  </section>;
}

function Profile({model,revision,getProvider}){
  const {data,status,reference,received,listed,timeline,incidents,asOf}=model;
  const badge=!listed?"Unpublished":canIssue(listed)?"Verified":listed.rating==="red"?"Suspended":"Restricted";
  const pilotToken=same(data.token,pilot.partnerToken);
  return <>
    <div className="pd-columns pd-profile">
      <article className="ad-panel">
        <div className="ad-row"><h2>Application</h2><Signal kind={status==="approved"?"ok":["rejected","suspended"].includes(status)?"stop":"idle"}>{partnerStages[status]}</Signal></div>
        <code>{reference}</code><p>{guidance[status]}</p>
        <details><summary>Signed project profile</summary>
          <dl className="pm-data">{Object.entries(partnerFields).map(([key,[label]])=><div key={key}><dt>{label}</dt><dd>{data[key]}</dd></div>)}
            <div><dt>Applicant wallet</dt><dd>{data.wallet}</dd></div>
          </dl>
        </details>
        <small>Checked {when(asOf)}</small>
      </article>
      <article className="ad-panel">
        <div className="ad-row"><h2>Verification</h2>{listed?<Risk value={listed.rating}/>:<Signal>Awaiting publication</Signal>}</div>
        <dl className="pm-data">
          <div><dt>Public badge</dt><dd>{listed?<a href={badgePath(data.token)} target="_blank" rel="noreferrer">{badge} ↗</a>:badge}</dd></div>
          <div><dt>Incident reports received</dt><dd>{!listed?"Private until approval":incidents??"Unavailable"}</dd></div>
        </dl>
        <p>{!listed?"Only SafeFi can publish a rating.":({blue:"Enhanced monitoring is active. Check review updates for requested evidence.",yellow:"New purchases are restricted on SafeFi. Review the remediation requests below.",red:"Verification is suspended. Only SafeFi can reinstate the project.",green:"The published rating is normal. This does not guarantee safety or a payout."})[listed.rating]}</p>
        {listed&&<small>Reports are counted by token. Receiving a report does not confirm a loss.</small>}
        <a href={"#developers/embeds/"+data.token}>Get website badge &amp; widget code →</a>
      </article>
    </div>
    {listed&&canIssue(listed)&&!pilotToken?<TokenSetup key={revision} data={data} getProvider={getProvider}/>:<Route token={data.token} record={listed} key={revision}/>}
    <details open className="ad-panel pd-history"><summary>Review history &amp; next steps</summary>
      <ol className="ad-history">
        {[...timeline].reverse().map((event,i)=><li key={i}>
          <div className="ad-row"><b>{partnerStages[event.status]}</b><small>{when(event.at)}</small></div>
          {event.rating&&<Risk value={event.rating}/>}
          {event.guidance&&<p>{event.guidance}</p>}
        </li>)}
        <li><b>Application received</b><small>{when(received)}</small></li>
      </ol>
    </details>
    {listed&&<Activity embedded token={data.token}/>}
  </>;
}

function Route({token,record,publicPilot=false}){
  const [current,set]=useState({}),[retry,change]=useState(0);
  const supported=same(token,pilot.partnerToken);
  useEffect(()=>{
    let active=true,running=false;
    async function refresh(){
      if(!active||running||document.hidden)return;
      running=true;
      try{
        const [route,entry]=await Promise.all([readRoute(token),publicPilot?directory(token):Promise.resolve(record)]);
        if(active)set({route,entry});
      }catch{if(active)set({error:true});}
      finally{running=false;}
    }
    set({});refresh();
    const interval=setInterval(refresh,30000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{active=false;clearInterval(interval);document.removeEventListener("visibilitychange",refresh);};
  },[token,record,publicPilot,retry]);
  const {route,entry,error}=current;
  const status=!route?error?"Unavailable":"Checking…":!route.configured?"Not configured":!route.enabled?"Disabled":route.paused?"Paused":"Enabled";
  const block=!publicPilot&&!record?"This application has no published integration.":
    !supported?"Purchases require an approved green or blue listing and an active route.":
    !route?"Cannot confirm the purchase route yet.":pilotRestriction(entry,route);
  return <article className="ad-panel pd-route">
    <div className="ad-row">
      <div><div className="ad-kicker">Purchase integration</div><h2>{!route&&!error?"Checking checkout…":block?"Checkout unavailable":"Pilot checkout enabled"}</h2></div>
      <Signal kind={status==="Enabled"?"ok":"idle"}>Router · {status}</Signal>
    </div>
    <p>{block||"Only eligible purchases through the SafeFi test router generate coverage receipts. Ordinary trades and transfers are excluded."}</p>
    <div className="ad-row">
      <div><small>Token contract</small><a href={scan+token} target="_blank" rel="noreferrer"><code>{token} ↗</code></a></div>
      <div className="ad-inline">{route&&<small>Block {route.block.toLocaleString()}</small>}<button onClick={()=>change(n=>n+1)}>Check route</button></div>
    </div>
  </article>;
}

function Activity({embedded=false,token=pilot.partnerToken}){
  const {data,busy,error,refresh}=useTracker();
  const [limit,show]=useState(6),[filter,setFilter]=useState("all");
  const [now,tick]=useState(()=>Date.now()/1000);
  useEffect(()=>{const t=setInterval(()=>tick(Date.now()/1000),30000);return ()=>clearInterval(t);},[]);
  const v=data&&projectActivity(data.rows,token,data.time);
  const stale=error||data?.behind>0||!data?.time||Math.abs(now-data.time)>180;
  const filtered=v?.entries.filter(r=>filter==="all"||r.status===filter);
  return <>
    {!embedded&&<Route token={pilot.partnerToken} publicPilot/>}
    <article className="ad-panel pd-activity">
      <div className="ad-row">
        <div><h2>Protected purchases</h2>
          {data&&<small>Block {data.block.toLocaleString()} · {when(data.time*1000)}</small>}
        </div>
        <button disabled={busy} onClick={refresh}>{busy?"Refreshing…":"Refresh activity"}</button>
      </div>
      {!data?<p role="status">Reading testnet receipts…</p>:<>
        {stale?<p role="status" className="ad-warn">Historical snapshot only. The latest block could not be confirmed. Current totals and exposure are unavailable.</p>:
          <p><Signal kind="ok">Finalized</Signal> · {v.purchases} receipts · {v.open} open · {v.pending} awaiting approval · {v.payouts} paid</p>}
        {data.paused===true&&!stale&&<p className="ad-warn">Claim settlement is paused.</p>}
        <div className="pd-metrics">
          {[[stale?"Past volume":"Purchase volume",v.gross,"TestUSDC"],[stale?"Past premiums":"Premiums",v.premiums,"TestUSDC"],
            ["Open exposure cap",stale?null:v.exposure,"TestUSDT"],[stale?"Past payouts":"Paid out",v.paid,"TestUSDT"]].map(([label,n,unit])=>
            <div key={label}><small>{label}</small><strong>{n===null?"—":amount(n)}</strong><small>{unit}</small></div>)}
        </div>
        <small>Exposure sums the net amount of each unpaid receipt within 30 days, capped at 100 TestUSDT per receipt. This is an upper bound, before any loss review or reserve check. All tokens are mock assets.</small>
        <div className="ad-row"><h3>Receipt &amp; premium history</h3>
          <select aria-label="Filter receipts" value={filter} onChange={e=>{setFilter(e.target.value);show(6);}}>
            <option value="all">All receipts</option>
            {Object.entries(statusLabels).map(([k,label])=><option key={k} value={k}>{label}</option>)}
          </select>
        </div>
        <div className="pd-rows">
          {!filtered.length&&<p>No receipts match this filter.</p>}
          {filtered.slice(0,limit).map(r=><div className="pd-receipt" key={r.id}>
            <div><a href={"#claims/"+r.purchase.hash} target="_blank" rel="noreferrer">{short(r.id)} ↗</a><small>{when(r.purchase.time*1000)}</small></div>
            <div><small>Purchase</small>{amount(r.gross)} TestUSDC</div>
            <div><small>Premium</small>{amount(r.premium)} TestUSDC</div>
            <div><Signal kind={r.payout?"ok":"idle"}>{statusLabels[r.status]}</Signal>
              {r.payout&&<small><a href={"https://testnet.bscscan.com/tx/"+r.payout.hash} target="_blank" rel="noreferrer">{amount(r.payout.amount)} TestUSDT ↗</a></small>}</div>
          </div>)}
        </div>
        {filtered.length>limit&&<button onClick={()=>show(n=>n+12)}>Show more receipts</button>}
      </>}
    </article>
  </>;
}
