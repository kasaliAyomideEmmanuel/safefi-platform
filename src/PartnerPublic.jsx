import { useEffect, useRef, useState } from "react";
import { hexlify, isAddress, toUtf8Bytes, verifyMessage } from "ethers";
import { pilot } from "./claim-index.mjs";
import { same } from "./claim-request.mjs";
import { application, badgePath, canIssue, partnerFields, partnerId, partnerMessage, partnerRef, policyText, policyVersion, ratings } from "./partner-policy.mjs";
import { checkPilot, directory, partnerService, readRoute } from "./partner-route.mjs";
import "./Partners.css";
import { embedStatus } from "./embed-policy.mjs";

const groups=[["name","symbol","token","website","email","entity"],["control","treasury","liquidity","audit","permissions","plan"]];
const names=["Project","Disclosures","Review & sign"];
const tips={token:"0x… token contract on BSC Testnet",website:"https://project.example",email:"team@project.example",
  entity:"Registered name or unincorporated team",control:"Who controls the project and how do they make decisions?",
  treasury:"Custody, signers and spending rules",liquidity:"Pools, depth and evidence of locks or gaps",
  audit:"Audit links, unresolved issues or no audit to date",permissions:"Mint, freeze, upgrade and administrator powers",
  plan:"How will your product integrate the protected purchase router?"};
const label=k=>k==="token"?"Token contract":partnerFields[k][0];
export const scan="https://testnet.bscscan.com/address/";
export const when=t=>new Date(t).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
export const short=s=>s.slice(0,8)+"…"+s.slice(-6);

export function PartnerForm({wallet,connect,connecting,getProvider,ensureNetwork}) {
  const [step,setStep]=useState(0),[form,setForm]=useState({}),[consent,setConsent]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[result,setResult]=useState(null);
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  const move=n=>{setStep(n);setError("");window.scrollTo({top:0,behavior:"instant"});};
  const prepare=()=>application({...form,wallet,token:form.token.trim(),chain:97,accepted:consent,policy:policyVersion,issued:Math.floor(Date.now()/1000)},Math.floor(Date.now()/1000));
  async function next(e){
    e.preventDefault();
    if(busy)return;
    setError("");
    if(step===0 && !isAddress(form.token?.trim()))return setError("Enter a valid BSC Testnet contract address.");
    if(step<2)return move(step+1);
    setBusy(true);
    try{
      const data=prepare(), provider=getProvider();
      if(!provider) throw Error("Open SafeFi in MetaMask to sign.");
      await ensureNetwork(provider);
      const confirm=async()=>{
        const accounts=await provider.request({method:"eth_accounts"});
        if(!alive.current || !same(accounts?.[0],wallet) || Number(await provider.request({method:"eth_chainId"}))!==97)
          throw Error("Wallet or chain changed. Review the application again.");
      };
      await confirm();
      const message=partnerMessage(data,location.origin);
      const signature=await provider.request({method:"personal_sign",params:[hexlify(toUtf8Bytes(message)),wallet]});
      await confirm();
      if(!same(verifyMessage(message,signature),wallet)) throw Error("Wallet verification failed.");
      const res=await fetch(partnerService,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({application:data,signature}),signal:AbortSignal.timeout(25000)});
      if(res.status===429) throw Error("Please wait a minute before retrying.");
      const reply=await res.json();
      if(!res.ok)throw Error(reply.error||"Submission failed.");
      if(reply.reference!==partnerRef(partnerId(data)) || !Number.isFinite(Date.parse(reply.received)) || typeof reply.duplicate!=="boolean")throw Error("The application could not be confirmed.");
      setResult({...reply,token:data.token});setForm({});setConsent(false);
    }catch(e){setError(e.code===4001?"Signature cancelled. No application was sent.":e instanceof TypeError || e instanceof SyntaxError || e.name==="TimeoutError"?"Unable to confirm receipt. Retry with the same wallet and contract.":e.message);}
    finally{setBusy(false);}
  }
  if(result) return <section className="sf-review pm pm-form ad-panel">
    <div className="ad-kicker">Partner onboarding · BSC Testnet</div><h1>{result.duplicate?"Application already on file":"Application received"}</h1>
    <code>{result.reference}</code><p>Received {when(result.received)}. Keep this reference for follow-up. {result.duplicate?"The original application was preserved.":""}</p>
    <p>The guardian will review your information. Submission does not activate a route or issue a badge.</p>
    <a href={"#partner/dashboard/"+result.token}>Track this application →</a>
    <button onClick={()=>{setResult(null);move(0);}}>Start another application</button>
  </section>;
  return <section className="sf-review pm pm-form">
    <div className="ad-kicker">Partner onboarding · BSC Testnet</div><h1>Apply to SafeFi</h1>
    <p>Apply for a testnet partner listing. Only the purchase router is in scope. Leave out personal IDs, secrets and private links.</p>
    <ol className="pm-steps">{names.map((name,i)=><li key={name} aria-current={i===step?"step":undefined}>{i+1}. {name}</li>)}</ol>
    <form className="ad-panel" onSubmit={next}>
      {step<2?<div className={"pm-fields "+(step?"pm-single":"")}>{groups[step].map(k=><label key={k}>{label(k)}
        {step?<textarea required minLength={8} maxLength={partnerFields[k][2]} rows={2} placeholder={tips[k]} value={form[k]||""} onChange={e=>setForm({...form,[k]:e.target.value})}/>:
        <input required minLength={partnerFields[k]?.[1]||42} maxLength={partnerFields[k]?.[2]||42} type={k==="email"?"email":k==="website"?"url":"text"} placeholder={tips[k]} value={form[k]||""} onChange={e=>setForm({...form,[k]:e.target.value})}/>}
      </label>)}</div>:<>
        <h2>Check your application</h2>
        <dl className="pm-data">{groups.flat().map(k=><div key={k}><dt>{label(k)}</dt><dd>{form[k]}</dd></div>)}</dl>
        <label className="pm-check"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)} disabled={busy}/>{policyText}</label>
        <p>{wallet?"Signing as "+short(wallet)+". Signing costs no gas.":"Connect a testnet wallet to sign this application."}</p>
      </>}
      {error && <div className="ad-error" role="alert">{error}</div>}
      <div className="ad-row pm-buttons">
        {step>0 && <button type="button" disabled={busy} onClick={()=>move(step-1)}>Back</button>}
        {step===2 && !wallet?<button type="button" className="ad-primary" disabled={connecting} onClick={connect}>Connect wallet</button>:
        <button type="submit" disabled={busy||(step===2&&!consent)} className="ad-primary">{step<2?"Continue →":busy?"Checking application…":"Sign and submit application"}</button>}
      </div>
    </form>
  </section>;
}

export function Risk({value}){
  return value?<span className={"pm-risk pm-"+value}>{value} · {ratings[value]}</span>:<span className="ad-badge">Unrated</span>;
}
function useRegister(token){
  const [model,set]=useState({}),[rev,change]=useState(0);
  useEffect(()=>{
    let alive=true,serial=0;
    async function load(){
      const k=++serial;
      try{
        const result=await directory(token);
        const route=result&&token?await readRoute(token).catch(()=>null):null;
        const available=route&&canIssue(result)&&route.enabled&&!route.paused&&
          (await embedStatus({type:"protection",token:result.token},async()=>result)).dex;
        if(alive && serial===k)set({result,route,available,token,at:Date.now()});
      }catch{if(alive && serial===k)set({error:true,token});}
    }
    set({});load();
    const timer=setInterval(load,30000);
    window.addEventListener("focus",load);
    return ()=>{alive=false;clearInterval(timer);window.removeEventListener("focus",load);};
  },[token,rev]);
  return {...(model.token===token?model:{}),refresh:()=>change(x=>x+1)};
}
export function PartnerDirectory({token,overview=false}){
  const {error,result,route,available,refresh,at}=useRegister(token);
  const [query,setQuery]=useState(""),[copied,setCopied]=useState(false);
  const q=query.trim().toLowerCase();
  const rows=Array.isArray(result)?result.filter(r=>[r.name,r.token,r.symbol].some(v=>v.toLowerCase().includes(q))):[];
  const link=token && location.origin+"/"+badgePath(token);
  return <section className="sf-review pm pm-directory ad-panel">
    <div className="ad-row"><div><div className="ad-kicker">BSC Testnet · Partner register</div>
      <h2>{token?"Verify partner status":overview?"Partner tokens":"Check a partner badge"}</h2></div>
      <div className="ad-inline">{token && <a href="#verify">All partners</a>}<button onClick={refresh}>Refresh</button></div>
    </div>
    {error?<div className="ad-error" role="alert">The register is unavailable. No badge can be confirmed right now.</div>:
    result===undefined?<p role="status">Checking partner records…</p>:
    token?result===null?<p>No public verification record for this BSC Testnet address. Treat the badge as unverified.</p>:
    <>
      <div className="ad-row"><h2>{result.name} · {result.symbol}</h2><Risk value={result.rating}/></div>
      <p><b>{canIssue(result)?"Partner verified":result.status==="suspended"?"Verification suspended":"Verification restricted"}</b> · Last reviewed {when(result.verified)}</p>
      <dl className="pm-data">
        <div><dt>Contract on BSC Testnet</dt><dd><a href={scan+result.token} target="_blank" rel="noreferrer">{result.token} ↗</a></dd></div>
        <div><dt>Website</dt><dd>{result.website}</dd></div>
        <div><dt>Integration route</dt><dd><a href={scan+pilot.protectedPurchaseRouter} target="_blank" rel="noreferrer">Protected purchase router ↗</a> · {!route?"Status unavailable":!route.configured?"Not configured":!route.enabled?"Disabled":route.paused?"Paused":"Enabled at block "+route.block}</dd></div>
        <div><dt>New testnet purchases</dt><dd>{!canIssue(result)?"Blocked on SafeFi":!route?"Unverified":!route.enabled||route.paused?"Unavailable":available?<a href={"#buy/"+result.token+"/10"}>Buy with SafeFi Protection →</a>:"Checkout not ready"}</dd></div>
      </dl>
      <p>Only a successful routed test purchase can produce a receipt. Ordinary transfers and trades are outside this pilot. Earlier receipts remain reviewable. No safety, insurance or payout guarantee.</p>
      <small>Register checked {when(at)}</small>
      <button onClick={async()=>{try{await navigator.clipboard.writeText(link);setCopied(true);}catch{setCopied(false);}}}>{copied?"Link copied":"Copy verification link"}</button>
      <a href={"#developers/embeds/"+result.token}>Get live badge &amp; widget code →</a>
      {canIssue(result)&&<details><summary>Use an image-only badge</summary>
        <p>Use this link and image together. Visitors can check the current status on SafeFi.</p>
        <img width="262" height="64" alt="SafeFi testnet partner status" src={partnerService+"?format=badge&token="+result.token}/>
        <code>{'<a href="'+link+'"><img alt="Check SafeFi testnet partner status" src="'+location.origin+partnerService+'?format=badge&amp;token='+result.token+'"></a>'}</code>
      </details>}
    </>:<>
      <p>{result.filter(canIssue).length} verified · {result.filter(p=>p.rating==="yellow").length} restricted · {result.filter(p=>p.status==="suspended").length} suspended</p>
      {!overview && <input type="search" aria-label="Find a partner" placeholder="Search project, symbol or contract address" value={query} onChange={e=>setQuery(e.target.value)}/>}
      {!rows.length && <p>{result.length?"No matching public partner record.":"No public listings yet. Approval requires a separate project review."}</p>}
      <div className="pm-list">{rows.map(p=><a className="pm-public" key={p.token} href={badgePath(p.token)}><b>{p.name} · {p.symbol}</b><Risk value={p.rating}/><code>{short(p.token)}</code><span>Verify status →</span></a>)}</div>
      <small>A partner badge records SafeFi’s review. Check the contract and route before relying on a badge.</small>
      {!overview&&<a href="#developers/embeds">Embed SafeFi on your site →</a>}
    </>}
    {!token&&<div className="ad-row"><a href="#partner">Apply for partner onboarding →</a><a href="#partner/dashboard">Partner dashboard →</a></div>}
  </section>;
}

export function usePartnerGate(){
  const [message,set]=useState("Checking partner status…"),[revision,retry]=useState(0);
  useEffect(()=>{
    let alive=true,n=0;
    async function load(){const k=++n;const reason=await checkPilot();if(alive&&k===n)set(reason);}
    load();const timer=setInterval(load,30000);window.addEventListener("focus",load);
    return ()=>{alive=false;clearInterval(timer);window.removeEventListener("focus",load);};
  },[revision]);
  return [message,()=>retry(n=>n+1)];
}
