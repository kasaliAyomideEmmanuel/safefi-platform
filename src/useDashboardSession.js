import { useEffect, useRef, useState } from "react";
import { hexlify, toUtf8Bytes, verifyMessage } from "ethers";
import { guardian, signInMessage } from "./admin-policy.mjs";
import { same } from "./claim-request.mjs";
import { portalIdentity, portalMessage } from "./portal-policy.mjs";
import { caseAccount, caseMessage } from "./review-centre.mjs";

async function request(body,token) {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),body.uploads||["claimantFile","guardianFile"].includes(body.action)?90000:32000);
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

export function useDashboardSession({wallet,getProvider,ensureNetwork,partner=false,contract="",role=""}) {
  const [session,setSession]=useState(null), [problem,setProblem]=useState(""), [busy,setBusy]=useState(false);
  const active=useRef(null),version=useRef(0);
  const signer=partner||role?wallet:guardian;
  const authorized=role?!!caseAccount(role,wallet):partner?Boolean(wallet):same(wallet,guardian);
  const logout=role?"caseLogout":partner?"portalLogout":"logout";
  const revoke=()=>{
    version.current++;
    const prior=active.current;
    active.current=null;
    if(prior) request({action:logout},prior.token).catch(()=>{});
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
  },[getProvider,partner,wallet,role]);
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
      const project=role?caseAccount(role,wallet):partner?portalIdentity(wallet,contract.trim()):null;
      if(partner && !project) throw Error("Enter the BSC Testnet token contract used in your application.");
      const provider=getProvider();
      if(!provider) throw Error("Open SafeFi in the MetaMask browser or install the browser extension.");
      await ensureNetwork(provider);
      async function check() {
        const accounts=await provider.request({method:"eth_accounts"});
        const chain=await provider.request({method:"eth_chainId"});
        if(!current() || Number(chain)!==97 || !same(accounts?.[0],signer)) throw Error("Select the same signing account on BSC Testnet.");
      }
      await check();
      const {nonce,issued}=await request(role?{action:"caseChallenge",...project}:partner?{action:"portalChallenge",...project}:{action:"challenge"});
      if(!/^[0-9a-f]{64}$/.test(nonce) || !Number.isSafeInteger(issued)) throw Error("Invalid sign-in challenge.");
      const message=role?caseMessage(location.origin,project,nonce,issued):partner?portalMessage(location.origin,project,nonce,issued):signInMessage(location.origin,guardian,nonce,issued);
      await check();
      const signature=await provider.request({method:"personal_sign",params:[hexlify(toUtf8Bytes(message)),signer]});
      await check();
      if(!same(verifyMessage(message,signature),signer)) throw Error("The signature did not match the connected wallet.");
      const result=await request({action:role?"caseLogin":partner?"portalLogin":"login",...project,nonce,issued,signature});
      if(!current()) {request({action:logout},result.token).catch(()=>{});return;}
      result.project=project;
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
  return {session,authorized,api,lock,signIn,busy,problem};
}
