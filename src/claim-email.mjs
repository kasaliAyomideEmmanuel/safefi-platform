// Server only. The private contact store is separate from reports and public logs.
import {createHash,randomBytes,randomInt,timingSafeEqual} from "node:crypto";
import {formatUnits} from "ethers";
import {paymentFor,statuses} from "./admin-policy.mjs";
import {reference,windowSeconds} from "./claim-request.mjs";

const digest=s=>createHash("sha256").update(s).digest("hex");
const nonce=()=>randomBytes(24).toString("hex");
const equal=(a,b)=>timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));
const keyFor=id=>"case-"+id;
const subjectPrefix="SafeFi · BSC Testnet";
const inbox="https://safefi.net/#claims/inbox";
const policy=item=>item?{onlyIfMatch:item.etag}:{onlyIfNew:true};
const ok=data=>({status:200,data});
const error=(status,message)=>({status,data:{error:message}});
const changed=()=>error(409,"Your email settings changed. Reopen this claim and try again.");
const limited=()=>error(429,"Please wait before requesting another code.");
const inactive={state:"off"};
const json={type:"json"};

// Never accept the sender, URLs or message content from a browser.
export function zohoSender(raw,transport=fetch){
  const token=raw?.trim().replace(/^Zoho-enczapikey\s+/i,"");
  if(!token||/\s/.test(token))return null;
  return async ({to,subject,text,key})=>{
    const response=await transport("https://cpaas.zoho.com/v1.1/email",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(6500),
      headers:{"Content-Type":"application/json",Accept:"application/json",Authorization:"Zoho-enczapikey "+token},
      body:JSON.stringify({from:{address:"founder@safefi.net",name:"SafeFi"},to:[{email_address:{address:to}}],
        subject,textbody:text,track_clicks:false,track_opens:false,idempotency_key:key})
    });
    const body=await response.json();
    if(response.status===201&&body.data?.some(x=>x.code==="EM_104"))return;
    const problem=body.error||body.data||body;
    if((response.status===400||response.status===409)&&problem.code==="TM_7001"&&
       problem.details?.some(x=>x.code==="SM_158"))return;
    throw Error("Email submission unavailable");
  };
}
function validAddress(value){
  return typeof value==="string"&&value.length<=254&&value.split("@")[0].length<=64&&
    !value.includes("..")&&/^[A-Za-z0-9_+%-]+(?:\.[A-Za-z0-9_+%-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[a-zA-Z]{2,63}$/.test(value);
}
function view(sub,now,configured){
  const pending=sub?.state==="pending"&&sub.expires>now&&sub.tries>0;
  const enabled=sub?.state==="on";
  return ok({configured,state:enabled?"on":pending?"pending":sub?.state==="done"?"done":"off",
    ...(enabled?{mask:sub.email[0]+"•••@"+sub.email.split("@")[1],sent:sub.sent||null,delayed:!!sub.failures}:{}),
    ...(pending?{expires:sub.expires}:{})});
}
// Conditional writes limit messages per recipient, per case and across the pilot.
// No email addresses or codes in store keys, logs or the signed claim.
async function reserve(store,bucket,now,limit,seconds){
  const key="limit-"+digest(bucket),item=await store.getWithMetadata(key,json);
  const value=item?.data?.until>now?item.data:{until:now+seconds,count:0};
  if(value.count>=limit)return false;
  return (await store.setJSON(key,{...value,count:value.count+1},policy(item))).modified;
}
export async function emailSettings(body,{contacts,sendMail,now},record){
  const {action,coverageId:id}=body;
  const key=keyFor(id),item=await contacts.getWithMetadata(key,json);
  const old=item?.data,show=s=>view(s,now,!!sendMail);
  if(action==="emailStatus")return show(old);
  if(action==="emailOff"){
    if(item&&!(await contacts.setJSON(key,inactive,policy(item))).modified)return changed();
    return show(null);
  }
  if(!sendMail)return error(503,"Email delivery is not configured. You can still track the claim here.");
  const email=typeof body.email==="string"?body.email.trim():"";
  if(!validAddress(email))return error(400,"Enter a valid email address.");
  if(action==="emailStart"){
    if(old?.state==="on"||old?.state==="done")return changed();
    if(body.consent!==true)return error(400,"Choose email updates for this claim first.");
    if(!await reserve(contacts,"minute:"+id,now,1,60)||
       !await reserve(contacts,"case:"+id,now,5,3600)||
       !await reserve(contacts,"to:"+email.toLowerCase(),now,5,3600)||
       !await reserve(contacts,"pilot",now,60,3600))return limited();
    const code=String(randomInt(100000,1000000)),salt=nonce();
    const pending={state:"pending",salt,proof:digest(salt+":"+email+":"+code),expires:now+600,tries:5};
    const write=await contacts.setJSON(key,pending,policy(item));
    if(!write.modified)return changed();
    try{
      await sendMail({to:email,key:digest("verify:"+salt),subject:subjectPrefix+" · Verify your email",
        text:["Your SafeFi verification code is "+code+".","Enter it in My claim updates within 10 minutes. Only use it in the tab where you requested it.",
          "If you did not request this code, ignore this email. No alerts will be enabled.",
          "SafeFi will never ask for your seed phrase or private key."].join("\n\n")});
    }catch{
      const latest=await contacts.getWithMetadata(key,json);
      if(latest?.data.salt===salt)await contacts.setJSON(key,inactive,policy(latest));
      return error(503,"We could not send a code. Try again in a minute or check your claim here.");
    }
    return show(pending);
  }
  if(action!=="emailVerify"||old?.state!=="pending"||old.expires<=now||old.tries<1)
    return error(400,"Request a new verification code.");
  if(typeof body.code!=="string"||!/^[0-9]{6}$/.test(body.code)||
    !equal(old.proof,digest(old.salt+":"+email+":"+body.code))){
    const next=old.tries===1?inactive:{...old,tries:old.tries-1};
    if(!(await contacts.setJSON(key,next,policy(item))).modified)return changed();
    return error(400,old.tries===1?"Too many attempts. Request a new code.":"Check the email address and six-digit code.");
  }
  const enabled={state:"on",email,verified:now,recipient:record.summary.recipient,subscription:nonce(),
    cursor:record.history.length,initial:true};
  if(!(await contacts.setJSON(key,enabled,policy(item))).modified)return changed();
  return show(enabled);
}

// A stop link is scoped to this one subscription. Never return whether it existed.
export async function stopEmail(body,contacts){
  const {coverageId:id,stop}=body;
  if(typeof id!=="string"||typeof stop!=="string"||!/^0x[a-f0-9]{64}$/.test(id)||!(/^[a-f0-9]{48}$/.test(stop)))return error(400,"Check your link.");
  const key=keyFor(id);
  for(let i=0;i<3;i++){
    const item=await contacts.getWithMetadata(key,json);
    if(item?.data.state!=="on"||!equal(stop,item.data.subscription))return ok({stopped:true});
    if((await contacts.setJSON(key,inactive,policy(item))).modified)return ok({stopped:true});
  }
  return changed();
}

const guidance={
  received:"Your report is on file and waiting for review.",
  review:"A reviewer is checking your report. No action is required right now.",
  evidence:"Open My claim updates to see what the reviewer needs and reply privately there.",
  ready:"Your report is ready for monitor review. This does not guarantee payment.",
  closed:"The administrative review has closed. This status alone does not confirm a payment.",
  pending:"One monitor has approved this claim. A second matching approval is required before payment.",
  expired:"The 30-day testnet window has ended."
};
// Fold transitions within one polling interval into one dated digest. Never
// quote a private reason, incident, free-form message, signature or wallet.
export function composeUpdate(sub,record,row,block,time){
  const {summary,history}=record,id=summary.coverageId;
  if(summary.recipient!==sub.recipient||sub.cursor>history.length||!Object.hasOwn(statuses,summary.status))throw Error("Invalid case");
  const paid=paymentFor(summary,row,block);
  const votes=row.claims.some(c=>c.approvals.length===1);
  const expired=time>row.purchase.time+windowSeconds;
  const changes=history.slice(sub.cursor).filter(h=>h.from!==h.to);
  const stage=paid?"paid":expired?"expired":votes?"pending":"";
  if(!sub.initial&&!changes.length&&(!stage||stage===sub.stage))return null;
  const status=paid?"Paid":expired?"Window ended":votes?"One approval":statuses[summary.status];
  const parts=["Claim "+reference(id),"Current status — "+status];
  if(changes.length)parts.push("Review updates\n"+changes.map(h=>statuses[h.to]+" · "+new Date(h.at).toUTCString()).join("\n"));
  if(paid)parts.push(formatUnits(paid.amount,6).replace(/\.0$/,"")+" TestUSDT paid on BSC Testnet. Both monitor approvals are confirmed.",
    "View the confirmed payout\nhttps://testnet.bscscan.com/tx/"+paid.hash);
  else parts.push(guidance[stage||summary.status]);
  parts.push("Open My claim updates\n"+inbox,
    "SafeFi uses mock test tokens with no cash value. Never send a seed phrase, private key or payment to receive a claim.",
    "Stop email updates for this claim\nhttps://safefi.net/#stop-claim-email/"+id+"/"+sub.subscription);
  // Different recipients and different verifications of the same case never share a key.
  const event=paid?paid.hash:stage+":"+history.filter(h=>h.from!==h.to).length;
  return {stage,cursor:history.length,mail:{to:sub.email,key:digest(sub.subscription+":"+event),
    subject:subjectPrefix+" · "+status+" · "+reference(id),text:parts.join("\n\n")}};
}

// A new subscription starts at the current review revision. A worker can
// resume from durable history after downtime without user visits or webhooks.
export async function dispatchAlerts({contacts,sendMail,lookup,read,now}){
  if(!sendMail)return;
  const {blobs}=await contacts.list({prefix:"case-"});
  const keys=blobs.map(x=>x.key).filter(k=>/^case-0x[a-f0-9]{64}$/.test(k)).sort();
  if(!keys.length)return;
  const pointer=await contacts.get("cursor",json);
  const start=(pointer?.next||0)%keys.length;
  const batch=keys.slice(start).concat(keys.slice(0,start)).slice(0,6);
  if(keys.length>batch.length)await contacts.setJSON("cursor",{next:(start+batch.length)%keys.length});
  const items=await Promise.all(batch.map(async key=>{
    const item=await contacts.getWithMetadata(key,json),sub=item?.data;
    if(sub?.state!=="on"||sub.lease>now||sub.retry>now||sub.stage==="paid"||sub.stage==="expired")return;
    return {id:key.slice(5),key,sub,item};
  }));
  const active=items.filter(Boolean);
  if(!active.length)return;
  const snapshot=await lookup(active.map(x=>x.id),now);
  if(!Number.isSafeInteger(snapshot.time)||Math.abs(now-snapshot.time)>180||snapshot.behind)throw Error("Waiting for a fresh index");
  const results=await Promise.allSettled(active.map(async ({id,key,item,sub})=>{
    const record=await read(reference(id)+"-"+id.slice(18)+".json");
    if(!record||record.summary.coverageId!==id)throw Error("Invalid claim");
    const next=composeUpdate(sub,record,snapshot.rows.find(r=>r.id===id),snapshot.block,snapshot.time);
    if(!next)return;
    const lock=nonce(),reserved={...sub,lock,lease:now+90};
    if(!(await contacts.setJSON(key,reserved,policy(item))).modified)return;
    const current=await contacts.getWithMetadata(key,json);
    if(current?.data.lock!==lock)return;
    try{await sendMail(next.mail);}
    catch{
      const failures=(sub.failures||0)+1;
      await contacts.setJSON(key,{...sub,failures,retry:now+Math.min(3600,60*2**Math.min(failures,6))},policy(current));
      throw Error("Delivery delayed");
    }
    // A concurrent opt-out or replacement wins over recording this send.
    const terminal=next.stage==="paid"||next.stage==="expired";
    const saved=terminal?{state:"done",sent:now}:{...sub,cursor:next.cursor,stage:next.stage,initial:false,sent:now,lease:0,lock:null,retry:0,failures:0};
    await contacts.setJSON(key,saved,policy(current));
  }));
  if(results.some(r=>r.status==="rejected"))throw Error("Claim email check incomplete");
}
