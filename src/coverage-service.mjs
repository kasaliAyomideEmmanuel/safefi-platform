import { Interface, isHexString } from "ethers";
import { advance, checkpoint, groupReceipts, pilot, verifyRows } from "./claim-index.mjs";
import { windowSeconds } from "./claim-request.mjs";

export const registryABI=new Interface([
  "function receipts(bytes32) view returns(address partnerToken,address paymentToken,address purchaser,address recipient,uint256 grossPayment,uint256 premiumPayment,uint256 purchasePayment,uint256 tokensReceived,uint256 timestamp,uint256 blockNumber)"
]);
const headers={
  "Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, OPTIONS",
  "Cache-Control":"no-store","Netlify-CDN-Cache-Control":"no-store","X-Content-Type-Options":"nosniff"
};
const response=(data,status=200,extra={})=>Response.json(data,{status,headers:{...headers,...extra}});
const fail=(status,code,error)=>response({code,error},status);

// Match events and immutable receipt fields at the same finalized block.
// No application, incident-report or guardian data belongs in this endpoint.
export async function verifyPurchase(row,block,rpc){
  const raw=await rpc("eth_call",[{to:pilot.purchaseCoverageRegistry,
    data:registryABI.encodeFunctionData("receipts",[row.id])},"0x"+block.toString(16)]);
  const r=registryABI.decodeFunctionResult("receipts",raw);
  if(r.partnerToken!==row.partner || r.paymentToken!==pilot.testUSDC ||
    r.purchaser!==row.buyer || r.recipient!==row.recipient || r.grossPayment!==row.gross ||
    r.premiumPayment!==row.premium || r.purchasePayment!==row.gross-row.premium ||
    r.tokensReceived!==row.output || r.timestamp!==BigInt(row.purchase.time) ||
    r.blockNumber!==BigInt(row.purchase.block) || r.timestamp===0n || r.blockNumber>BigInt(block))
    throw Error("Receipt mismatch");
}

export async function handleCoverage(request,{load,rpc,now=Math.floor(Date.now()/1000)}) {
  if(request.method==="OPTIONS")return new Response(null,{status:204,headers});
  if(request.method!=="GET")return response({code:"method",error:"Use GET."},405,{Allow:"GET, OPTIONS"});
  const params=new URL(request.url).searchParams;
  const lookup=params.get("lookup");
  if(params.size!==1 || !isHexString(lookup,32))
    return fail(400,"invalid_lookup","Use one 32-byte coverage ID or purchase transaction hash starting with 0x.");
  try {
    const saved=await load();
    const start=saved?.block>checkpoint.block?saved:checkpoint;
    const next=await advance(start,rpc);
    if(next.behind || !Number.isSafeInteger(next.time) || Math.abs(now-next.time)>180)
      return fail(503,"index_behind","The finalized index is catching up. Retry in a minute.");
    const key=lookup.toLowerCase();
    const matches=groupReceipts(next.logs).filter(row=>row.id===key || row.purchase.hash===key);
    if(!matches.length)return fail(404,"not_found","No finalized pilot purchase matches. For a new purchase, wait for finality and retry.");
    if(matches.length!==1)return fail(409,"ambiguous","More than one receipt matched. Use a specific coverage ID.");
    const row=matches[0];
    const [paused]=await Promise.all([verifyRows([row],next.block,rpc),verifyPurchase(row,next.block,rpc)]);
    let outputDecimals=row.partner===pilot.partnerToken?6:null;
    if(outputDecimals===null){
      try{
        const n=BigInt(await rpc("eth_call",[{to:row.partner,data:"0x313ce567",gas:"0x186a0"},"0x"+next.block.toString(16)]));
        if(n>=0n&&n<=18n)outputDecimals=Number(n);
      }catch{ /* Base units remain available when token metadata cannot be read. */ }
    }
    const expiresAt=row.purchase.time+windowSeconds;
    const approvals=Math.max(0,...row.claims.map(c=>c.approvals.length));
    const status=row.payout?"paid":next.time>expiresAt?"expired":approvals?"pending":"open";
    return response({
      version:1,chainId:97,registry:pilot.purchaseCoverageRegistry,settlement:pilot.usdtClaimSettlement,
      finalizedBlock:next.block,asOf:next.time,coverageId:row.id,transactionHash:row.purchase.hash,
      purchaseBlock:row.purchase.block,purchasedAt:row.purchase.time,expiresAt,
      purchaser:row.buyer,recipient:row.recipient,partnerToken:row.partner,paymentToken:pilot.testUSDC,
      gross:row.gross.toString(),premium:row.premium.toString(),net:(row.gross-row.premium).toString(),
      tokensReceived:row.output.toString(),decimals:6,outputDecimals,status,settlementPaused:paused,approvals,
      payout:row.payout?{settlement:row.payout.settlement,token:pilot.testUsdt,amount:row.payout.amount.toString(),transactionHash:row.payout.hash}:null
    });
  }catch{
    return fail(503,"unavailable","Unable to confirm the receipt against BSC Testnet. Please retry.");
  }
}
