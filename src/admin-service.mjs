import { createHash, randomBytes } from "node:crypto";
import { applicantView, partnerAdmin } from "./partner-service.mjs";
import { portalIdentity, portalMessage } from "./portal-policy.mjs";
import { isHexString, verifyMessage } from "ethers";
import { challengeTTL, guardian, moves, recommendation, sessionTTL, signInMessage, statuses } from "./admin-policy.mjs";
import { normalize, reference, same, statement, validateReceipt } from "./claim-request.mjs";

const digest=s=>createHash("sha256").update(s).digest("hex");
const random=()=>randomBytes(32).toString("hex");
const cookieFor=portal=>portal?"__Host-safefi-portal-challenge":"__Host-safefi-challenge";
const headers={"Cache-Control":"private, no-store","Netlify-CDN-Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const reply=(status,payload,extra={})=>Response.json(payload,{status,headers:{...headers,...extra}});
const fail=(status,error)=>reply(status,{error});
const unauthorized=()=>fail(401,"Sign in with the guardian wallet to continue.");
const conflict=()=>fail(409,"This case has changed. Reload the case and check the review history.");
const reportKey=id=>reference(id)+"-"+id.slice(18)+".json";
const validKey=/^SF97-[0-9A-F]{16}-[0-9a-f]{48}\.json$/;
const cookieValue=(cookie,nonce,seconds)=>cookie+"="+nonce+"; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age="+seconds;

async function authenticate(request,body,{origin,admin,sessions,now},project=null) {
  const cookie=cookieFor(project);
  const denied=()=>project?fail(401,"Sign in again with the applicant wallet."):unauthorized();
  if (body.action==="challenge" || body.action==="portalChallenge") {
    const browser=random();
    const nonce=digest(browser+":"+origin+":"+now);
    return reply(200,{nonce,issued:now},{"Set-Cookie":cookieValue(cookie,browser,challengeTTL)});
  }
  const {nonce,issued,signature}=body;
  const browser=request.headers.get("cookie")?.split(/;\s*/).find(s=>s.startsWith(cookie+"="))?.slice(cookie.length+1);
  const match=browser && /^[a-f0-9]{64}$/.test(browser) && nonce===digest(browser+":"+origin+":"+issued);
  if(typeof nonce!=="string" || !/^[a-f0-9]{64}$/.test(nonce) || !match ||
    !Number.isSafeInteger(issued) || issued>now+5 || now>=issued+challengeTTL ||
    !isHexString(signature,65)) return denied();
  const message=project?portalMessage(origin,project,nonce,issued):signInMessage(origin,admin,nonce,issued);
  let signer;
  try { signer=verifyMessage(message,signature); } catch { return denied(); }
  if(!same(signer,project?project.wallet:admin)) return denied();
  // The used nonce is also the session key. Replaying a signed login can
  // never mint a second session, even if two requests arrive together.
  const key=digest(origin+":"+nonce), secret=random(), expires=now+sessionTTL;
  const scope=project?{project}:{admin};
  const result=await sessions.setJSON(key,{origin,...scope,expires,hash:digest(secret)},{onlyIfNew:true});
  if(!result.modified) return denied();
  return reply(200,{token:key+"."+secret,expires},{"Set-Cookie":cookieValue(cookie,"",0)});
}

async function readSession(request,{origin,admin,sessions,now},portal=false) {
  const auth=/^Bearer ([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(request.headers.get("authorization")||"");
  if(!auth) return null;
  const sess=await sessions.get(auth[1],{type:"json"});
  if(!sess || sess.origin!==origin || !(sess.expires>now) || sess.hash!==digest(auth[2])) return null;
  if(portal ? (!sess.project || sess.admin) : (sess.admin!==admin || sess.project)) return null;
  return {key:auth[1],project:sess.project};
}

async function readCase(key,{reports,reviews},full=false) {
  if(!validKey.test(key)) throw Error("Invalid key");
  const [record,stored]=await Promise.all([reports.get(key,{type:"json"}),reviews.getWithMetadata(key,{type:"json"})]);
  if(!record) return null;
  const {report,reference:ref,receivedAt,origin,verifiedRecipient,signature}=record;
  // Recheck the exact signed payload as of receipt, not the current time.
  const received=Math.floor(Date.parse(receivedAt)/1000);
  const checked=normalize(report,received);
  if(!Number.isSafeInteger(received) || reportKey(checked.coverageId)!==key || ref!==reference(checked.coverageId) ||
     !same(checked.recipient,verifiedRecipient) || !same(verifyMessage(statement(checked,origin),signature),verifiedRecipient))
    throw Error("Invalid report");
  const history=stored?.data.history ?? [];
  if(!Array.isArray(history) || (stored && !stored.etag)) throw Error("Invalid history");
  const status=history.at(-1)?.to || "received";
  if(!Object.hasOwn(statuses,status)) throw Error("Invalid state");
  const {recipient,category,loss,purchaseHash,coverageId}=checked;
  const summary={reference:ref,receivedAt,recipient,category,loss,purchaseHash,coverageId,status,revision:history.length};
  return full ? {summary,report:checked,history,etag:stored?.etag} : summary;
}

async function queue(env,body) {
  const {blobs}=await env.reports.list({prefix:"SF97-"});
  const keys=blobs.map(b=>b.key).filter(k=>validKey.test(k)).sort();
  const offset=body.offset??0;
  if(!Number.isSafeInteger(offset) || offset<0 || offset>keys.length) return fail(400,"Refresh the queue.");
  const page=keys.slice(offset,offset+40), rows=[];
  for(let i=0;i<page.length;i+=6) {
    const group=await Promise.all(page.slice(i,i+6).map(key=>readCase(key,env)));
    rows.push(...group.filter(Boolean));
  }
  return reply(200,{rows,total:keys.length,next:offset+page.length<keys.length?offset+page.length:null});
}

async function review(body,env) {
  const {coverageId,action,revision,to,note}=body;
  if(!isHexString(coverageId,32) || coverageId!==coverageId.toLowerCase()) return fail(400,"Invalid receipt.");
  const key=reportKey(coverageId), current=await readCase(key,env,true);
  if(!current) return fail(404,"Report not found.");
  const {summary,report,history,etag}=current;
  if(action==="detail") return reply(200,{summary,report,history});
  if(revision!==history.length) return conflict();
  const from=summary.status;
  if(typeof to!=="string" || (!moves[from].includes(to) && to!==from)) return fail(400,"Choose a valid review step.");
  if(typeof note!=="string" || note.trim().length<5 || note.length>800 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\b(?:0x)?[a-f0-9]{64}\b|(?:private key|seed phrase|password)\s*(?:is|[:=])/i.test(note))
    return fail(400,"Write a reason in 5 to 800 characters. Leave out secrets and long hexadecimal values.");
  let amount=null,block=null;
  if(to==="ready" && from==="ready") {
    amount=history.at(-1).amount;
    block=history.at(-1).block;
  } else if(to==="ready") {
    // A private recommendation cannot authorize a transaction. Recheck
    // live settlement state before making a monitor handoff available.
    if(same(env.admin,report.recipient)) return fail(403,"You cannot recommend your own claim.");
    const found=await env.lookup(coverageId,env.now);
    if(found.paused!==false) return fail(409,"Settlement is paused or unavailable. Check the contract status.");
    try {validateReceipt(report,found.row,Math.max(env.now,found.time));}
    catch {return fail(409,"Receipt is no longer open for a recommendation. Check the on-chain record.");}
    amount=recommendation(body.amount,report.loss,found.row.gross-found.row.premium);
    if(!amount) return fail(400,"Check the TestUSDT amount against the reported loss and the pilot cap.");
    block=found.block;
  }
  const entry={from,to,note:note.trim(),actor:env.admin,at:new Date(env.now*1000).toISOString(),amount,block};
  const updated=[...history,entry];
  const saved=await env.reviews.setJSON(key,{history:updated},etag?{onlyIfMatch:etag}:{onlyIfNew:true});
  if(!saved.modified) return conflict();
  return reply(200,{summary:{...summary,status:to,revision:updated.length},report,history:updated});
}

export async function handleAdmin(request,options) {
  const env={admin:guardian,now:Math.floor(Date.now()/1000),...options};
  const {origin}=env;
  if(request.method!=="POST") return fail(405,"POST required.");
  if(!origin || request.headers.get("origin")!==origin ||
    !/^application\/json(?:;|$)/i.test(request.headers.get("content-type")||"")) return fail(403,"Use the SafeFi dashboard.");
  try {
    if(Number(request.headers.get("content-length"))>6400) return fail(413,"Request too large.");
    const text=await request.text();
    if(Buffer.byteLength(text)>6400) return fail(413,"Request too large.");
    let body;
    try {body=JSON.parse(text);} catch {return fail(400,"Invalid request.");}
    if(body?.action==="challenge" || body?.action==="login") return await authenticate(request,body,env);
    if(body?.action==="portalChallenge" || body?.action==="portalLogin") {
      const project=portalIdentity(body.wallet,body.token);
      if(!project) return fail(400,"Check the signing wallet and BSC Testnet contract.");
      return await authenticate(request,body,env,project);
    }
    const portal=body?.action==="portalView" || body?.action==="portalLogout";
    const session=await readSession(request,env,portal);
    if(!session) return portal?fail(401,"Sign in with your applicant wallet."):unauthorized();
    if(body.action==="logout" || body.action==="portalLogout") {
      await env.sessions.setJSON(session.key,{revoked:true});
      return reply(200,{locked:true});
    }
    if(portal) return await applicantView(env,session.project);
    if(["partnerQueue","partnerDetail","partnerDecision"].includes(body?.action)) return await partnerAdmin(body,env);
    if(body?.action==="queue") return await queue(env,body);
    if(body?.action==="detail" || body?.action==="review") return await review(body,env);
    return fail(400,"Unknown operation.");
  } catch {
    return fail(503,"Unable to verify the records. Refresh before trying again.");
  }
}
