import { getAddress, isAddress, isHexString, verifyMessage } from "ethers";
import { logEndpoint, rpcClient } from "./claim-index.mjs";
import { application, assertPartner as check, checkedText, factors, findings, partnerId, partnerRef,
  partnerMessage, PartnerError, riskOf, ratings, canIssue } from "./partner-policy.mjs";

const headers={"Cache-Control":"private, no-store","Netlify-CDN-Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const json=(body,status=200)=>Response.json(body,{status,headers});
const keyFor=token=>"token-"+token.toLowerCase();
const load=(store,key)=>store.get(key,{type:"json"});
const stamp=now=>new Date(now*1000).toISOString();
const conflict="This project changed. Refresh and check the latest decision.";
const validId=k=>typeof k==="string" && /^[0-9a-f]{64}$/.test(k);
const readToken=async token=>{
  const rpc=rpcClient(logEndpoint);
  check(Number(await rpc("eth_chainId"))===97,"Network unavailable.",503);
  return (await rpc("eth_getCode",[token,"finalized"])).length>2;
};
function verified(data,origin,signature) {
  let signer;
  try {if(isHexString(signature,65)) signer=verifyMessage(partnerMessage(data,origin),signature);} catch { /* reject */ }
  check(signer===data.wallet,"The application signature does not match the wallet.",403);
}
async function submission(request,env){
  check(request.headers.get("origin")===env.origin && /^application\/json(?:;|$)/i.test(request.headers.get("content-type")||""),"Use the SafeFi application page.",403);
  check(Number(request.headers.get("content-length"))<=18000,"Request too large.",413);
  const raw=await request.text();
  check(Buffer.byteLength(raw)<=18000,"Request too large.",413);
  let payload;
  try{payload=JSON.parse(raw);}catch{throw new PartnerError("Invalid request.");}
  const data=application(payload?.application,env.now);
  verified(data,env.origin,payload.signature);
  const key=partnerId(data), reference=partnerRef(key);
  const file={data,reference,signature:payload.signature,origin:env.origin,received:stamp(env.now)};
  const result=await env.applications.setJSON(key,file,{onlyIfNew:true});
  if(result.modified) return json({reference,received:file.received,duplicate:false},201);
  const prior=await load(env.applications,key);
  check(prior?.reference===reference,"Cannot verify the saved application. Please retry.",503);
  return json({reference,received:prior.received,duplicate:true});
}

// Each contract has one versioned review document. This serializes competing
// applications without giving the first wallet exclusive rights to a token.
async function readApplication(env,key,full=false) {
  check(validId(key),"Invalid application.");
  const file=await load(env.applications,key);
  check(file,"Application not found.",404);
  const data=application(file.data,Math.floor(Date.parse(file.received)/1000));
  check(partnerId(data)===key,"Unable to verify the application.",503);
  verified(data,file.origin,file.signature);
  const stored=await env.partners.getWithMetadata(keyFor(data.token),{type:"json"});
  check(!stored || stored.etag,"Unable to verify the review version.",503);
  const history=stored?.data.history||[], mine=history.filter(e=>e.key===key),last=mine.at(-1);
  const summary={key,reference:partnerRef(key),received:file.received,name:data.name,symbol:data.symbol,token:data.token,
    status:last?.status||"submitted",rating:last?.rating||null,revision:history.length,updated:last?.at||file.received};
  return full?{summary,data,history:mine,stored}:summary;
}

const actions={
  submitted:["start","reject"],review:["assess","approve","reject"],rejected:["reopen"],
  approved:["reassess","suspend"],suspended:["restore","suspendNote"]
};
export const publicEntry=(data,event)=>({
  name:data.name,symbol:data.symbol,token:data.token,website:data.website,chain:97,
  rating:event.rating,status:event.status,verified:event.at
});
async function decide(env,body,item){
  const {stored,summary,data}=item, {key,decision}=body;
  const doc=stored?.data||{history:[],owner:null,listing:null};
  check(body.revision===summary.revision,conflict,409);
  check(actions[summary.status].includes(decision),"This action is not available for the current status.",409);
  const reason=checkedText(body.reason,"Private reason",8,600);
  const prior=item.history.at(-1);
  let status=summary.status, rating=summary.rating,checks=prior?.checks||null,evidence=prior?.evidence||null;
  const publish=["approve","reassess","restore"].includes(decision);
  if(["approve","reject","restore","suspend","reassess"].includes(decision))
    check(body.confirm===true,"Confirm the decision first.");
  if(decision==="start" || decision==="reopen") status="review";
  if(decision==="reject") status="rejected";
  if(publish || decision==="assess") {
    checks={};
    for(const k of Object.keys(factors)) {
      const value=body.checks?.[k];
      check(typeof value==="string" && Object.hasOwn(findings,value),"Complete each risk factor.");
      checks[k]=value;
    }
    rating=riskOf(checks);
    evidence=checkedText(body.evidence,"Evidence and sources",8,600);
  }
  if(publish){
    check(data.wallet.toLowerCase()!==env.admin.toLowerCase(),"A guardian cannot approve their own application.",403);
    check(!doc.owner || doc.owner===key,"A different application already holds this contract listing.",409);
    check(body.identity===true,"Verify the project identity and authority independently.");
    check(rating!=="red" && !Object.values(checks).includes("unknown"),"Resolve critical findings or missing evidence first. Suspend an approved project for critical risk.",409);
    check(await (env.checkCode||readToken)(data.token),"No deployed contract was found on BSC Testnet.",409);
    status="approved";
  }
  if(decision==="suspend"){
    status="suspended";rating="red";
    evidence=checkedText(body.evidence,"Suspension evidence",8,600);
  }
  const guidance=body.guidance==null || body.guidance==="" ? "" : checkedText(body.guidance,"Applicant instructions",8,480);
  const event={key,decision,from:summary.status,status,rating,checks,evidence,reason,guidance,identity:publish,
    actor:env.admin,at:stamp(env.now)};
  const next={...doc,history:[...doc.history,event]};
  if(publish || decision==="suspend"){
    next.owner=key;
    next.listing=publicEntry(data,event);
  }
  const write=await env.partners.setJSON(keyFor(data.token),next,stored?{onlyIfMatch:stored.etag}:{onlyIfNew:true});
  check(write.modified,conflict,409);
  return json({summary:{...summary,status,rating,updated:event.at,revision:next.history.length},data,history:[...item.history,event]});
}

function safeError(error) {
  return error instanceof PartnerError ? json({error:error.message},error.status) :
    json({error:"Partner records are unavailable. Refresh to check the latest saved status."},503);
}
export async function partnerAdmin(body,env){
  try {
    if(body.action==="partnerQueue"){
      const keys=(await env.applications.list()).blobs.map(b=>b.key).filter(validId).sort();
      const offset=body.offset??0;
      check(Number.isSafeInteger(offset) && offset>=0 && offset<=keys.length,"Refresh the application queue.");
      const page=keys.slice(offset,offset+36),rows=[];
      for(let i=0;i<page.length;i+=6) rows.push(...await Promise.all(page.slice(i,i+6).map(k=>readApplication(env,k))));
      return json({rows,next:offset+page.length<keys.length?offset+page.length:null});
    }
    const item=await readApplication(env,body.key,true);
    if(body.action==="partnerDetail") return json({summary:item.summary,data:item.data,history:item.history});
    check(body.action==="partnerDecision","Unknown action.");
    return await decide(env,body,item);
  } catch(error) {return safeError(error);}
}

// The applicant can see their own signed disclosures and explicit instructions.
// Internal assessments, evidence, competing applicants and notes stay private.
export async function applicantView(env,identity) {
  try {
    const key=partnerId(identity);
    const {summary,data,history,stored}=await readApplication(env,key,true);
    check(data.wallet===identity.wallet && data.token===identity.token,"Application not found.",404);
    const listed=stored?.data.owner===key ? project(stored.data) : null;
    const timeline=history.filter(e=>e.from!==e.status||e.guidance||["approve","reassess","restore"].includes(e.decision))
      .map(e=>({at:e.at,status:e.status,guidance:e.guidance||"",
        rating:["approve","reassess","restore","suspend"].includes(e.decision)?e.rating:null}));
    let incidents=null;
    if(listed) {
      try {
        // Only return a per-contract count. No claimant details or review states.
        const keys=(await env.reports.list({prefix:"SF97-"})).blobs
          .map(b=>b.key).filter(k=>/^SF97-[0-9A-F]{16}-[0-9a-f]{48}\.json$/.test(k));
        let count=0;
        for(let i=0;i<keys.length;i+=8) {
          const reports=await Promise.all(keys.slice(i,i+8).map(k=>load(env.reports,k)));
          count+=reports.filter(r=>r?.partnerToken?.toLowerCase()===data.token.toLowerCase()).length;
        }
        incidents=count;
      }catch { /* An unavailable incident count is never reported as zero. */ }
    }
    return json({data,reference:summary.reference,received:summary.received,status:summary.status,
      listed,timeline,incidents,asOf:stamp(env.now)});
  } catch(e){return safeError(e);}
}

// Never return an application object, private reason, ID, signer or review history.
function project(record){
  const p=record?.listing;
  if(!p) return null;
  check(["approved","suspended"].includes(p.status) && Object.hasOwn(ratings,p.rating),"Unverified record.",503);
  return publicEntry(p,{...p,at:p.verified});
}
function svgBadge(item) {
  const color={green:"#56e6aa",blue:"#72bcff",yellow:"#ffda66",red:"#ff8b95"}[item.rating];
  const label=canIssue(item)?"Partner verified":item.rating==="red"?"Suspended":"Restricted";
  const address=item.token.slice(0,8)+"…"+item.token.slice(-6);
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="262" height="64" viewBox="0 0 262 64"><rect width="262" height="64" rx="11" fill="#101c2f"/><g font-family="Arial,sans-serif"><text x="14" y="25" font-size="17" font-weight="bold" fill="white">Safe<tspan fill="#41edac">Fi</tspan></text><text x="84" y="25" font-size="15" font-weight="bold" fill="'+color+'">'+label+'</text><text x="14" y="48" font-size="12" fill="#cbd8ee">BSC Testnet · '+address+'</text></g></svg>';
  return new Response(svg,{headers:{...headers,"Content-Type":"image/svg+xml","Content-Security-Policy":"default-src 'none'"}});
}
export async function handlePartners(request,options){
  const response=await processPartners(request,options);
  // Only the public register and badge can be embedded by third-party sites.
  if(request.method==="GET")response.headers.set("Access-Control-Allow-Origin","*");
  return response;
}
async function processPartners(request,options){
  const env={now:Math.floor(Date.now()/1000),...options};
  try {
    if(request.method==="POST") return await submission(request,env);
    check(request.method==="GET","Unsupported method.",405);
    const params=new URL(request.url).searchParams;
    if(params.has("token")){
      const token=params.get("token");
      check(isAddress(token),"Invalid token contract.");
      const entry=project(await load(env.partners,keyFor(getAddress(token))));
      if(params.get("format")==="badge"){
        check(entry,"No published badge.",404);
        return svgBadge(entry);
      }
      return json({entry});
    }
    const keys=(await env.partners.list({prefix:"token-"})).blobs.map(b=>b.key).filter(k=>/^token-0x[a-f0-9]{40}$/.test(k));
    const entries=[];
    for(let i=0;i<keys.length;i+=8){
      const page=await Promise.all(keys.slice(i,i+8).map(k=>load(env.partners,k)));
      entries.push(...page.map(project).filter(Boolean));
    }
    return json({entries:entries.sort((a,b)=>b.verified.localeCompare(a.verified))});
  } catch(error) {return safeError(error);}
}
