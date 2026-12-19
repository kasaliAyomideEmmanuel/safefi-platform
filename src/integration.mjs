import { AbiCoder, Interface, ZeroAddress, ZeroHash, getAddress, isHexString, parseUnits } from "ethers";
import { contracts, partnerAddress, requireListing, checkTeam, checkExchange, readAt, teamRegistry } from "./safefi-pilot.mjs";
import { readRoute, directory, routerABI } from "./partner-route.mjs";
import { rpcClient,logEndpoint } from "./claim-index.mjs";
import { guardian } from "./admin-policy.mjs";
import { creationCode } from "./test-exchange-code.mjs";

const setupABI=new Interface([
  "function registerTeam(address,string,address[],bytes32,bytes32)",
  "function signTAD(address,bytes32)", "function verifyKYC(address)",
  "function owner() view returns(address)", "function walletToProject(address) view returns(address)",
  "function transfer(address,uint256) returns(bool)"
]);
const need=(condition,message)=>{if(!condition)throw Error(message);};
const ownerActions=["register","verify","deploy","stage","activate"];
export async function setupState(data,rpc=rpcClient(logEndpoint),lookup=directory){
  const token=partnerAddress(data.token);
  const entry=await lookup(token);
  requireListing(entry,token);
  need(entry.name===data.name&&entry.symbol===data.symbol,"Project changed. Refresh this application.");
  const route=await readRoute(token,rpc),block="0x"+route.block.toString(16);
  const [team,decimals]=await Promise.all([checkTeam(token,rpc,block),readAt(rpc,block)(token,"decimals")]);
  need(decimals<=18n,"Use an ERC-20 test token with 0–18 decimals.");
  const {record}=team;
  if(record.status!==0n)need(record.teamWallets.includes(data.wallet)&&record.projectContract===token,"The applicant must be a registered team wallet.");
  let exchange;
  if(route.configured){
    need(route.payment===contracts.payment&&route.path.length===2&&route.path[0]===route.payment&&
      route.path[1]===token&&route.rate===1000n,"An incompatible route already exists. Contact SafeFi.");
    exchange=await checkExchange(token,route.dex,rpc,block);
  }
  let step="ready";
  if(record.status===0n)step="register";
  else if(record.status>2n)step="blocked";
  else if(!record.signedAt)step="sign";
  else if(!record.kycVerified)step="verify";
  else if(!team.active)step="blocked";
  else if(!exchange)step="deploy";
  else if(!exchange.liquidity)step="fund";
  else if(route.paused)step="paused";
  else if(!route.enabled)step="activate";
  return {route,step,entry,decimals:Number(decimals),record,exchange};
}

export const walletRPC=provider=>(method,params=[])=>provider.request({method,params});
export async function assertAccount(rpc,account){
  need(Number(await rpc("eth_chainId"))===97,"Select BSC Testnet (97).");
  const [current]=await rpc("eth_accounts");
  need(current&&getAddress(current)===account,"Select the correct testnet wallet.");
}
const digest=x=>isHexString(x,32)&&x!==ZeroHash;
export async function setupTransaction(action,data,values,rpc,lookup=directory){
  const owner=ownerActions.includes(action),from=owner?guardian:data.wallet,token=partnerAddress(data.token);
  await assertAccount(rpc,from);
  const {step,record,route,exchange,decimals}=await setupState(data,rpc,lookup);
  need(step===(action==="stage"?"deploy":action)||(action==="fund"&&["ready","activate"].includes(step)),"Setup changed. Refresh and review it.");
  const block="0x"+route.block.toString(16);
  const call=async(method,...args)=>{
    const raw=await rpc("eth_call",[{to:teamRegistry,data:setupABI.encodeFunctionData(method,args)},block]);
    return setupABI.decodeFunctionResult(method,raw)[0];
  };
  if(owner)need(route.owner===guardian && await call("owner")===guardian,"Unexpected contract owner.");
  const tx=(to,method,args)=>({from,to,data:setupABI.encodeFunctionData(method,args)});
  switch(action){
    case "register":
      need(digest(values.identity)&&digest(values.declaration)&&values.identity!==values.declaration,"Use two distinct document digests.");
      need(await call("walletToProject",data.wallet)===ZeroAddress,"The applicant wallet is already registered to a project.");
      return tx(teamRegistry,"registerTeam",[token,data.name,[data.wallet],values.identity,values.declaration]);
    case "sign":
      need(digest(values.declaration)&&record.tadContentHash===values.declaration&&
        await call("walletToProject",from)===token,"Declaration or team wallet mismatch.");
      return tx(teamRegistry,"signTAD",[token,values.declaration]);
    case "verify":
      need(record.signingWallet===data.wallet&&record.signedAt>0n,"Check the applicant’s declaration signature.");
      return tx(teamRegistry,"verifyKYC",[token]);
    case "deploy":
      return {from,data:creationCode+AbiCoder.defaultAbiCoder().encode(["address","address","address"],
        [contracts.router,contracts.payment,token]).slice(2)};
    case "stage":
    case "activate":{
      const dex=getAddress(values.dex);
      if(action==="stage")await checkExchange(token,dex,rpc,block);
      else need(exchange?.liquidity>0n&&dex===route.dex&&!route.paused,"Check exchange inventory and status.");
      return {from,to:contracts.router,data:routerABI.encodeFunctionData("setIntegration",
        [token,contracts.payment,dex,1000n,[contracts.payment,token],action==="activate"])};
    }
    case "fund":{
      need(route.dex===getAddress(values.dex)&&values.decimals===decimals,"Exchange changed. Refresh before sending.");
      need(/^(0|[1-9]\d{0,15})(\.\d{1,18})?$/.test(values.amount),"Enter a test token amount.");
      const quantity=parseUnits(values.amount,decimals);
      need(quantity>0n&&quantity<=await readAt(rpc,block)(token,"balanceOf",from),"Check test token balance and amount.");
      return tx(token,"transfer",[route.dex,quantity]);
    }
    default: throw Error("Unknown setup step.");
  }
}

export async function sendSetup(action,data,values,provider,submitted,lookup=directory){
  need(values.confirmed===true,"Review this step first.");
  const rpc=walletRPC(provider),tx=await setupTransaction(action,data,values,rpc,lookup);
  const simulated=await rpc("eth_call",[tx,"latest"]);
  if(action==="fund")need(setupABI.decodeFunctionResult("transfer",simulated)[0],"Transfer simulation failed.");
  requireListing(await lookup(data.token),data.token);
  await assertAccount(rpc,tx.from);
  const hash=await rpc("eth_sendTransaction",[tx]);
  submitted(hash);
  return waitForTestnet(rpc,hash);
}
export async function waitForTestnet(rpc,hash){
  for(let n=0;n<50;n++){
    need(Number(await rpc("eth_chainId"))===97,"Network changed. Check the transaction on BscScan.");
    const result=await rpc("eth_getTransactionReceipt",[hash]);
    if(result){
      need(result.transactionHash.toLowerCase()===hash.toLowerCase()&&BigInt(result.status)===1n,"Transaction reverted. Refresh before retrying.");
      return result;
    }
    await new Promise(done=>setTimeout(done,2200));
  }
  throw Error("Confirmation pending. Check BscScan before retrying.");
}
