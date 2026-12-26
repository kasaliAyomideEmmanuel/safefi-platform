import { useEffect, useState } from "react";
import { formatUnits, getAddress } from "ethers";
import { advance, checkpoint, groupReceipts, logEndpoint, pilot, readEndpoint, rpcClient, verifyRows, walletView } from "./claim-index.mjs";
import { savedReport } from "./claim-request.mjs";
import { exerciseReceipt } from "./review-centre.mjs";
import {bridgePurchase,readClaimReplenishment} from "./claim-funding.mjs";
import "./ClaimTracker.css";

const explorer = "https://testnet.bscscan.com";
const statuses = {paid:"Paid", pending:"Awaiting approval", none:"No approvals", expired:"Window closed"};
const short = value => value.slice(0,8) + "…" + value.slice(-6);
const date = time => new Date(time*1000).toLocaleString(undefined,{
  day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",
});
const format = value => {
  const [whole,fraction]=formatUnits(value,6).split(".");
  return BigInt(whole).toLocaleString("en-US") + (fraction==="0" ? "" : "."+fraction);
};

function Icon({name,size=18}) {
  const paths={
    refresh:"M20 10a8 8 0 1 0-2 7M20 4v6h-6",
    wallet:"M20 8V5H5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h15v-5M3 7q0 2 2 2h16v6h-5a3 3 0 1 1 0-6M16 12h.2",
    receipt:"M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2zM9 10h6M9 14h4",
    shield:"M12 2l8 3v6c0 5-3 8-8 11-5-3-8-6-8-11V5zM8.5 11.5l2.5 2.5 4.5-5",
    incoming:"M4 15v5h16v-5M12 3v12m-5-5 5 5 5-5",
    arrow:"M6 18 18 6M7 6h11v11",
    chevron:"m6 9 6 6 6-6",
    check:"m5 12 4 4L19 6",
    copy:"M9 9h11v12H9zM5 15H3V3h11v2",
    search:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0zm-2 5 6 6",
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

function ScanLink({hash,address,children}) {
  return <a href={explorer+(hash?"/tx/"+hash:"/address/"+address)} target="_blank" rel="noreferrer" title={hash||address}>{children}<Icon name="arrow" size={13}/></a>;
}

function CopyId({label,value}) {
  const [msg,setMsg]=useState("");
  const copy=async()=>{
    try { await navigator.clipboard.writeText(value); setMsg("Copied"); }
    catch { setMsg("Select the ID to copy"); }
  };
  return <div className="ct-id"><span>{label}</span><code>{value}</code>
    <button className="ct-link" type="button" onClick={copy} aria-label={"Copy "+label}><Icon name="copy" size={14}/>{msg||"Copy"}</button>
  </div>;
}

async function startingPoint(signal) {
  // Static previews can run directly from the checked-in block checkpoint.
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  signal.addEventListener("abort",cancel,{once:true});
  const timer=setTimeout(cancel,4500);
  try {
    const res=await fetch("/.netlify/functions/claim-snapshot",{signal:controller.signal});
    if(res.ok && res.headers.get("content-type")?.includes("application/json")) {
      const saved=await res.json();
      if(Number.isSafeInteger(saved.block) && saved.block>checkpoint.block && Array.isArray(saved.logs)) {
        groupReceipts(saved.logs);
        return saved;
      }
    }
  } catch { /* the client can still catch up from the bundled events */ }
  finally { clearTimeout(timer); signal.removeEventListener("abort",cancel); }
  return checkpoint;
}

export function useTracker() {
  const [data,setData]=useState(null);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState(false);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const ctl=new AbortController();
    const {signal}=ctl;
    let running=false;
    let snapshot;
    async function refresh() {
      if (running || signal.aborted) return;
      running=true;
      setBusy(true);
      try {
        snapshot ||= await startingPoint(signal);
        const next=await advance(snapshot,rpcClient(logEndpoint,signal));
        if (signal.aborted) return;
        const rows=groupReceipts(next.logs);
        let paused;
        try { paused=await verifyRows(rows,next.block,rpcClient(readEndpoint,signal)); }
        catch { paused=await verifyRows(rows,next.block,rpcClient(logEndpoint,signal)); }
        if (signal.aborted) return;
        snapshot=next;
        setData(old=>old&&old.block>next.block?old:{rows,paused,block:next.block,time:next.time,behind:next.behind});
        setError(false);
      } catch {
        if (signal.aborted) return;
        setError(true);
        // Never replace previously verified history with zeros on a failed refresh.
        const saved=snapshot || checkpoint;
        setData(old=>old || {rows:groupReceipts(saved.logs),block:saved.block,time:saved.time});
      } finally {
        running=false;
        if(!signal.aborted) setBusy(false);
      }
    }
    function visible(){ if(!document.hidden) refresh(); }
    refresh();
    const timer=setInterval(visible,30000);
    document.addEventListener("visibilitychange",visible);
    return ()=>{ctl.abort();clearInterval(timer);document.removeEventListener("visibilitychange",visible);};
  },[revision]);
  return {data,busy,error,refresh:()=>setRevision(n=>n+1)};
}

function TrialFunding({row,block}){
  const [result,setResult]=useState(null);
  useEffect(()=>{
    const ctl=new AbortController();
    readClaimReplenishment(rpcClient(readEndpoint,ctl.signal),block,row.id,row.payout.claimId,row.payout.settlement)
      .then(paid=>{if(!ctl.signal.aborted)setResult({block,paid})})
      .catch(()=>{if(!ctl.signal.aborted)setResult({block,error:true})});
    return ()=>ctl.abort();
  },[block,row.id,row.payout.claimId]);
  return <p>{result?.block!==block?"Checking reserve funding…":result.error?"Reserve funding unavailable.":result.paid?
    "The upgraded pool replenished "+format(row.payout.amount)+" TestUSDT. The recipient was paid once.":
    "The payout is recorded. Reserve replenishment is unconfirmed."} <a href="#pools">View pool balances →</a></p>;
}

function Receipt({row,expanded,toggle,onReport,block}) {
  const exercise=exerciseReceipt(row);
  const submitted=expanded && savedReport(row);
  const {purchase,claims,payout,status}=row;
  const approvalCount=Math.max(0,...claims.map(c=>c.approvals.length));
  return <article className="ct-record">
    <button className="ct-row" onClick={toggle} aria-expanded={expanded} aria-controls={"detail-"+row.id}>
      <span className="ct-identity"><span className="ct-token"><Icon name="receipt" size={19}/></span><span><b>{format(row.gross)} TestUSDC</b><small>{date(purchase.time)}</small>{exercise&&<small style={{color:"#ffce87"}}>Single-operator test</small>}</span></span>
      <span className="ct-cell"><small>Premium</small>{format(row.premium)} TestUSDC</span>
      <span className="ct-cell"><small>Approvals</small><span className="ct-count">
        <span className="ct-bars">{[1,2].map(n=><i key={n} className={n<=approvalCount?"on":""}/>)}</span>{approvalCount} / 2</span></span>
      <span className="ct-cell"><small>Recovery</small>{payout ? format(payout.amount)+" TestUSDT" : "—"}</span>
      <span className={"ct-pill ct-"+status}>{status==="paid" && <Icon name="check" size={14}/>}{statuses[status]}</span>
      <span className="ct-expand"><Icon name="chevron"/></span>
    </button>
    <div id={"detail-"+row.id} hidden={!expanded} className="ct-details">
      <div className="ct-detailgrid">
        <div>
          <h3>Purchase receipt</h3>
          <dl>
            <div><dt>Purchased by</dt><dd><ScanLink address={row.buyer}>{short(row.buyer)}</ScanLink></dd></div>
            <div><dt>Recipient</dt><dd><ScanLink address={row.recipient}>{short(row.recipient)}</ScanLink></dd></div>
            <div><dt>After premium</dt><dd>{format(row.gross-row.premium)} TestUSDC</dd></div>
            <div><dt>Partner contract</dt><dd><ScanLink address={row.partner}>{short(row.partner)}</ScanLink></dd></div>
            <div><dt>Tokens received</dt><dd>{row.partner===pilot.partnerToken?format(row.output):row.output.toString()+" base units"}</dd></div>
            <div><dt>30-day window {status==="expired"?"ended":"ends"}</dt><dd>{date(purchase.time+30*86400)}</dd></div>
          </dl>
          <ScanLink hash={purchase.hash}>View purchase</ScanLink>
        </div>
        <div>
          <h3>Claim activity</h3>
          {exercise&&<p>One tester controls both monitor wallets and the recipient. This BSC Testnet exercise checks the payment process. It does not establish an independently verified loss.</p>}
          {claims.length===0 && <p>{status==="expired"?"The 30-day pilot window closed without a payout.":"Receipt recorded. No monitor has approved a claim for this purchase."}</p>}
          {claims.map((claim,i)=><div key={claim.settlement+claim.id} className="ct-claim">
            <ScanLink address={claim.settlement}>{claim.settlement===pilot.legacySettlement?"Original settlement":exercise?"Test settlement":"Independent settlement"}</ScanLink>
            {claims.length>1 && <b>Claim {i+1} · {claim.approvals.length} of 2 approvals</b>}
            {claim.approvals.map((a,j)=><div className="ct-event" key={a.hash}>
              <Icon name="check" size={16}/><div><ScanLink hash={a.hash}>Monitor {j+1} approved</ScanLink><small>{date(a.time)} · {short(a.monitor)}</small></div>
            </div>)}
            {payout?.claimId===claim.id && payout.settlement===claim.settlement && <div className="ct-event"><Icon name="incoming" size={16}/><div>
              <ScanLink hash={payout.hash}>{format(payout.amount)} TestUSDT paid</ScanLink>
              <small>{date(payout.time)} · Receipt used</small></div></div>}
            <CopyId label="Claim ID" value={claim.id}/>
          </div>)}
          {status==="pending" && <p>A second monitor must approve the same claim before payment.</p>}
          {status==="expired" && claims.length>0 && <p>The pilot window closed before payment.</p>}
        </div>
      </div>
      {payout&&<CopyId label="Payout transaction" value={payout.hash}/>}
      {row.purchase.hash===bridgePurchase && <div className="cf-receipt"><strong>Pool upgrade simulation · Mock assets</strong>
        {payout && <TrialFunding row={row} block={block}/>}</div>}
      <CopyId label="Coverage ID" value={row.id}/>
      <a href={"#developers/verify/"+row.id}>Verify this coverage receipt →</a>
      {status==="none" && <div className="cf-receipt">{submitted ? <p>Submitted for review · {submitted.reference} · Saved on this device</p> : <>
        <p>Only the recipient wallet can sign a report.</p><button className="cf-start" onClick={()=>onReport(purchase.hash)}>Submit a claim →</button></>}</div>}
    </div>
  </article>;
}

export default function ClaimTracker({wallet,connectWallet,connecting,onBuy,personal,purchaseHash,onConnect,onReport}) {
  const {data,busy,error,refresh}=useTracker();
  const [scope,setScope]=useState(wallet && personal?"wallet":"all");
  const [address,setAddress]=useState("");
  const [input,setInput]=useState("");
  const [invalid,setInvalid]=useState(false);
  const [filter,setFilter]=useState("all");
  const [open,setOpen]=useState(purchaseHash || null);
  const [limit,setLimit]=useState(10);
  const target=scope==="wallet" ? wallet : scope==="watch" ? address : null;
  const view=data && walletView(data.rows,target,data.time);
  const filtered=view?.entries.filter(r=>filter==="all" || r.status===filter) || [];
  const requested=filtered.findIndex(row=>row.purchase.hash===purchaseHash);
  if(requested>0) filtered.unshift(...filtered.splice(requested,1));
  const outdated=data && (error || data.behind>0 || Date.now()/1000-data.time>180);
  const changeScope=value=>{setScope(value);setOpen(null);setFilter("all");setLimit(10);setInvalid(false);};
  const lookup=e=>{
    e.preventDefault();
    try {
      const value=input.trim();
      if(!/^0x[a-fA-F0-9]{40}$/.test(value)) throw Error();
      setAddress(getAddress(value)); changeScope("watch");
    } catch {setInvalid(true);}
  };
  const stats=[
    ["Protected purchases",view?.purchases,"","receipt"],
    ["Total spent",view && format(view.gross),"TestUSDC","wallet"],
    ["Premiums paid",view && format(view.premiums),"TestUSDC","shield"],
    ["Recovered",view && format(view.paid),"TestUSDT","incoming"],
  ];
  return <section className="ct" aria-label="Claim tracker">
    <div className="ct-top">
      <div><h1>{personal ? <>My <span>protection</span></> : <>Claim <span>tracker</span></>}</h1>
        <p>Follow protected purchases, monitor approvals and recovery payments on BSC Testnet.</p></div>
      <div className="cf-launch">
        <button className="ct-btn" onClick={refresh} disabled={busy}><Icon name="refresh" size={16}/>{busy?"Checking…":"Refresh"}</button>
        <button className="cf-start" onClick={()=>onReport()}>Submit a claim →</button>
      </div>
    </div>

    <nav className="rc-links" aria-label="Claims services">
      <a href="#claims/inbox">My claim updates →</a>
      <a href="#admin/monitors">Monitor centre →</a>
    </nav>
    <div className="ct-controls">
      <div className="ct-tabs">
        <button aria-pressed={scope==="all"} onClick={()=>changeScope("all")}>All activity</button>
        {wallet ? <button aria-pressed={scope==="wallet"} onClick={()=>changeScope("wallet")}>My wallet</button> :
          <button onClick={()=>{onConnect();connectWallet();}} disabled={connecting}><Icon name="wallet" size={16}/>{connecting?"Connecting…":"Connect wallet"}</button>}
      </div>
      <form onSubmit={lookup}>
        <input type="text" spellCheck={false} autoComplete="off" placeholder="Public wallet address (0x…)" aria-label="Public wallet address" aria-invalid={invalid}
          value={input} onChange={e=>{setInput(e.target.value);setInvalid(false);}}/>
        <button type="submit" className="ct-btn"><Icon name="search" size={16}/>Look up</button>
      </form>
    </div>
    {invalid && <p role="alert" className="ct-alert">Enter a valid public wallet address, including 0x and 40 hexadecimal characters.</p>}
    {personal && !wallet && <p className="ct-guide">Viewing all activity. Connect your wallet or look up a public address to see your own records.</p>}
    {data && open===purchaseHash && purchaseHash && requested<0 && <p className="ct-alert">The selected purchase is missing from the latest available records. Check the <ScanLink hash={purchaseHash}>transaction</ScanLink> or refresh after the block is final.</p>}
    <div className="ct-context">
      <h2>{target ? <>{scope==="watch"?"Viewing":"My wallet"} <ScanLink address={target}>{short(target)}</ScanLink></> : "All testnet wallets"}</h2>
      <span role="status" className={"ct-sync"+(outdated?" ct-stale":"")}>
        {data ? <><i/>{outdated?"Last available":"Updated"} {date(data.time)} · Block {data.block.toLocaleString()}</> : "Reading testnet records…"}
      </span>
    </div>
    {outdated && <p role="alert" className="ct-alert">Showing saved history through block {data.block.toLocaleString()}. Newer purchases and payments may be missing. Refresh to check again.</p>}
    {data?.paused && <p role="alert" className="ct-alert">The testnet settlement contract is paused. Approvals and payouts are on hold.</p>}
    <div className="ct-metrics" aria-busy={busy}>
      {stats.map(([label,value,unit,icon])=><div key={label}>
        <span><Icon name={icon} size={17}/>{label}</span>
        <strong>{value??"—"} {unit && <small>{unit}</small>}</strong>
      </div>)}
    </div>

    <div className="ct-history">
      <div className="ct-heading">
        <h2>Purchase history {view && <small>{filtered.length}</small>}</h2>
        <select aria-label="Filter by claim status" value={filter} onChange={e=>{setFilter(e.target.value);setLimit(10);setOpen(null);}}>
          <option value="all">All statuses</option>
          {Object.entries(statuses).map(([key,label])=><option value={key} key={key}>{label}</option>)}
        </select>
      </div>
      {!data ? <p className="ct-empty">Loading receipts and approvals…</p> :
        filtered.length ? <>
          <div className="ct-labels" aria-hidden="true"><span>Purchase</span><span>Premium</span><span>Approvals</span><span>Recovery</span><span>Status</span><span/></div>
          {filtered.slice(0,limit).map(row=><Receipt block={data.block} row={row} key={row.id} onReport={onReport} expanded={open===row.id || open===row.purchase.hash}
            toggle={()=>setOpen(open===row.id || open===row.purchase.hash?null:row.id)}/>)}
          {filtered.length>limit && <button className="ct-link ct-more" onClick={()=>setLimit(n=>n+10)}>Show more purchases</button>}
        </> : <div className="ct-empty">
          {view.entries.length ? <><p>No receipts match this status.</p><button className="ct-link" onClick={()=>setFilter("all")}>Clear filter</button></> :
            <><p>{outdated?"No matching receipts in the saved history.":"No protected purchases found for this wallet."}</p>
              <button className="ct-link" onClick={onBuy}>Explore Buy Protected →</button></>}
        </div>}
    </div>
    <div className="ct-foot">
      <p><b>Testnet only.</b> Two monitors must approve each payment. A receipt alone does not guarantee a payout. Mock tokens have no cash value. Reports go to SafeFi privately. This tracker shows on-chain activity only.</p>
      <p>Open a purchase to view its transaction, coverage ID and approval history.</p>
      <p>Updates every 30 seconds while this page is visible. The current contract blocks the buyer and recipient wallets from approving their own claims. <ScanLink address={pilot.purchaseCoverageRegistry}>Purchase registry</ScanLink> <ScanLink address={pilot.usdtClaimSettlement}>Current settlement</ScanLink> <ScanLink address={pilot.legacySettlement}>Original settlement</ScanLink></p>
    </div>
  </section>;
}
