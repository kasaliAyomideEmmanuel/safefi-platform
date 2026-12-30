import { Interface, formatUnits, getAddress, id, isAddress, isHexString, parseUnits, ZeroAddress } from "ethers";
import { pilot } from "./claim-index.mjs";
import { registryABI } from "./coverage-service.mjs";
import { guardian, handoff, recommendation } from "./admin-policy.mjs";
import { same, types, windowSeconds } from "./claim-request.mjs";

export const monitors=[guardian,"0xD3205Df9f1dBee121fEE5e5CCE22E127062719f9","0x43E08A6CF4466AaC2E806c05d65ee8D6B781f5Da"];
// The original BSC 97 exercise. The guardian recorded the exact recommendation
// at this finalized block. No browser flag, role or user-entered note selects it.
const exerciseId="0xba3bcc8678339a281d949d3286aa7e821d033864764d7c87f45b86dccb4e97bc";
const exercisePurchase="0x0225531febc89f2fc80b0e0210fb153de0fa8daf641621a585ebd26b9e21707f";
const exerciseRecipient="0xD3205Df9f1dBee121fEE5e5CCE22E127062719f9";
const exerciseContract="0x861Cb2F6Ea3413b6fF10f5867963702DB1991982";
const exercisePair=["0xdB591b2982591e1e9e5aF09734BA4352b504b8AA","0x43E08A6CF4466AaC2E806c05d65ee8D6B781f5Da"];
export const exerciseBlock=150725976;
export const exerciseAck="bsc97-single-operator-9.99-v1";
// One additional, finalized BSC 97 receipt for the notification rehearsal.
// Never select this mode from a query string, a note or an amount alone.
const alertId="0xec56dd9c44d9e9aa7ba101a866e1c9b7b6f77d6f68212e2326cf134fa7e045d2";
const alertPurchase="0x937584fc92a0f0b1f277624d32503806ce0d537d5a6960a8ffd54bf5704f32a5";
const alertBlock=151010910,alertTime=1798416189,alertReviewBlock=151013443;
export function alertReceipt(row){
  return row.id===alertId && row.purchase?.hash===alertPurchase && row.purchase.block===alertBlock &&
    row.purchase.time===alertTime && row.recipient===exerciseRecipient && row.buyer===exerciseRecipient &&
    row.partner===pilot.partnerToken && row.gross===1000000n && row.premium===1000n && row.output===989010n;
}
export function alertHandoff(row,report,last){
  return alertReceipt(row) && report.coverageId===alertId && report.purchaseHash===alertPurchase &&
    report.recipient===exerciseRecipient && report.loss==="0.01" && report.incidentTime===alertTime &&
    report.category===types[4] && report.evidence==="" && report.agreed===true &&
    id(report.description)==="0x6a1ff45879e4443e0eb88ede9f0fd1ea419fa7fc8eac0c88b9db5092d244dc4f" &&
    last?.actor===guardian && last.from==="review" && last.to==="ready" && last.amount==="0.01" &&
    last.buyer===exerciseRecipient && last.block===alertReviewBlock &&
    last.assigned?.length===2 && exercisePair.every((m,i)=>m===last.assigned[i]);
}
// One completed evidence exchange on BSC 97. The digest pins the private
// narrative, attachments and review without publishing them to monitors.
const evidenceId="0x923ce0498e84fab84603b44e80a29e947d5bce605011ee8786a2deb3ffa27549";
const evidencePurchase="0x1857200caae433e7b3fee4cc128f28a41238bf9d5e7b5af66ce1074166ee879f";
const evidenceTime=1798589458,evidenceReviewBlock=151397691;
function evidenceReceipt(row){
  return row.id===evidenceId && row.purchase?.hash===evidencePurchase && row.purchase.block===151395141 &&
    row.purchase.time===evidenceTime && row.buyer===exerciseRecipient && row.recipient===exerciseRecipient &&
    row.partner===pilot.partnerToken && row.gross===1000000n && row.premium===1000n && row.output===989010n;
}
export function evidenceHandoff(row,report,history){
  if(!evidenceReceipt(row)||history.length!==4)return false;
  const [start,request,response,last]=history;
  return report.coverageId===evidenceId && report.purchaseHash===evidencePurchase && report.recipient===exerciseRecipient &&
    report.category===types[4] && report.loss==="0.01" && report.incidentTime===evidenceTime && report.agreed===true &&
    report.evidence==="" && report.files?.length===1 &&
    start.actor===guardian && start.from==="received" && start.to==="review" &&
    request.actor===guardian && request.from==="review" && request.to==="evidence" && request.question==="amount" &&
    response.actor===exerciseRecipient && response.kind==="response" && response.from==="evidence" && response.to==="review" &&
    response.link==="https://testnet.bscscan.com/tx/"+evidencePurchase && response.files?.length===1 &&
    last.actor===guardian && last.from==="review" && last.to==="ready" && last.block===evidenceReviewBlock &&
    last.buyer===exerciseRecipient && last.amount==="0.01" && last.assigned?.length===2 &&
    exercisePair.every((m,i)=>m===last.assigned[i]) &&
    id(JSON.stringify([report.description,report.files[0].hash,response.note,response.files[0].hash,last.brief]))===
      "0xbf8dc868d05a5d64c580cb724689a5c5920308e79b20b2dc51fa0b49e3144181";
}
export function exerciseReceipt(row){
  return evidenceReceipt(row) || alertReceipt(row) || (row.id===exerciseId && row.purchase?.hash===exercisePurchase &&
    row.buyer===exerciseRecipient && row.recipient===exerciseRecipient);
}
export function exerciseMode(proposal){
  const {report,packet,buyer,amount,assigned:pair,approvals}=proposal;
  const evidence=report.coverageId===evidenceId || report.purchaseHash===evidencePurchase;
  if(evidence || report.coverageId===alertId || report.purchaseHash===alertPurchase){
    const expectedId=evidence?evidenceId:alertId;
    const expectedTime=evidence?evidenceTime:alertTime;
    return report.coverageId===expectedId && report.purchaseHash===(evidence?evidencePurchase:alertPurchase) &&
      proposal.exerciseBlock===(evidence?evidenceReviewBlock:alertReviewBlock) && isHexString(packet?.incidentHash,32) &&
      report.incidentTime===expectedTime && report.recipient===exerciseRecipient && buyer===exerciseRecipient &&
      report.loss==="0.01" && report.category===types[4] && amount==="0.01" &&
      packet?.amount==="10000" && packet.coverageId===expectedId && packet.recipient===exerciseRecipient &&
      packet.incidentTime===expectedTime && packet.claimId===id("SafeFi mock-USDT pilot:"+expectedId) &&
      packet.chainId===97 && packet.contract===exerciseContract && pilot.usdtClaimSettlement===exerciseContract &&
      pilot.testUsdt==="0xC694e7aB3c16616A30778997F17a0d77DEBbCfb7" &&
      (approvals===0 || approvals===1) && pair?.length===2 && exercisePair.every((m,i)=>m===pair[i])
      ?"exercise":"blocked";
  }
  if(report.coverageId!==exerciseId || report.recipient!==exerciseRecipient)
    return proposal.exerciseBlock==null?"regular":"blocked";
  return proposal.exerciseBlock===exerciseBlock && report.purchaseHash===exercisePurchase &&
    report.loss==="9.99" && report.category===types[0] && amount==="9.99" &&
    buyer===exerciseRecipient && packet?.recipient===exerciseRecipient && packet.coverageId===exerciseId &&
    packet.amount==="9990000" && packet.chainId===97 && packet.contract===exerciseContract &&
    packet.claimId==="0xce93c82b0c13dce60ab4a966bf8378f2a1f8e04506e8394b7be98c79aca77ac2" &&
    pilot.usdtClaimSettlement===exerciseContract && pilot.testUsdt==="0xC694e7aB3c16616A30778997F17a0d77DEBbCfb7" &&
    (approvals===0 || approvals===1) && pair?.length===2 && exercisePair.every((m,i)=>m===pair[i])
    ?"exercise":"blocked";
}
export function reviewAck(proposal){
  if(exerciseMode(proposal)!=="exercise")return undefined;
  if(proposal.report.coverageId===evidenceId)
    return "bsc97-evidence-test:"+evidenceId+":"+evidenceReviewBlock+":"+proposal.packet.incidentHash;
  return proposal.report.coverageId===alertId
    ?"bsc97-single-operator-0.01:"+alertId+":"+proposal.exerciseBlock+":"+proposal.packet.incidentHash
    :exerciseAck;
}
export function acceptsReview(proposal,ack){
  const mode=exerciseMode(proposal);
  return mode==="exercise"?ack===reviewAck(proposal):mode==="regular"&&ack==null;
}
export const questions={
  delivery:"Which transfer failed? Include the time, what you expected, and what arrived. Link the relevant transaction if available.",
  amount:"What amount did you expect and what did you receive? Include the token name and supporting records.",
  incident:"What happened after purchase? Describe when it occurred and provide verifiable evidence of the loss."
};
export function caseAccount(role,wallet,roster=monitors){
  if(!["monitor","claimant"].includes(role)||!isAddress(wallet)||getAddress(wallet)===ZeroAddress)return null;
  if(role==="monitor"&&!roster.some(m=>same(wallet,m)))return null;
  return {role,wallet:getAddress(wallet)};
}
export function caseMessage(origin,identity,nonce,issued){
  return [new URL(origin).host+" wants you to sign in with your Ethereum account:",identity.wallet,
    identity.role==="monitor"?"Review assigned SafeFi claims and return cases for review. On-chain approvals require separate wallet transactions.":"Read your SafeFi claims, respond to evidence requests and manage optional email alerts.",
    "Role: "+identity.role,"Site: "+origin,"Network: BSC Testnet (97)","Nonce: "+nonce,
    "Issued: "+new Date(issued*1000).toISOString(),"Session: 15 minutes. Signing in cannot transfer tokens."].join("\n");
}
export function assigned(row,roster=monitors){
  return [...new Set(roster.map(a=>getAddress(a)))].filter(a=>!same(a,row.recipient)&&!same(a,row.buyer)).slice(0,2);
}
export const amountText=(n,d=6)=>formatUnits(n,d).replace(/\.0$/,"");
export function investigate(report,row,now,history=[],roster=monitors){
  const matched=!!row&&row.id===report.coverageId&&row.purchase.hash===report.purchaseHash&&same(row.recipient,report.recipient);
  if(!matched)return {blocked:"Cannot verify the purchase and recipient.",checks:[],assigned:[]};
  const end=row.purchase.time+windowSeconds, active=now<=end&&now>=row.purchase.time;
  const within=report.incidentTime>=row.purchase.time&&report.incidentTime<=Math.min(now,end);
  const net=row.gross-row.premium, capped=parseUnits(report.loss,6)<=net;
  const delivered=row.output>0n, mismatch=report.category===types[0]&&delivered;
  const lastRequest=history.findLastIndex(h=>h.to==="evidence"&&h.from!==h.to);
  const reply=lastRequest>=0&&history.slice(lastRequest+1).some(h=>h.kind==="response"&&same(h.actor,report.recipient));
  const output=row.partner===pilot.partnerToken?amountText(row.output)+" partner tokens":row.output.toString()+" base units";
  const pair=assigned(row,roster);
  const approvals=row.claims.flatMap(c=>c.approvals);
  const conflict=approvals.some(a=>!pair.some(m=>same(m,a.monitor)))||row.claims.length>1;
  const blocked=row.payout?"Payment already recorded.":!active?"Coverage window closed.":!within?"Incident outside the coverage window.":
    !capped?"Reported loss exceeds the net purchase.":conflict?"Conflicting on-chain approval. Stop and review.":
    pair.length!==2?"Two eligible monitors are unavailable.":mismatch&&!reply?"Request evidence of the failed transfer before recommending payment.":"";
  const checks=[
    ["Purchase and recipient","Receipt and transaction match",true],
    ["Token delivery",output+" recorded",!mismatch],
    ["Coverage window",active&&within?"Incident within 30 days · Window open":!active?"Window closed":"Check incident time",active&&within],
    ["Loss check",report.loss+" of "+amountText(net)+" TestUSDC",capped],
    ["Duplicate payment",row.payout?"Already paid":conflict?"Conflicting approval":approvals.length+" of 2 approvals · Unpaid",!row.payout&&!conflict]
  ];
  return {checks,assigned:pair,blocked,mismatch,reply,output,end,buyer:row.buyer,partner:row.partner};
}

export const settlementABI=new Interface([
  "function isMonitor(address) view returns(bool)",
  "function hasAttested(bytes32,address) view returns(bool)",
  "function payoutToken() view returns(address)",
  "function purchaseRegistry() view returns(address)",
  "function paymentToken() view returns(address)",
  "function paused() view returns(bool)",
  "function usedCoverage(bytes32) view returns(bool)",
  "function balanceOf(address) view returns(uint256)",
  "function claims(bytes32) view returns(bytes32 coverageId,bytes32 incidentHash,address recipient,uint256 amount,uint64 incidentTime,uint8 approvals,bool paid)",
  "function attestClaim(bytes32,bytes32,address,uint256,bytes32,uint64)"
]);

// The browser builds the call from the reviewed terms, never from server-supplied calldata.
export async function prepareApproval(provider,account,proposal,ack){
  const {report,amount,packet,buyer,assigned:pair}=proposal;
  const target=pilot.usdtClaimSettlement;
  const fail=message=>{throw Error(message);};
  if(!acceptsReview(proposal,ack))fail("The review type or test terms changed. Reload the case.");
  if(!isAddress(account)||!isAddress(buyer)||!isAddress(report.recipient)||!isHexString(report.coverageId,32)||
     !isHexString(report.purchaseHash,32)||!recommendation(amount,report.loss,parseUnits(report.loss,6))||
     pair.length!==2||assigned({recipient:report.recipient,buyer}).length!==2||
     !assigned({recipient:report.recipient,buyer}).every((m,i)=>same(m,pair[i]))||
     same(account,buyer)||same(account,report.recipient)||!pair.some(m=>same(m,account)))
    fail("This wallet cannot approve this claim.");
  const args=handoff(report,amount);
  // Monitor views contain the original incident commitment, not the private narrative.
  if(!isHexString(packet?.incidentHash,32))fail("Missing incident commitment.");
  args.incidentHash=packet.incidentHash;
  if(!Object.entries(args).every(([key,v])=>packet[key]===v))fail("The claim details changed. Reload the case.");
  const rpc=(method,params=[])=>provider.request({method,params});
  const check=async()=>{
    const [chain,accounts]=await Promise.all([rpc("eth_chainId"),rpc("eth_accounts")]);
    if(Number(chain)!==97||!same(accounts?.[0],account))fail("Select your monitor wallet on BSC Testnet.");
  };
  await check();
  const raw=await rpc("eth_call",[{to:pilot.purchaseCoverageRegistry,
    data:registryABI.encodeFunctionData("receipts",[args.coverageId])},"latest"]);
  const receipt=registryABI.decodeFunctionResult("receipts",raw);
  if(!same(receipt.purchaser,buyer)||!same(receipt.recipient,args.recipient)||receipt.paymentToken!==pilot.testUSDC||
    !receipt.timestamp||receipt.timestamp>BigInt(args.incidentTime)||BigInt(args.incidentTime)>receipt.timestamp+BigInt(windowSeconds)||
    receipt.purchasePayment!==receipt.grossPayment-receipt.premiumPayment||parseUnits(report.loss,6)>receipt.purchasePayment)
    fail("The purchase registry does not match the proposed claim.");
  const call=async(name,params=[],to=target)=>{
    const result=await rpc("eth_call",[{to,data:settlementABI.encodeFunctionData(name,params)},"latest"]);
    return settlementABI.decodeFunctionResult(name,result);
  };
  const id=args.claimId;
  const [[authorized],[used],[paused],[prior],[token],[registry],[payment],state,[cash],...votes]=await Promise.all([
    call("isMonitor",[account]),call("usedCoverage",[args.coverageId]),call("paused"),call("hasAttested",[id,account]),
    call("payoutToken"),call("purchaseRegistry"),call("paymentToken"),call("claims",[id]),
    call("balanceOf",[target],pilot.testUsdt),...monitors.map(m=>call("hasAttested",[id,m]))
  ]);
  if(!authorized||used||paused||prior||state.paid||token!==pilot.testUsdt||registry!==pilot.purchaseCoverageRegistry||payment!==pilot.testUSDC||
     cash<BigInt(args.amount))fail("Approval unavailable. Check the monitor, payout balance and settlement status.");
  const count=Number(state.approvals);
  if(count!==proposal.approvals||count>1||votes.filter(v=>v[0]).length!==count||
     votes.some(([v],i)=>v&&!pair.some(m=>same(m,monitors[i])))||
     (count&&(state.coverageId!==args.coverageId||state.incidentHash!==args.incidentHash||!same(state.recipient,args.recipient)||
     state.amount!==BigInt(args.amount)||state.incidentTime!==BigInt(args.incidentTime))))fail("Another approval or different terms were found. Refresh the case.");
  const tx={from:account,to:target,value:"0x0",data:settlementABI.encodeFunctionData("attestClaim",
    [id,args.coverageId,args.recipient,args.amount,args.incidentHash,args.incidentTime])};
  await rpc("eth_call",[tx,"latest"]);
  await check();
  return tx;
}
