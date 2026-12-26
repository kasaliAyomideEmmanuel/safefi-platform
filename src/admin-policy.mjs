import { formatUnits, id, isHexString, parseUnits } from "ethers";
import { pilot } from "./claim-index.mjs";

// BSC 97 settlement.guardian(), fixed at deployment. A monitor role alone
// never grants access to incident descriptions or reviewer notes.
export const guardian="0xdB591b2982591e1e9e5aF09734BA4352b504b8AA";
export const statuses={received:"Received",review:"In review",evidence:"Needs evidence",ready:"Ready for monitors",closed:"Closed",paid:"Paid"};
export const moves={
  received:["review"],review:["evidence","ready","closed"],evidence:["review","closed"],ready:["review","closed"],closed:["review"]
};
export const challengeTTL=180, sessionTTL=900;

// Only use rows from the finalized, contract-checked index. A review decision,
// vote count or submitted transaction alone is never evidence of settlement.
export function paymentFor(summary,row,block){
  if(!row || summary.coverageId!==row.id || summary.purchaseHash!==row.purchase.hash ||
    summary.recipient.toLowerCase()!==row.recipient.toLowerCase() || !Number.isSafeInteger(block) || block<row.purchase.block)
    throw Error("Receipt mismatch");
  const p=row.payout;
  if(!p)return null;
  const votes=row.claims.find(c=>c.id===p.claimId&&c.settlement===p.settlement)?.approvals;
  if(![pilot.legacySettlement,pilot.usdtClaimSettlement].includes(p.settlement) ||
    !isHexString(p.hash,32)||!isHexString(p.claimId,32)||votes?.length!==2||votes[1].hash!==p.hash||
    typeof p.amount!=="bigint"||p.amount<=0n||!Number.isSafeInteger(p.time)||p.time<row.purchase.time||
    !Number.isSafeInteger(p.block)||p.block>block||p.block<row.purchase.block) throw Error("Invalid payout");
  return {hash:p.hash,amount:String(p.amount),time:p.time,block:p.block,settlement:p.settlement};
}

export function withPayment(summary,payout){
  if(!payout || summary.payout)return summary;
  const paid={...summary,status:"paid",payout};
  if(summary.update)paid.update=paymentUpdate(payout);
  return paid;
}

export function paymentUpdate(payout){
  const amount=formatUnits(payout.amount,6).replace(/\.0$/,"");
  return {status:"paid",at:new Date(payout.time*1000).toISOString(),text:amount+" TestUSDT paid on BSC Testnet. This receipt has been used."};
}

// An older list response or brief RPC outage must never reopen a finalized case.
export function mergePayments(rows,previous){
  const paid=new Map(previous?.filter(r=>r.payout).map(r=>[r.coverageId,r]));
  return rows.map(row=>{
    const prior=paid.get(row.coverageId);
    return prior && prior.purchaseHash===row.purchaseHash ? withPayment(row,prior.payout) : row;
  });
}
export function signInMessage(origin,address,nonce,issued) {
  return [
    new URL(origin).host+" wants you to sign in with your Ethereum account:",address,"",
    "Review private claims and manage testnet partner applications and public badges for 15 minutes. No transfers or payouts.","",
    "URI: "+origin+"/#admin","Version: 1","Chain ID: 97","Nonce: "+nonce,
    "Issued At: "+new Date(issued*1000).toISOString(),
    "Expiration Time: "+new Date((issued+challengeTTL)*1000).toISOString(),
  ].join("\n");
}

export function recommendation(input,loss,net) {
  if(typeof input!=="string" || !/^(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/.test(input)) return null;
  const units=parseUnits(input,6);
  // Immutable pilot cap is 100 TestUSDT. Limit proposals to reported loss too.
  if(units<=0n || units>100000000n || units>parseUnits(loss,6) || units>net) return null;
  return formatUnits(units,6);
}

export function handoff(report,amount) {
  return {
    network:"BSC Testnet",chainId:97,contract:pilot.usdtClaimSettlement,
    claimId:id("SafeFi mock-USDT pilot:"+report.coverageId),
    coverageId:report.coverageId,recipient:report.recipient,
    amount:parseUnits(amount,6).toString(),incidentHash:id(JSON.stringify(report)),incidentTime:report.incidentTime
  };
}
