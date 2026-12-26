import { useEffect, useState } from "react";

const validStop=/^#stop-claim-email\/(0x[a-f0-9]{64})\/([a-f0-9]{48})$/;
export function StopClaimEmail({link}){
  const [state,set]=useState("");
  const match=validStop.exec(link);
  async function stop(){
    if(!match||state==="busy")return;
    set("busy");
    try{
      const r=await fetch("/.netlify/functions/claim-admin",{method:"POST",cache:"no-store",credentials:"omit",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"emailStopLink",coverageId:match[1],stop:match[2]})});
      if(!r.ok||!(await r.json()).stopped)throw Error();
      window.history.replaceState(null,"","#stop-claim-email");
      set("done");
    }catch{set("error");}
  }
  return <section className="sf-review rc"><article className="ad-panel rc-gate">
    <div className="ad-kicker">SafeFi · BSC Testnet</div><h1>Claim emails</h1>
    {state==="done"?<p role="status">This subscription is inactive. Your claim is unchanged.</p>:!match?
      <p>Open the complete link in the email or manage your settings in My claim updates.</p>:<>
      <p>Stop emails for claim SF97-{match[1].slice(2,18).toUpperCase()}? This will leave your claim and other alerts unchanged.</p>
      <button disabled={state==="busy"} onClick={stop}>{state==="busy"?"Stopping…":"Stop emails for this claim"}</button>
      {state==="error"&&<p role="alert">Could not confirm that emails stopped. Try again.</p>}</>}
    <a href="#claims/inbox">My claim updates →</a>
  </article></section>;
}

export function ClaimEmail({api,coverageId,paid}){
  const [settings,set]=useState(null),[busy,wait]=useState(false),[error,fail]=useState(""),[message,info]=useState("");
  const [email,address]=useState(""),[code,enter]=useState(""),[consent,allow]=useState(false);
  const [open,expand]=useState(false);
  async function request(action,fields={}){
    if(busy)return;
    wait(true);fail("");info("");
    try{
      const result=await api({action,coverageId,...fields});
      set(result);enter("");
      if(action==="emailStart")info("Check your inbox for a six-digit code from founder@safefi.net. It expires in 10 minutes.");
      if(action==="emailVerify")info(paid?"Payment receipt queued.":"Verified. Your current status will arrive first.");
      if(action==="emailOff")info("Email alerts are off for this claim.");
      if(result.state!=="pending"){address("");allow(false);}
    }catch(e){fail(e.message);}
    finally{wait(false);}
  }
  useEffect(()=>{if(open)request("emailStatus");},[open,paid]);
  const pending=settings?.state==="pending",on=settings?.state==="on",done=settings?.state==="done";
  return <section className="rc-email">
    <button type="button" className="rc-email-head" aria-expanded={open} onClick={()=>expand(!open)} disabled={busy}>
      <span>{paid?"Email payment receipt":"Email updates"}{on?" · On":done?" · Sent":""}</span>
      <span aria-hidden="true">{open?"−":"+"}</span></button>
    {open&&<div className="rc-email-body">
      {busy&&!settings&&<small>Checking your settings…</small>}
      {done?<p>The email provider accepted the final update. SafeFi removed the address from this claim.</p>:<>
      {settings&&!settings.configured&&<p>Email delivery is currently unavailable. You can still follow your claim here.</p>}
      {on&&<><p>Verified for {settings.mask}. {paid?"Your final receipt is queued.":"You’ll get the current status, review changes and confirmed payout."}</p>
        {settings.delayed&&<small>Delivery is delayed. SafeFi will retry automatically.</small>}
        {settings.sent&&<small>Last accepted by the email provider · {new Date(settings.sent*1000).toLocaleString()}</small>}
        <button disabled={busy} onClick={()=>request("emailOff")}>Turn off emails</button></>}
      {settings?.configured&&!on&&<form onSubmit={e=>{e.preventDefault();if(!busy)request(pending?"emailVerify":"emailStart",pending?{email,code}:{email,consent});}}>
        <p>{paid?"Request one copy of this confirmed testnet payout.":"Receive the current status, review changes and a final alert when paid or expired. Checks run every two minutes."}</p>
        <label>Email address<input type="email" autoComplete="email" required value={email} disabled={busy} maxLength={254}
          placeholder="you@example.com" onChange={e=>address(e.target.value)}/></label>
        {pending?<><label>Six-digit email code<input type="text" inputMode="numeric" autoComplete="one-time-code" value={code} disabled={busy} pattern="[0-9]{6}" maxLength={6} required onChange={e=>enter(e.target.value)}/></label>
          <small>Enter the same address you used to request the code. If it expired, cancel and request a new one.</small></>:
          <label className="rc-choice"><input type="checkbox" checked={consent} required onChange={e=>allow(e.target.checked)} disabled={busy}/>
            <span>I agree to SafeFi storing my verified address and using Zoho to email me about this claim only.</span></label>}
        <small>Emails include the reference, status and any confirmed payout amount and transaction link. Your notes and evidence stay private. You can stop emails here or in any update.</small>
        <div className="ad-inline">
          <button className="ad-primary" disabled={busy||(pending?code.length!==6:!consent)}>{busy?"Please wait…":pending?paid?"Verify and email receipt":"Verify and enable alerts":"Send verification code"}</button>
          {pending&&<button type="button" disabled={busy} onClick={()=>request("emailOff")}>Cancel verification</button>}
        </div>
      </form>}
      </>}
      {message&&<p role="status" className="rc-message">{message}</p>}
      {error&&<p role="alert" className="ad-error">{error}</p>}
      {(error||on)&&<button disabled={busy} onClick={()=>request("emailStatus")}>Refresh email settings</button>}
    </div>}
  </section>;
}
