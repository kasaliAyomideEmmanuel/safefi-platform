import { formatUnits, id, parseUnits } from "ethers";
import { pilot } from "./claim-index.mjs";

// BSC 97 settlement.guardian(), fixed at deployment. A monitor role alone
// never grants access to incident descriptions or reviewer notes.
export const guardian="0xdB591b2982591e1e9e5aF09734BA4352b504b8AA";
export const statuses={received:"Received",review:"In review",evidence:"Needs evidence",ready:"Ready for monitors",closed:"Closed"};
export const moves={
  received:["review"],review:["evidence","ready","closed"],evidence:["review","closed"],ready:["review","closed"],closed:["review"]
};
export const challengeTTL=180, sessionTTL=900;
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
