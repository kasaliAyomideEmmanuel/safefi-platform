import { createHash, createHmac, randomBytes } from "node:crypto";
import { imagePositions, compareEvidence, previewPair } from "./visual-review.mjs";
import { decisionTargets, verdicts } from "./evidence-decisions.mjs";
import { maxEnvelope, EvidenceError, manifest } from "./evidence.mjs";
import { validateBundle, commitBundle, evidenceList, readEvidence } from "./evidence-store.mjs";
import { emailSettings, stopEmail } from "./claim-email.mjs";
import { pilot } from "./claim-index.mjs";
import { applicantView, partnerAdmin } from "./partner-service.mjs";
import { portalIdentity, portalMessage } from "./portal-policy.mjs";
import { isHexString, verifyMessage } from "ethers";
import { challengeTTL, guardian, handoff, moves, recommendation, sessionTTL, signInMessage, paymentFor, paymentUpdate, withPayment } from "./admin-policy.mjs";
import { caseAccount, caseMessage, investigate, monitors, questions, exerciseReceipt, alertHandoff, evidenceHandoff, exerciseMode, acceptsReview } from "./review-centre.mjs";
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
  const cookie=project?.role?"__Host-safefi-case-"+project.role:cookieFor(project);
  const denied=()=>project?fail(401,"Sign in again with the applicant wallet."):unauthorized();
  if (body.action==="challenge" || body.action==="portalChallenge" || body.action==="caseChallenge") {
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
  const message=project?.role?caseMessage(origin,project,nonce,issued):project?portalMessage(origin,project,nonce,issued):signInMessage(origin,admin,nonce,issued);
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
  if(portal ? (!sess.project || sess.admin || (portal==="case"?!sess.project.role:!!sess.project.role)) : (sess.admin!==admin || sess.project)) return null;
  return {key:auth[1],project:sess.project};
}

export async function readCase(key,{reports,reviews},full=false) {
  if(!validKey.test(key)) throw Error("Invalid key");
  const [record,stored]=await Promise.all([reports.get(key,{type:"json"}),reviews.getWithMetadata(key,{type:"json"})]);
  if(!record) return null;
  const {report,reference:ref,receivedAt,origin,verifiedRecipient,signature}=record;
  // Recheck the exact signed payload as of receipt, not the current time.
  const received=Math.floor(Date.parse(receivedAt)/1000);
  const checked=normalize(report,received);
  // Original reports predate the version field. Reconstruct their original
  // signed text, while accepting new intake only for the current deployment.
  const scope=record.settlement??pilot.legacySettlement;
  if(scope!==pilot.usdtClaimSettlement&&scope!==pilot.legacySettlement)throw Error("Invalid settlement");
  if(!Number.isSafeInteger(received) || reportKey(checked.coverageId)!==key || ref!==reference(checked.coverageId) ||
     !same(checked.recipient,verifiedRecipient) || !same(verifyMessage(statement(checked,origin,scope),signature),verifiedRecipient))
    throw Error("Invalid report");
  const history=stored?.data.history ?? [];
  if(!Array.isArray(history) || (stored && !stored.etag)) throw Error("Invalid history");
  const status=history.at(-1)?.to || "received";
  if(!Object.hasOwn(moves,status)) throw Error("Invalid state");
  const {recipient,category,loss,purchaseHash,coverageId}=checked;
  const summary={reference:ref,receivedAt,recipient,category,loss,purchaseHash,coverageId,status,revision:history.length};
  const decisions=stored?.data.decisions??[];
  if(!Array.isArray(decisions))throw Error("Invalid evidence history");
  return full ? {summary,report:checked,history,decisions,etag:stored?.etag,bundle:record.bundle} : summary;
}

async function download(body,record,env){
  try{
    const result=await readEvidence(env.evidence,record,body);
    return result?reply(200,result):fail(404,"File unavailable. Refresh the case.");
  }catch{return fail(503,"Could not verify this file. Try again later.");}
}
function detailView(record){
  return {history:record.history.map(({bundle,...entry})=>entry),attachments:evidenceList(record),decisions:record.decisions};
}

// All three writers use the same conditional write. A decision never advances
// the claim timeline, notification cursor, monitor assignment or file numbers.
function storeReview(env,key,record,history,decisions=record.decisions){
  const options=record.etag?{onlyIfMatch:record.etag}:{onlyIfNew:true};
  return env.reviews.setJSON(key,{history,decisions},options);
}

async function decideEvidence(body,env,key,record){
  const {summary,decisions,history}=record;
  if(body.revision!==summary.revision||body.version!==decisions.length)return conflict();
  const {target,verdict}=body;
  if(typeof verdict!=="string"||!Object.hasOwn(verdicts,verdict))return fail(400,"Select an evidence decision.");
  const reason=cleanText(body.reason);
  if(!reason)return fail(400,"Give a reason in 10 to 800 characters. Leave out secrets and long hexadecimal values.");
  const item=decisionTargets({...record,attachments:evidenceList(record)}).find(t=>t.id===target);
  if(!item)return fail(400,"Select evidence from this report.");
  const prior=decisions.findLast(d=>d.target===target);
  if(prior?.verdict===verdict&&prior.reason===reason)return fail(409,"This decision is already recorded.");
  if(item.file&&!await readEvidence(env.evidence,record,item.file))return fail(409,"File unavailable. Refresh this report.");
  const entry={target,verdict,reason,previous:prior?.verdict??null,actor:env.admin,
    at:new Date(env.now*1000).toISOString(),revision:summary.revision,sequence:decisions.length+1};
  const updated=[...decisions,entry];
  const saved=await storeReview(env,key,record,history,updated);
  return saved.modified?reply(200,{decisions:updated}):conflict();
}

function fresh(found,now){
  return Number.isSafeInteger(found.block)&&Number.isSafeInteger(found.time)&&Math.abs(now-found.time)<=180;
}
function verifiedPayout(summary,row,block){
  const paid=paymentFor(summary,row,block);
  return paid&&{...paid,exercise:exerciseReceipt(row)};
}
async function payments(env,rows){
  if(!rows.length)return {rows};
  try{
    const found=await env.lookup(rows.map(r=>r.coverageId),env.now);
    if(!fresh(found,env.now))throw Error("Stale index");
    const receipts=new Map(found.rows.map(row=>[row.id,row]));
    let unavailable=false;
    const result=rows.map(summary=>{
      try{return withPayment(summary,verifiedPayout(summary,receipts.get(summary.coverageId),found.block));}
      catch{unavailable=true;return summary;}
    });
    return {rows:result,unavailable,block:found.block};
  }catch{return {rows,unavailable:true};}
}

// Only the authenticated guardian queue receives these comparison tags.
// A session-specific namespace keeps tags comparable across pages, but not
// across logins. Never read the underlying files or follow claimant links.
function screeningTags(record,scope) {
  const {summary,report,history}=record;
  const tag=(kind,value)=>createHmac("sha256",scope).update("sf97/"+kind+"/"+value).digest("hex");
  const links=[report.evidence,...history.filter(h=>h.kind==="response" && same(h.actor,report.recipient)).map(h=>h.link)];
  const transactions=new Set();
  for(const link of links){
    const hash=/^https:\/\/testnet\.bscscan\.com\/tx\/(0x[0-9a-f]{64})\/?$/i.exec(link||"")?.[1]?.toLowerCase();
    if(hash && hash!==report.purchaseHash)transactions.add(tag("tx",hash));
  }
  return {...summary,screen:{
    purchase:tag("tx",report.purchaseHash),
      // Keep ordinals aligned with original and follow-up attachment numbers.
      files:evidenceList(record).map(f=>tag("file",f.hash)),
    images:imagePositions(record),
    transactions:[...transactions],
    incident:tag("incident",JSON.stringify([report.recipient.toLowerCase(),report.category,report.incidentTime,report.loss]))
  }};
}

async function queue(env,body,scope) {
  const {blobs}=await env.reports.list({prefix:"SF97-"});
  const keys=blobs.map(b=>b.key).filter(k=>validKey.test(k)).sort();
  const offset=body.offset??0;
  if(!Number.isSafeInteger(offset) || offset<0 || offset>keys.length) return fail(400,"Refresh the queue.");
  const page=keys.slice(offset,offset+40), rows=[];
  for(let i=0;i<page.length;i+=6) {
    const group=await Promise.all(page.slice(i,i+6).map(key=>readCase(key,env,true)));
    if(group.some(record=>!record))throw Error("Incomplete guardian queue");
    rows.push(...group.map(record=>screeningTags(record,scope)));
  }
  return reply(200,{...await payments(env,rows),total:keys.length,next:offset+page.length<keys.length?offset+page.length:null});
}

async function review(body,env) {
  const {coverageId,action,revision,to,note}=body;
  if(!isHexString(coverageId,32) || coverageId!==coverageId.toLowerCase()) return fail(400,"Invalid receipt.");
  const key=reportKey(coverageId), current=await readCase(key,env,true);
  if(!current) return fail(404,"Report not found.");
  const {summary,report,history}=current;
  if(action==="guardianFile")return download(body,current,env);
  if(action==="decideEvidence")return decideEvidence(body,env,key,current);
  if(action==="detail") {
    let analysis=null,payout=null;
    try {
      const found=await env.lookup(coverageId,env.now);
      if(!fresh(found,env.now))throw Error("Stale index");
      payout=verifiedPayout(summary,found.row,found.block);
      analysis={...investigate(report,found.row,Math.max(env.now,found.time),history,env.monitors),block:found.block};
    } catch { /* Keep notes available while the index catches up. */ }
    return reply(200,{summary:withPayment(summary,payout),report,...detailView(current),analysis});
  }
  if(revision!==history.length) return conflict();
  const from=summary.status;
  if(typeof to!=="string" || (!moves[from].includes(to) && to!==from)) return fail(400,"Choose a valid review step.");
  if(typeof note!=="string" || note.trim().length<5 || note.length>800 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\b(?:0x)?[a-f0-9]{64}\b|(?:private key|seed phrase|password)\s*(?:is|[:=])/i.test(note))
    return fail(400,"Write a reason in 5 to 800 characters. Leave out secrets and long hexadecimal values.");
  if(to==="ready"&&from!=="ready"&&same(env.admin,report.recipient))return fail(403,"You cannot recommend your own claim.");
  const found=await env.lookup(coverageId,env.now);
  if(!fresh(found,env.now)||found.row?.payout)return fail(409,"Review unavailable. Check the finalized payment record.");
  paymentFor(summary,found.row,found.block);
  let amount=null,block=null,assignment={};
  if(to==="evidence" && from!=="evidence"){
    const question=body.question??"incident";
    if(typeof question!=="string"||!Object.hasOwn(questions,question))return fail(400,"Choose an evidence request.");
    assignment={question};
  }
  if(to==="ready" && from==="ready") {
    amount=history.at(-1).amount;
    block=history.at(-1).block;
    const prior=history.at(-1);
    assignment={assigned:prior.assigned,buyer:prior.buyer,brief:prior.brief};
  } else if(to==="ready") {
    // A private recommendation cannot authorize a transaction. Recheck
    // live settlement state before making a monitor handoff available.
    if(found.paused!==false) return fail(409,"Settlement is paused or unavailable. Check the contract status.");
    try {validateReceipt(report,found.row,Math.max(env.now,found.time));}
    catch {return fail(409,"Receipt is no longer open for a recommendation. Check the on-chain record.");}
    if(same(env.admin,found.row.buyer))return fail(403,"A purchaser cannot recommend a payout.");
    const audit=investigate(report,found.row,Math.max(env.now,found.time),history,env.monitors);
    if(audit.blocked)return fail(409,audit.blocked);
    amount=recommendation(body.amount,report.loss,found.row.gross-found.row.premium);
    if(!amount) return fail(400,"Check the TestUSDT amount against the reported loss and the pilot cap.");
    const brief=cleanText(body.brief);
    if(!brief)return fail(400,"Provide a short summary for the assigned monitors.");
    assignment={assigned:audit.assigned,buyer:found.row.buyer,brief};
    block=found.block;
  }
  const entry={from,to,note:note.trim(),actor:env.admin,at:new Date(env.now*1000).toISOString(),amount,block,...assignment};
  const updated=[...history,entry];
  const saved=await storeReview(env,key,current,updated);
  if(!saved.modified) return conflict();
  return reply(200,{summary:{...summary,status:to,revision:updated.length},report,...detailView({...current,history:updated})});
}

function cleanText(input){
  if(typeof input!=="string"||input.trim().length<10||input.length>800||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\b(?:0x)?[a-f0-9]{64}\b|(?:private key|seed phrase|password|recovery phrase)\s*(?:is|[:=])/i.test(input))return "";
  return input.trim();
}
function visibleTo({summary,history},user){
  if(user.role==="claimant")return same(summary.recipient,user.wallet);
  const last=history.at(-1);
  return summary.status==="ready"&&last?.assigned?.length===2&&last.buyer&&
    !same(summary.recipient,user.wallet)&&!same(last.buyer,user.wallet)&&last.assigned.some(m=>same(m,user.wallet));
}
// Only stage changes are shared. Free-form reasons, notes and signatures stay private.
function updateFeed({summary,history}){
  const updates=[{at:summary.receivedAt,status:"received",text:"Report received. The guardian will review your claim."}];
  for(const h of history){
    if(h.from===h.to)continue;
    const labels={review:h.kind==="response"?"Evidence received. Review resumed.":h.kind==="return"?"A monitor returned this case for review.":"The guardian is reviewing this report.",
      evidence:questions[h.question]||questions.incident,ready:"The guardian recommended a payout. Two monitor approvals are required.",closed:"Administrative review closed. Check the payment record below."};
    updates.push({at:h.at,status:h.to,text:labels[h.to]});
  }
  return updates;
}
function caseSummary(record){
  const {reference,coverageId,category,status,revision,purchaseHash}=record.summary;
  return {reference,coverageId,category,status,revision,purchaseHash,update:updateFeed(record).at(-1)};
}
async function caseOperation(body,env,user){
  const {action,coverageId}=body;
  const monitor=user.role==="monitor";
  if(action==="caseQueue"){
    const {blobs}=await env.reports.list({prefix:"SF97-"});
    const keys=blobs.map(b=>b.key).filter(k=>validKey.test(k)).sort();
    const offset=body.offset??0;
    if(!Number.isSafeInteger(offset)||offset<0||offset>keys.length)return fail(400,"Refresh your inbox.");
    const rows=[],page=keys.slice(offset,offset+40);
    for(let n=0;n<page.length;n+=6){
      const records=await Promise.all(page.slice(n,n+6).map(key=>readCase(key,env,true)));
      for(const r of records)if(r&&visibleTo(r,user))rows.push({...caseSummary(r),recipient:r.summary.recipient});
    }
    const pageState=await payments(env,rows);
    return reply(200,{...pageState,rows:pageState.rows.map(({recipient,...entry})=>entry),
      next:offset+page.length<keys.length?offset+page.length:null});
  }
  if(!isHexString(coverageId,32)||coverageId!==coverageId.toLowerCase())return fail(400,"Invalid receipt.");
  const key=reportKey(coverageId),record=await readCase(key,env,true);
  if(!record||!visibleTo(record,user))return fail(404,"No matching case for this wallet.");
  if(action==="claimantFile")return monitor?fail(403,"Recipient access required."):download(body,record,env);
  if(action.startsWith("email")){
    if(monitor)return fail(403,"Only the claim recipient can manage email updates.");
    if(!env.contacts)return fail(503,"Email settings unavailable.");
    const result=await emailSettings(body,env,record);
    return reply(result.status,result.data);
  }
  const {summary,report,history,etag}=record;
  const last=history.at(-1);
  if(action!=="caseRead"&&body.revision!==history.length)return conflict();
  if(action==="caseReply"||action==="caseReturn"){
    if(monitor!==(action==="caseReturn")||summary.status!==(monitor?"ready":"evidence"))return fail(403,"This action is unavailable.");
    validateBundle(body.files,body.uploads);
    const files=body.files?manifest(body.files):null;
    if(files){
      const prior=evidenceList(record);
      if(prior.length+files.length>12)return fail(400,"This claim can hold up to 12 files in total.");
      if(files.some(f=>prior.some(p=>p.hash===f.hash)))return fail(400,"You already submitted one of these files. Remove the duplicate.");
    }
    const note=cleanText(body.note);
    if(!note)return fail(400,"Enter 10 to 800 characters without secrets or long hexadecimal values.");
    let link="";
    if(!monitor&&body.link){
      if(typeof body.link!=="string"||!/^https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-fA-F]{64}$/.test(body.link))return fail(400,"Use a BscScan testnet transaction link.");
      link=body.link;
    }
    const found=await env.lookup(coverageId,env.now);
    const {row}=found;
    if(!fresh(found,env.now)||row.payout||monitor&&(same(row.buyer,user.wallet)||same(row.recipient,user.wallet)))return fail(409,"Check the updated receipt.");
    paymentFor(summary,row,found.block);
    const entry={kind:monitor?"return":"response",actor:user.wallet,from:summary.status,to:"review",
      at:new Date(env.now*1000).toISOString(),note,link};
    const saved=await commitBundle(env,coverageId,body.uploads,extra=>storeReview(env,key,record,
      [...history,files?{...entry,files,...extra}:entry]));
    return saved.modified?reply(200,{saved:true}):conflict();
  }
  if(action==="casePrepare"&&!monitor)return fail(403,"Assigned monitor access required.");
  const result={summary:caseSummary(record),updates:updateFeed(record)};
  if(!monitor)result.attachments=evidenceList(record);
  if(!monitor)result.responses=history.filter(h=>h.kind==="response").map(({at,note,link})=>({at,note,link}));
  let found;
  try {found=await env.lookup(coverageId,env.now);}
  catch {
    if(action==="casePrepare")return fail(503,"Cannot confirm current settlement state.");
    return reply(200,{...result,blocked:"Live verification unavailable. Refresh before deciding."});
  }
  const {row,time,block,paused}=found;
  const audit=investigate(report,row,Math.max(time,env.now),history,env.monitors);
  if(!audit.buyer||!fresh(found,env.now))
    return fail(409,"Receipt changed or verification is stale.");
  if(action==="casePrepare"&&row.payout)return fail(409,"This receipt has already been paid.");
  const paid=verifiedPayout(summary,row,block);
  result.payment={block,at:time,approvals:row.claims.reduce((n,c)=>Math.max(n,c.approvals.length),0),
    paid,end:audit.end};
  if(paid){
    result.summary=withPayment(result.summary,paid);
    result.updates.push(paymentUpdate(paid));
    return reply(200,result);
  }
  if(!monitor)return reply(200,result);
  if(!same(row.buyer,last.buyer)||!audit.assigned.some(m=>same(m,user.wallet))||
    !audit.assigned.every(m=>last.assigned.some(prev=>same(prev,m))))return fail(403,"Assignment changed.");
  const {purchaseHash,recipient,incidentTime,loss,category}=report;
  const packet=handoff(report,last.amount);
  const votes=row.claims.flatMap(c=>c.approvals);
  const proposal={report:{coverageId,purchaseHash,recipient,incidentTime,loss,category},amount:last.amount,
    packet,buyer:row.buyer,assigned:audit.assigned,approvals:votes.length};
  if((alertHandoff(row,report,last)||evidenceHandoff(row,report,history)) && last.block<=block) proposal.exerciseBlock=last.block;
  if(exerciseReceipt(row) && last.to==="ready" && last.from==="review" && last.actor===env.admin &&
     audit.reply && last.block && row.gross-row.premium===9990000n) proposal.exerciseBlock=last.block;
  const blocked=audit.blocked||(paused!==false?"Settlement is paused or unavailable.":
    row.claims.some(c=>c.id!==packet.claimId)?"Another claim exists for this receipt.":
    votes.some(v=>same(v.monitor,user.wallet))?"You have already approved this claim.":
    exerciseMode(proposal)==="blocked"?"The saved test terms no longer match. Return this case for review.":
    !recommendation(last.amount,loss,row.gross-row.premium)?"Invalid proposal.":"");
  if(action==="casePrepare"){
    if(blocked)return fail(409,blocked);
    if(!acceptsReview(proposal,body.exerciseAck))return fail(409,"Check the review type and confirm the test terms.");
    const current=await env.reviews.getWithMetadata(key,{type:"json"});
    if(current?.etag!==etag)return conflict();
    return reply(200,{proposal});
  }
  return reply(200,{...result,audit,brief:last.brief,proposal,blocked});
}

export async function handleAdmin(request,options) {
  const env={admin:guardian,monitors,now:Math.floor(Date.now()/1000),...options};
  const {origin}=env;
  if(request.method!=="POST") return fail(405,"POST required.");
  if(!origin || request.headers.get("origin")!==origin ||
    !/^application\/json(?:;|$)/i.test(request.headers.get("content-type")||"")) return fail(403,"Use the SafeFi dashboard.");
  try {
    if(Number(request.headers.get("content-length"))>maxEnvelope) return fail(413,"Request too large.");
    const text=await request.text();
    if(Buffer.byteLength(text)>maxEnvelope) return fail(413,"Request too large.");
    let body;
    try {body=JSON.parse(text);} catch {return fail(400,"Invalid request.");}
    if(Buffer.byteLength(text)>6400&&(body?.action!=="caseReply"||!Array.isArray(body.uploads)||
       Buffer.byteLength(JSON.stringify({...body,uploads:[]}))>6400))return fail(413,"Request too large.");
    if(body?.action!=="caseReply"&&(body?.files!==undefined||body?.uploads!==undefined))return fail(400,"Files are only accepted with a requested reply.");
    if(body?.action==="challenge" || body?.action==="login") return await authenticate(request,body,env);
    if(body?.action==="caseChallenge" || body?.action==="caseLogin"){
      const identity=caseAccount(body.role,body.wallet,env.monitors);
      if(!identity)return fail(403,"Use a wallet authorized for this role.");
      return await authenticate(request,body,env,identity);
    }
    if(body?.action==="emailStopLink"){
      const result=await stopEmail(body,env.contacts);
      return reply(result.status,result.data);
    }
    if(["caseQueue","caseRead","caseReply","caseReturn","casePrepare","caseLogout","claimantFile","emailStatus","emailStart","emailVerify","emailOff"].includes(body?.action)){
      const session=await readSession(request,env,"case");
      if(!session||!caseAccount(session.project.role,session.project.wallet,env.monitors))return fail(401,"Sign in again to open your cases.");
      if(body.action==="caseLogout"){await env.sessions.setJSON(session.key,{revoked:true});return reply(200,{locked:true});}
      return await caseOperation(body,env,session.project);
    }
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
    if(body?.action==="queue") return await queue(env,body,session.key);
    if(body?.action==="compareImages"){
      const result=await compareEvidence(body,env,id=>readCase(reportKey(id),env,true));
      return result?reply(200,result):fail(409,"Image list changed. Refresh the review queue.");
    }
    if(body?.action==="previewPair"){
      const result=await previewPair(body,env,id=>readCase(reportKey(id),env,true));
      return result?reply(200,result):fail(409,"This image pair is unavailable. Refresh the review queue.");
    }
    if(["detail","review","guardianFile","decideEvidence"].includes(body?.action)) return await review(body,env);
    return fail(400,"Unknown operation.");
  } catch(error) {
    if(error instanceof EvidenceError)return fail(400,error.message);
    return fail(503,"Unable to verify the records. Refresh before trying again.");
  }
}
