import {Interface, keccak256, formatUnits, parseUnits} from "ethers";
import {pilot} from "./claim-index.mjs";
import {premiumPool} from "./safefi-pilot.mjs";

export const legacyBridge="0x88Ba5e5bb28d70CE70d9c61Bf55B89aAC2fD11A3";
const legacyHash="0x6b1f8bcc0fd2e0dbb8ff13edfb8af67dcb32dc7d7ea6db79c2b986e9039ac359";
export const claimBridge="0xF077e99022654554e6846F4333095e59E2305e3D";
export const bridgeHash="0x8e1898214061a37f355fbe190423af0cc32546a1dc5e08769adc75b9c9fd11d1";
export const bridgePurchase="0x91b26841b2b7ce9374ef4479734909c5140550b88e0213ec7f1a5f118ee744a9";
export const bridgeABI=new Interface([
  ...["claimEngine","sfiContract","pool","router","settlement","registry","payment","payout"].map(key=>"function "+key+"() view returns(address)"),
  "function balanceOf(address) view returns(uint256)","function totalReimbursed() view returns(uint256)",
  "function previousBridge() view returns(address)","function openingReimbursed() view returns(uint256)",
  "function paused() view returns(bool)","function usedReceipt(bytes32) view returns(bool)",
  "function reimbursed(bytes32) view returns(bool)","function catastrophicModeActive() view returns(bool)"
]);
const amount=n=>formatUnits(n,6).replace(/\.0$/,"");
const valid=ok=>{if(!ok)throw Error("Inconsistent claim funding data")};

// Always read at the same finalized block as the parent pool or claim view.
// Never infer a replenishment from a payout, a token balance or an address alone.
async function reader(rpc,block,target=claimBridge){
  valid(Number.isSafeInteger(block)&&block>0);
  const at="0x"+block.toString(16);
  const [chain,code]=await Promise.all([rpc("eth_chainId"),rpc("eth_getCode",[target,at])]);
  valid(Number(chain)===97);
  if(code==="0x")return null;
  valid(keccak256(code)===(target===claimBridge?bridgeHash:legacyHash));
  return async(name,to=target,...args)=>{
    const data=bridgeABI.encodeFunctionData(name,args);
    const result=await rpc("eth_call",[{to,data},at]);
    return bridgeABI.decodeFunctionResult(name,result)[0];
  };
}
export async function readClaimFunding(rpc,block,current){
  const get=await reader(rpc,block);
  if(!get)return {status:"offline"};
  const [engine,receiver,pool,router,settlement,registry,payment,payout]=await Promise.all([
    get("claimEngine",premiumPool),get("sfiContract",premiumPool),get("pool"),get("router"),
    get("settlement"),get("registry"),get("payment"),get("payout")
  ]);
  valid(pool===premiumPool && router===pilot.protectedPurchaseRouter && settlement===pilot.usdtClaimSettlement &&
    registry===pilot.purchaseCoverageRegistry && payment===pilot.testUSDC && payout===pilot.testUsdt);
  if(engine!==claimBridge||receiver!==claimBridge)return {status:"disconnected"};
  const [paused,emergency,repaid,locked,inventory,cash]=await Promise.all([
    get("paused",settlement),get("catastrophicModeActive",pool),get("totalReimbursed"),
    get("balanceOf",payment,claimBridge),get("balanceOf",payout,claimBridge),get("balanceOf",payout,settlement)
  ]);
  const [prior,opening,previousTotal,priorLocked]=await Promise.all([
    get("previousBridge"),get("openingReimbursed"),get("totalReimbursed",legacyBridge),get("balanceOf",payment,legacyBridge)
  ]);
  valid(prior===legacyBridge);
  return summarizeFunding(current,{paused,emergency,repaid,locked,inventory,cash,opening,previousTotal,priorLocked});
}

export function summarizeFunding(current,{paused,emergency,repaid,locked,inventory,cash,opening=0n,previousTotal=0n,priorLocked=0n}){
  valid(previousTotal===opening && priorLocked>=opening && repaid>=opening &&
    locked>=repaid-opening && repaid===parseUnits(current.claims,6));
  const reserve=parseUnits(current.protection,6);
  const limit=inventory<reserve?inventory:reserve;
  return {status:paused||emergency?"paused":limit===0n?"empty":"connected",repaid:amount(repaid),
    available:amount(paused||emergency?0n:limit),cash:amount(cash),inventory:amount(inventory)};
}

export async function readClaimReplenishment(rpc,block,receipt,claim,settlement=pilot.usdtClaimSettlement){
  valid([pilot.legacySettlement,pilot.usdtClaimSettlement].includes(settlement));
  const target=settlement===pilot.legacySettlement?legacyBridge:claimBridge;
  const get=await reader(rpc,block,target);
  if(!get)return false;
  const [paid,used]=await Promise.all([get("reimbursed",target,claim),get("usedReceipt",target,receipt)]);
  valid(paid===used);
  return paid;
}
