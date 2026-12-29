import { verifyMessage } from "ethers";
import { maxEnvelope, EvidenceError } from "./evidence.mjs";
import { validateBundle, commitBundle } from "./evidence-store.mjs";
import { verifyPurchase } from "./coverage-service.mjs";
import { investigate } from "./review-centre.mjs";
import { advance, checkpoint, groupReceipts, logEndpoint, readEndpoint, rpcClient, verifyRows, pilot } from "./claim-index.mjs";
import { normalize, reference, ReportError, same, statement, validateReceipt } from "./claim-request.mjs";

// Read the receipt from SafeFi's own chain index, never from a client-provided row.
export async function lookupReceipt(saved, coverageId, now) {
  const start=saved?.block>checkpoint.block ? saved : checkpoint;
  const next=await advance(start,rpcClient(process.env.SAFEFI_TESTNET_LOG_RPC || logEndpoint));
  if (next.behind || !Number.isSafeInteger(next.time) || Math.abs(now-next.time)>180)
    throw new ReportError("The testnet index is catching up. Please retry in a minute.",503);
  // A queue page uses one consistent finalized block and a single event scan.
  const batch=Array.isArray(coverageId);
  const ids=new Set(batch?coverageId:[coverageId]);
  const rows=groupReceipts(next.logs).filter(r=>ids.has(r.id));
  if(!batch&&!rows.length) throw new ReportError("No finalized purchase found. Refresh the tracker and check your receipt.",409);
  let paused;
  const verify=async rpc=>{
    let state;
    for(let i=0;i<rows.length;i+=5){
      const chunk=rows.slice(i,i+5);
      const checks=await Promise.all(chunk.map(async row=>{
        const [pause]=await Promise.all([verifyRows([row],next.block,rpc),verifyPurchase(row,next.block,rpc)]);
        return pause;
      }));
      state=checks[0];
    }
    return state;
  };
  try { paused=await verify(rpcClient(readEndpoint)); }
  catch { paused=await verify(rpcClient(logEndpoint)); }
  return {...(batch?{rows}:{row:rows[0]}),block:next.block,time:next.time,paused};
}

const respond=(status,body)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
export async function handleReport(request,{origin,lookup,store,evidence,now=Math.floor(Date.now()/1000)}) {
  if(request.method!=="POST") return respond(405,{error:"POST required."});
  if(!origin || request.headers.get("origin")!==origin) return respond(403,{error:"Please use the SafeFi claim form."});
  if(request.headers.get("content-type")?.split(";")[0].trim()!=="application/json")
    return respond(415,{error:"Expected a JSON report."});
  try {
    if(Number(request.headers.get("content-length"))>maxEnvelope) throw new ReportError("Report too large.",413);
    const raw=await request.text();
    if(Buffer.byteLength(raw)>maxEnvelope) throw new ReportError("Report too large.",413);
    let body;
    try { body=JSON.parse(raw); } catch { throw new ReportError("Invalid report format."); }
    if(Buffer.byteLength(raw)>12000&&(!Array.isArray(body?.uploads)||
       Buffer.byteLength(JSON.stringify({...body,uploads:[]}))>12000))throw new ReportError("Report too large.",413);
    const report=normalize(body?.report,now);
    const message=statement(report,origin);
    if(typeof body.signature!=="string" || !/^0x[0-9a-f]{130}$/i.test(body.signature)) throw new ReportError("Invalid wallet signature.",403);
    let signer;
    try { signer=verifyMessage(message,body.signature); } catch { /* reject below */ }
    if(!same(signer,report.recipient)) throw new ReportError("The signature must come from the purchase recipient.",403);
    validateBundle(report.files,body.uploads);

    const {row,block,time}=await lookup(report.coverageId,now);
    validateReceipt(report,row,Math.max(now,time));
    const ref=reference(row.id);
    const key=ref+"-"+row.id.slice(18)+".json";
    const receivedAt=new Date(now*1000).toISOString();
    const record={reference:ref,status:"received",receivedAt,network:"BSC Testnet",block,
      report,signature:body.signature,origin,partnerToken:row.partner,verifiedRecipient:signer,settlement:pilot.usdtClaimSettlement,
      investigation:investigate(report,row,Math.max(now,time))};
    // A conditional write serializes concurrent requests for the same receipt.
    const {modified}=await commitBundle({evidence},row.id,body.uploads,extra=>
      store.setJSON(key,{...record,...extra},{onlyIfNew:true}));
    if(modified) return respond(201,{reference:ref,receivedAt,duplicate:false});
    const prior=await store.get(key,{type:"json"});
    if(prior?.reference!==ref || !same(prior.verifiedRecipient,signer) || !prior.receivedAt) throw Error("Storage conflict");
    return respond(200,{reference:ref,receivedAt:prior.receivedAt,duplicate:true});
  } catch(err) {
    if(err instanceof EvidenceError) return respond(400,{error:err.message});
    if(err instanceof ReportError) return respond(err.status,{error:err.message});
    // No request body, narrative, wallet signature or upstream errors in logs.
    return respond(503,{error:"We could not confirm receipt. Retry with the same purchase. A retry cannot create a second report."});
  }
}
