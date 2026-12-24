import { checkPoolRoute } from "./safefi-pilot.mjs";
import { Interface, ZeroAddress } from "ethers";
import { pilot, rpcClient, logEndpoint } from "./claim-index.mjs";
import { canIssue } from "./partner-policy.mjs";
import { same } from "./claim-request.mjs";
import { guardian } from "./admin-policy.mjs";

export const partnerService="/.netlify/functions/partners";
export const routerABI=new Interface([
  "function owner() view returns(address)",
  "function paused() view returns(bool)",
  "function integrations(address) view returns(address,address,uint256,bool)",
  "function getPath(address) view returns(address[])",
  "function setIntegration(address,address,address,uint256,address[],bool)",
]);

export async function directory(token) {
  const res=await fetch(partnerService+(token?"?token="+encodeURIComponent(token):""),{cache:"no-store",signal:AbortSignal.timeout(12000)});
  if(!res.ok) throw Error("Cannot load the verification register.");
  const result=await res.json();
  if(!token && !Array.isArray(result.entries)) throw Error("Register unavailable.");
  if(token && !(result.entry===null || same(result.entry?.token,token))) throw Error("Unexpected partner record.");
  return token?result.entry:result.entries;
}
export async function readRoute(token,rpc=rpcClient(logEndpoint)) {
  if(Number(await rpc("eth_chainId"))!==97) throw Error("Switch to BSC Testnet.");
  const block=await rpc("eth_blockNumber");
  const call=async(name,args=[])=>{
    const data=routerABI.encodeFunctionData(name,args);
    const raw=await rpc("eth_call",[{to:pilot.protectedPurchaseRouter,data},block]);
    return routerABI.decodeFunctionResult(name,raw);
  };
  const [[payment,dex,rate,enabled],[paused],[owner],[path]]=await Promise.all([
    call("integrations",[token]),call("paused"),call("owner"),call("getPath",[token])
  ]);
  return {token,payment,dex,rate,enabled,paused,owner,path:[...path],block:Number(block),configured:payment!==ZeroAddress};
}
export function routeRestriction(record,route) {
  if(record && !canIssue(record)) return "New website purchases are blocked for this project.";
  if(!route?.enabled || route.paused) return "The BSC Testnet purchase route is unavailable.";
  return "";
}
export function pilotRestriction(record,route){
  const block=routeRestriction(record,route);
  if(block) return block;
  if(!same(route.token,pilot.partnerToken) || !same(route.payment,pilot.testUSDC) || route.rate!==1000n ||
    !same(route.dex,"0xe81cfF4480b0Fc836962979fbb03B4e7e3529d3F") || route.path.length!==2 ||
    !same(route.path[0],route.payment) || !same(route.path[1],route.token)) return "The pilot route has changed. Purchases are on hold.";
  return "";
}
export async function checkPilot(){
  try {
    const [record,route]=await Promise.all([directory(pilot.partnerToken),readRoute(pilot.partnerToken)]);
    const restriction=pilotRestriction(record,route);
    if(restriction)return restriction;
    await checkPoolRoute(rpcClient(logEndpoint),"0x"+route.block.toString(16));
    return "";
  } catch { return "Partner status could not be verified. Retry before purchasing."; }
}
export function disableData(route) {
  if(!route.enabled || !same(route.owner,guardian) || !route.configured ||
      route.path.length<2 || !same(route.path[0],route.payment) || !same(route.path.at(-1),route.token))
    throw Error("Cannot verify this route and its owner.");
  return routerABI.encodeFunctionData("setIntegration",[route.token,route.payment,route.dex,route.rate,route.path,false]);
}
export async function disableIntegration(provider,token) {
  if(!provider) throw Error("Open the guardian wallet first.");
  const rpc=(method,params=[])=>provider.request({method,params});
  const [route,record]=await Promise.all([readRoute(token,rpc),directory(token)]);
  if(!record || canIssue(record) || !["suspended","approved"].includes(record.status) || !same((await rpc("eth_accounts"))?.[0],guardian) || Number(await rpc("eth_chainId"))!==97)
    throw Error("Confirm suspension and the BSC Testnet guardian account first.");
  const tx={to:pilot.protectedPurchaseRouter,from:guardian,data:disableData(route)};
  await rpc("eth_call",[tx,"latest"]);
  return rpc("eth_sendTransaction",[tx]);
}
