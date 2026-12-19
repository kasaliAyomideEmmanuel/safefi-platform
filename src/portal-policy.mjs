import { getAddress, isAddress, ZeroAddress } from "ethers";
import { challengeTTL, sessionTTL } from "./admin-policy.mjs";
import { walletView } from "./claim-index.mjs";
import { same } from "./claim-request.mjs";

export function portalIdentity(wallet,token) {
  if (![wallet,token].every(address=>isAddress(address)&&getAddress(address)!==ZeroAddress)) return null;
  return {wallet:getAddress(wallet),token:getAddress(token)};
}

export function portalMessage(origin,project,nonce,issued) {
  return [
    new URL(origin).host+" wants you to sign in with your Ethereum account:",project.wallet,"",
    "View your SafeFi partner application and testnet activity for "+sessionTTL/60+" minutes. Read only. No token approvals or transfers.",
    "Project contract: "+project.token,
    "URI: "+origin+"/#partner/dashboard","Version: 1","Chain ID: 97","Nonce: "+nonce,
    "Issued At: "+new Date(issued*1000).toISOString(),
    "Expiration Time: "+new Date((issued+challengeTTL)*1000).toISOString(),
  ].join("\n");
}

// BSC Testnet settlement uses six decimals on both mock tokens. A receipt
// can be settled once, even if multiple claim IDs have been attested.
export function projectActivity(rows,token,time) {
  if(!isAddress(token)||getAddress(token)===ZeroAddress) return null;
  if(!Number.isSafeInteger(time)||time<=0) throw Error("Missing block time");
  const view=walletView(rows.filter(row=>same(row.partner,token)),null,time);
  const cap=100_000_000n; // Deployed pilot maxPayoutPerClaim
  const open=view.entries.filter(row=>row.status==="none"||row.status==="pending");
  const exposure=open.reduce((total,row)=>{
    const net=row.gross-row.premium;
    if(net<0n)throw Error("Invalid purchase");
    return total+(net<cap?net:cap);
  },0n);
  return {...view,open:open.length,exposure,pending:open.filter(row=>row.status==="pending").length};
}
