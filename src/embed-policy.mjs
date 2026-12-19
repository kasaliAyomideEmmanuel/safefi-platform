import { getAddress, isHexString, Interface, ZeroAddress } from "ethers";
import { contracts, interfaces, calculateQuote, partnerOffer } from "./safefi-pilot.mjs";
import { canIssue } from "./partner-policy.mjs";
import { directory, readRoute, pilotRestriction } from "./partner-route.mjs";
import { rpcClient, logEndpoint } from "./claim-index.mjs";

export const site="https://safefi.net";
export const embeds={
  protection:{label:"Protection widget",width:380,height:442},
  badge:{label:"Verification badge",width:330,height:106}
};
export function tokenAddress(value){
  if(!/^0x[0-9a-fA-F]{40}$/.test(value))return null;
  try{const addr=getAddress(value);return addr===ZeroAddress?null:addr;}catch{return null;}
}
export function frameConfig(path,query){
  const type=/^\/embed\/v1\/(badge|protection)$/.exec(path)?.[1];
  const params=new URLSearchParams(query);
  const token=tokenAddress(params.get("token"));
  const theme=params.get("theme")??"dark";
  if(!token||!type||!["light","dark"].includes(theme)||params.getAll("token").length!==1||
    params.getAll("theme").length>1||[...params.keys()].some(k=>!["token","theme"].includes(k)))return null;
  return {type,token,theme};
}

export function embedCode(type,address,theme){
  const token=tokenAddress(address);
  if(!token||!Object.hasOwn(embeds,type)||!["dark","light"].includes(theme))return null;
  const {width,height,label}=embeds[type];
  const path="/embed/v1/"+type+"?token="+token+"&theme="+theme;
  const title="SafeFi "+label+" on BSC Testnet";
  // ES modules load from the frame's own SafeFi origin. Partner pages stay cross-origin.
  const sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox";
  const html=[
    '<iframe title="'+title+'"',
    '  src="'+site+path.replace("&","&amp;")+'"',
    '  width="'+width+'" height="'+height+'" style="border:0;max-width:100%;display:block"',
    '  sandbox="'+sandbox+'"',
    '  referrerpolicy="no-referrer" loading="lazy"></iframe>'
  ].join("\n");
  return {path,title,width,height,html,sandbox};
}

// A missing listing is permitted only for the explicitly labelled mock demonstration.
export function listing(token,record){
  if(!tokenAddress(token))throw Error("Invalid token");
  const demo=token===contracts.partner;
  if(record===null)return demo?{label:"Mock pilot",tone:"neutral",pilot:true}:
    {label:"Unlisted",tone:"neutral",reason:"No published partner review for this token."};
  if(record?.chain!==97||tokenAddress(record.token)!==token||!["approved","suspended"].includes(record.status)||
      !["green","blue","yellow","red"].includes(record.rating)||!(/^[A-Za-z0-9.-]{1,14}$/).test(record.symbol)||
      typeof record.website!=="string"||!record.website.startsWith("https://"))throw Error("Invalid partner record");
  const identity={symbol:record.symbol,domain:new URL(record.website).hostname};
  if(!canIssue(record)){
    const blocked=record.status==="suspended"||record.rating==="red";
    return {...identity,label:blocked?"Suspended":"Restricted",tone:blocked?"red":"yellow",
      reason:"New purchases are blocked. You can still check an existing receipt."};
  }
  return {...identity,label:record.rating==="green"?"Verified":"Enhanced monitoring",tone:record.rating,
    pilot:demo,eligible:true};
}

export async function embedStatus(config,lookup=directory,rpc=rpcClient(logEndpoint)){
  const {token,type}=config;
  const entry=await lookup(token);
  const status=listing(token,entry);
  if(type!=="protection"||(!status.pilot&&!status.eligible))return status;
  try{
    const route=await readRoute(token,rpc);
    if(!status.pilot){
      if(!route.enabled||route.paused)return {...status,reason:"Testnet checkout is not active for this token."};
      return {...status,...await partnerOffer(entry,route,rpc)};
    }
    const reason=pilotRestriction(entry,route);
    if(reason)return {...status,reason};
    const read=async(target,abi,name,args=[])=>{
      const iface=new Interface(abi);
      const raw=await rpc("eth_call",[{to:target,data:iface.encodeFunctionData(name,args)},"0x"+route.block.toString(16)]);
      return iface.decodeFunctionResult(name,raw)[0];
    };
    const [bps,liquidity,registry]=await Promise.all([
      read(contracts.dex,interfaces.dex,"executionBPS"),
      read(token,interfaces.payment,"balanceOf",[contracts.dex]),
      read(contracts.router,interfaces.router,"coverageRegistry")
    ]);
    if(registry!==contracts.registry||!bps||!liquidity)throw Error();
    return {...status,bps,liquidity,block:route.block,token,dex:contracts.dex,decimals:6};
  }catch{return {...status,reason:"Checkout unavailable. Check the test route and inventory."};}
}

export function purchaseLink(token,input,status){
  if(status.reason||!status.bps||!status.liquidity)return {};
  if(token===contracts.partner?!status.pilot:(!status.eligible||status.token!==token||!status.dex))return {};
  try{
    const quote=calculateQuote(input,status.bps,status.decimals);
    if(quote.expected>status.liquidity)return {error:"Amount exceeds test inventory."};
    return {quote,url:site+"/#buy/"+token+"/"+input};
  }catch{return {error:"Use 0.001 or more, with up to 6 decimals."};}
}
export function checkoutRoute(hash){
  const m=/^#buy\/(0x[a-fA-F0-9]{40})(?:\/([0-9.]{1,16}))?$/.exec(hash);
  const token=tokenAddress(m?.[1]);
  if(!token)return null;
  const amount=m[2]||"10";
  try{calculateQuote(amount,10000n);return {token,amount};}catch{return null;}
}
export function checkoutAmount(hash){
  const parsed=checkoutRoute(hash);
  return parsed?.token===contracts.partner?parsed.amount:null;
}
export function receiptMatches(r,token,key){
  return isHexString(key,32)&&r?.version===1&&r.chainId===97&&r.registry===contracts.registry&&
    r.settlement===contracts.settlement&&r.paymentToken===contracts.payment&&r.partnerToken===token&&
    isHexString(r.coverageId,32)&&isHexString(r.transactionHash,32)&&
    [r.coverageId,r.transactionHash].includes(key.toLowerCase())&&["open","pending","paid","expired"].includes(r.status);
}
