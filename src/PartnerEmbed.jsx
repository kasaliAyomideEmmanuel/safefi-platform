import { useEffect, useState, useRef } from "react";
import { formatUnits, isHexString } from "ethers";
import { contracts } from "./safefi-pilot.mjs";
import { embedCode,embeds,embedStatus,frameConfig,purchaseLink,receiptMatches,site,tokenAddress } from "./embed-policy.mjs";
import "./PartnerEmbed.css";
import { useReceiptRefresh } from "./useReceiptRefresh.js";

const amount=(n,d=6)=>formatUnits(n,d).replace(/\.0$/,"");
const short=token=>token.slice(0,8)+"…"+token.slice(-6);
const resultNames={open:"Window open",pending:"Awaiting approval",expired:"Window closed",paid:"Paid in TestUSDT"};
const external={target:"_blank",rel:"noopener noreferrer"};

function Mark(){
  return <span className="se-brand"><svg aria-hidden="true" viewBox="0 0 32 36" fill="none" stroke="currentColor" strokeLinejoin="round" strokeWidth="2.3">
    <path d="M16 2 29 8v10q0 8-13 16Q3 26 3 18V8Z"/><path d="M16 8v18M8 15h16" strokeWidth="3.2"/>
  </svg><strong>Safe<span>Fi</span></strong></span>;
}
function Identity({state,token}){
  return <div className="se-id">
    <div className="se-line"><Mark/><span className="se-pill" data-tone={state.tone} role="status">{state.label}</span></div>
    <div className="se-line se-sub"><span>{state.symbol||"BSC Testnet"}</span><code title={token}>{short(token)}</code></div>
    <div className="se-line se-foot"><span title={state.domain}>{state.domain?"BSC Testnet · "+state.domain:"Partner register"}</span><b>Check record ↗</b></div>
  </div>;
}
function CheckReceipt({token}){
  const [key,setKey]=useState(""),[state,set]=useState({});
  useReceiptRefresh(state.receipt,set);
  const active=useRef();
  useEffect(()=>()=>active.current?.abort(),[]);
  async function check(e){
    e.preventDefault();
    const id=key.trim();
    if(!isHexString(id,32))return set({error:"Enter 0x followed by 64 hexadecimal characters."});
    const control=new AbortController();
    active.current=control;
    set({busy:true});
    const timer=setTimeout(()=>control.abort(),26000);
    try{
      const res=await fetch("/.netlify/functions/coverage?lookup="+id,{credentials:"omit",cache:"no-store",signal:control.signal});
      if(active.current!==control)return;
      if(res.status===404)return set({error:"No finalized receipt found. Check the ID or try again later."});
      if(!res.ok)throw Error();
      const r=await res.json();
      if(active.current!==control)return;
      if(!receiptMatches(r,token,id))return set({error:"This receipt could not be matched to this token on BSC Testnet."});
      set({receipt:r});
    }catch{if(active.current===control)set({error:"Unable to confirm the receipt. Please retry."});}
    finally{clearTimeout(timer);}
  }
  return <form className="se-panel" onSubmit={check}>
    <label>Coverage ID or purchase hash<input placeholder="0x…" autoComplete="off" spellCheck={false} value={key} onChange={e=>{
      active.current?.abort();active.current=null;setKey(e.target.value);set({});
    }}/></label>
    <button className="se-go" disabled={state.busy}>{state.busy?"Checking…":"Check receipt"}</button>
    {state.error?<p role="alert">{state.error}</p>:state.receipt?
      <a className="se-done" {...external} href={site+"/#developers/verify/"+state.receipt.coverageId}>{state.stale?"Rechecking receipt…":"Receipt matched · "+resultNames[state.receipt.status]} ↗</a>:
      <p>Use a public ID for this token. No wallet required.</p>}
  </form>;
}
function Purchase({token,state}){
  const [input,setInput]=useState("10");
  const {quote,url,error}=purchaseLink(token,input,state);
  return <div className="se-panel">
    <label>Purchase amount <span>TestUSDC</span>
      <input value={input} inputMode="decimal" maxLength={16} autoComplete="off" onChange={e=>setInput(e.target.value)}/>
    </label>
    {error?<p role="alert">{error}</p>:quote&&<div className="se-details" aria-live="polite">
      <div className="se-line"><span>Premium · 0.10%</span><strong>{amount(quote.premium)} TestUSDC</strong></div>
      <div className="se-line"><span>Est. {state.symbol||"mock tokens"}</span><strong>{amount(quote.expected,state.decimals)}</strong></div>
    </div>}
    {url?<a className="se-go" {...external} href={url}>Buy with SafeFi Protection ↗</a>:<button className="se-go" disabled>Review amount</button>}
  </div>;
}

const loading={label:"Checking…",reason:"Checking the public register…"};
function LiveEmbed({config}){
  const {token,type,theme}=config;
  const [state,set]=useState(loading),[revision,refresh]=useState(0),[verify,toggle]=useState(false);
  useEffect(()=>{
    let active=true,seq=0,expiry;
    async function check(){
      const k=++seq;
      clearTimeout(expiry);
      // Never leave a previously eligible route on screen during a failed refresh.
      expiry=setTimeout(()=>{if(active&&k===seq)set(loading);},12000);
      try{
        const next=await embedStatus(config);
        if(active&&k===seq)set(next);
      }catch{
        if(active&&k===seq)set({label:"Unavailable",reason:"Partner status could not be checked. Please retry."});
      }finally{if(k===seq)clearTimeout(expiry);}
    }
    const visible=()=>{if(!document.hidden){set(loading);check();}};
    const restore=e=>{if(e.persisted)visible();};
    check();
    const timer=setInterval(()=>{if(!document.hidden)check();},30000);
    document.addEventListener("visibilitychange",visible);
    window.addEventListener("pageshow",restore);
    return ()=>{active=false;clearInterval(timer);clearTimeout(expiry);document.removeEventListener("visibilitychange",visible);window.removeEventListener("pageshow",restore);};
  },[config,revision]);
  const identity=<a className="se-check" {...external} href={site+"/#verify/"+token}><Identity state={state} token={token}/></a>;
  return <main className={"se-frame se-"+type} data-theme={theme}>
    {identity}
    {type==="protection"&&<>
      <div className="se-tabs">
        <button aria-pressed={!verify} onClick={()=>toggle(false)}>Protection</button>
        <button aria-pressed={verify} onClick={()=>toggle(true)}>Verify receipt</button>
      </div>
      {verify?<CheckReceipt token={token}/>:state.reason?
        <div className="se-panel se-message"><strong>{state.label}</strong><p>{state.reason}</p>
          <button type="button" disabled={state===loading} onClick={()=>{set(loading);refresh(n=>n+1);}}>Refresh status</button></div>:
        <Purchase token={token} state={state}/>}
      <p className="se-notice">Mock assets only. No insurance or guaranteed payout. Wallet actions open on safefi.net.</p>
    </>}
  </main>;
}
export function PartnerEmbed(){
  const config=frameConfig(location.pathname,location.search);
  return config?<LiveEmbed config={config}/>:<p role="alert">Invalid SafeFi embed. Check the token and installation code.</p>;
}

export function EmbedBuilder({initial,Code}){
  const [address,change]=useState(initial??contracts.partner);
  const [type,select]=useState("protection"),[theme,paint]=useState("dark");
  const token=tokenAddress(address.trim()),code=embedCode(type,token,theme);
  return <>
    <header className="dc-heading"><h2>Badges &amp; protection widget</h2>
      <p>Display a live SafeFi review or let visitors preview a test purchase and check a receipt on your website.</p></header>
    <p>Approved project? <a href="#partner/dashboard">Set up your token</a> or <a href="#developers/testnet">read the activation guide</a>.</p>
    <section className="se-builder">
      <div className="dc-row"><label htmlFor="se-address">BSC Testnet token contract</label><button className="dc-copy" onClick={()=>change(contracts.partner)}>Use mock token</button></div>
      <input id="se-address" value={address} spellCheck={false} placeholder="0x…" onChange={e=>change(e.target.value)} autoComplete="off"/>
      <div className="dc-row">
        <div className="se-options" role="group" aria-label="Embed type">{Object.entries(embeds).map(([k,v])=>
          <button key={k} aria-pressed={type===k} onClick={()=>select(k)}>{v.label}</button>)}</div>
        <div className="se-options" role="group" aria-label="Appearance">{["dark","light"].map(t=>
          <button key={t} aria-pressed={theme===t} onClick={()=>paint(t)}>{t==="dark"?"Dark":"Light"}</button>)}</div>
      </div>
      {code?<><div className="se-preview" data-theme={theme}>
        <iframe key={code.path} title={code.title} src={code.path} sandbox={code.sandbox} width={code.width} height={code.height} referrerPolicy="no-referrer"/>
      </div>
      <small>{token===contracts.partner?"SafeFi mock pilot · Replace this address with your approved testnet token.":"Live public record · Unlisted tokens cannot display a verified badge."} <a href={"#verify/"+token}>Check this address ↗</a></small></>:
      <p className="dc-note" role="alert">Enter a valid, nonzero BSC Testnet token address to generate the code.</p>}
    </section>
    {code&&<Code title="Copy into your website’s HTML">{code.html}</Code>}
    <details><summary>Installation and badge meanings</summary>
      <p>Paste the snippet in an HTML block. Allow frames from https://safefi.net and give it at least 280 px of space. No API key or wallet script is required. Click the badge to compare the full contract and official website on SafeFi.</p>
      <p>Green means verified. Blue means enhanced monitoring. Yellow means restricted. Red means suspended. Labels come from SafeFi’s public register and refresh every 30 seconds while visible. A badge is a review of a token, never a promise of protection.</p>
      <p>Approved projects can use their own testnet tokens after setup. SafeFi checks the route again before approval or purchase. Restricted projects can still check previous receipts.</p>
      <a href="#partner">Apply for a review →</a> or <a href="#partner/dashboard">set up your approved token →</a>
    </details>
  </>;
}
