import { Interface, ZeroAddress, formatUnits, parseUnits, getAddress, isHexString } from "ethers";
import { rpcClient, logEndpoint, readEndpoint, pilot } from "./claim-index.mjs";
import { premiumPool } from "./safefi-pilot.mjs";
import {readClaimFunding} from "./claim-funding.mjs";
import seed from "./pool-checkpoint.json" with { type: "json" };

// This immutable deployment used a single inflow counter. Never apply its
// checkpoint to another pool. Later versions expose both counters directly.
export const legacyPool = "0x31E78650D330A51f4979a22b6d11d696EAD65A65";
export const poolCheckpoint = seed;
export const poolAbi = new Interface([
  "event PremiumReceived(address indexed adapter,address indexed projectContract,uint256 totalAmount,uint256 toProtection,uint256 toOperational,uint256 toYield,uint256 toEcosystem,uint256 toRecovery)",
  "function getPoolBalances() view returns(uint256,uint256,uint256,uint256,uint256)",
  "function getPoolAccounting() view returns(uint256,uint256,uint256)",
  "function totalPremiumsReceivedUSD() view returns(uint256)",
  "function totalClaimsPaidUSD() view returns(uint256)",
  "function balanceOf(address) view returns(uint256)",
  "function USDC() view returns(address)",
]);
const topic = poolAbi.getEvent("PremiumReceived").topicHash;
const hex = n => "0x" + n.toString(16);
const amount = n => formatUnits(n, 6).replace(/\.0$/, "");
const valid = (ok, why) => { if (!ok) throw Error(why); };

export function splitInflows(snapshot) {
  const seen = new Set();
  let premiums = 0n, deposits = 0n;
  for (const log of snapshot.logs) {
    const position = log.transactionHash + ":" + Number(log.logIndex);
    valid(!log.removed && getAddress(log.address) === legacyPool && log.topics[0] === topic &&
      isHexString(log.transactionHash,32) && Number.isSafeInteger(Number(log.logIndex)) &&
      Number(log.blockNumber) > 0 && Number(log.blockNumber) <= snapshot.block &&
      !seen.has(position), "Invalid pool history");
    seen.add(position);
    const [,project,n,p,o,y,e,r] = poolAbi.decodeEventLog("PremiumReceived",log.data,log.topics);
    valid(n > 0n && p+o+y+e+r === n, "Invalid inflow");
    // depositFoundingReserve sends 100% to protection. A zero project alone
    // is insufficient because the adapter is allowed to use that address.
    if (project === ZeroAddress && p === n) deposits += n;
    else {
      valid(p === n*60n/100n && o === n*15n/100n && y === n/10n && e === y, "Unknown premium split");
      premiums += n;
    }
  }
  return {premiums,deposits};
}

async function extend(snapshot, head, combined, rpc) {
  valid(Number.isSafeInteger(snapshot.block) && snapshot.block >= seed.block &&
    snapshot.block <= Number(head.number) && isHexString(snapshot.hash,32), "Stale pool history");
  const anchor = await rpc("eth_getBlockByNumber",[hex(snapshot.block),false]);
  valid(anchor.hash === snapshot.hash, "Pool checkpoint changed");
  const previous = splitInflows(snapshot);
  const sum = previous.premiums + previous.deposits;
  valid(sum <= combined, "Inflow counter decreased");
  const next = {block:Number(head.number),hash:head.hash,logs:[...snapshot.logs]};
  // The old counter only increases. If it is unchanged, the history is
  // complete even after long periods without deposits or purchases.
  if (sum === combined) return {...previous,snapshot:next};
  valid(next.block - snapshot.block <= 90000, "Pool history needs backfill");
  for (let from=snapshot.block+1; from<=next.block; from+=9000) {
    const to = Math.min(from+8999,next.block);
    const events = await rpc("eth_getLogs",[{address:legacyPool,topics:[topic],fromBlock:hex(from),toBlock:hex(to)}]);
    for (const log of events) {
      valid(Number(log.blockNumber)>=from && Number(log.blockNumber)<=to && !log.removed, "Unexpected event");
      const {address,blockNumber,logIndex,transactionHash,topics,data} = log;
      next.logs.push({address,blockNumber,logIndex,transactionHash,topics,data});
    }
  }
  const totals = splitInflows(next);
  valid(totals.premiums + totals.deposits === combined, "Incomplete pool history");
  return {...totals,snapshot:next};
}

export async function readPool(rpc, snapshot=seed, address=legacyPool) {
  const pool = getAddress(address);
  const legacy = pool === legacyPool;
  const [chain,head] = await Promise.all([rpc("eth_chainId"),rpc("eth_getBlockByNumber",["finalized",false])]);
  const block = Number(head.number);
  valid(Number(chain) === 97 && Number.isSafeInteger(block) && block>0 && isHexString(head.hash,32), "Invalid testnet block");
  async function call(name,to=pool,args=[]) {
    const data = poolAbi.encodeFunctionData(name,args);
    const result = await rpc("eth_call",[{to,data},hex(block)]);
    return poolAbi.decodeFunctionResult(name,result);
  }
  const [ledgers,[claims],[balance],[token],totals] = await Promise.all([
    call("getPoolBalances"),call("totalClaimsPaidUSD"),call("balanceOf",pilot.testUSDC,[pool]),
    call("USDC"),call(legacy ? "totalPremiumsReceivedUSD" : "getPoolAccounting")
  ]);
  valid(token === pilot.testUSDC, "Unexpected pool token");
  const [protection,operational,vault,ecosystem,recovery] = ledgers.map(amount);
  const data = {block,legacy,protection,operational,yield:vault,ecosystem,recovery,
    balance:amount(balance),claims:amount(claims),ledger:amount(ledgers.reduce((a,b)=>a+b,0n))};
  let [premiums,deposits,cash] = totals;
  let next;
  if (legacy) {
    try {
      ({premiums,deposits,snapshot:next} = await extend(snapshot,head,totals[0],rpc));
    } catch (error) {
      // Never substitute the mixed counter or a cached split for missing data.
      return {data,historyError:error};
    }
  } else valid(cash === balance, "Pool token balance mismatch");
  data.premiums = amount(premiums);
  data.deposits = amount(deposits);
  data.other = amount(balance + claims - premiums - deposits);
  return {data,snapshot:next};
}

// Keep the legacy sync job pinned to V1. Both pools are read at a single
// finalized block. They have separate balances and different claim permissions.
export async function readBothPools(rpc,snapshot,active=premiumPool) {
  if (active===legacyPool) return readPool(rpc,snapshot,legacyPool);
  const head=await rpc("eth_getBlockByNumber",["finalized",false]);
  const pinned=(method,args)=>method==="eth_getBlockByNumber" && args[0]==="finalized" ? head : rpc(method,args);
  const [first,second]=await Promise.all([readPool(pinned,snapshot,legacyPool),readPool(pinned,null,active)]);
  const old=first.data, current=second.data;
  const data={block:current.block,original:old,current,legacy:false};
  for(const field of ["balance","premiums","deposits","claims","other","ledger","protection","operational","yield","ecosystem","recovery"]){
    if(old[field]!=null && current[field]!=null) data[field]=amount(parseUnits(old[field],6)+parseUnits(current[field],6));
  }
  return {data,historyError:first.historyError};
}

export async function readPublicPoolBalances(provider) {
  const saved = await fetch("/.netlify/functions/pool-snapshot",{signal:AbortSignal.timeout(4000)})
    .then(r => r.ok ? r.json() : null).catch(()=>null);
  const snapshot = saved?.block > seed.block ? saved : seed;
  const clients = [rpcClient(logEndpoint), rpcClient(readEndpoint)];
  if (provider) clients.push((method,params=[])=>provider.request({method,params}));
  let partial;
  for (const rpc of clients) {
    try {
      const {data,historyError} = await readBothPools(rpc,snapshot);
      if (!historyError) {
        if(data.current) data.funding=await readClaimFunding(rpc,data.block,data.current).catch(()=>null);
        return data;
      }
      partial ??= data;
    } catch { /* Try the next independent testnet endpoint. */ }
  }
  if (partial) return partial;
  throw Error("Testnet pool unavailable");
}
