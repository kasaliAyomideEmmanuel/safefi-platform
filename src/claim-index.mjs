import { Interface, getAddress, isHexString, ZeroAddress } from "ethers";
import initial from "./claim-checkpoint.json" with { type: "json" };

// Fixed BSC Testnet pilot. The legacy SFI claim engine and transfer registry use
// different receipt types and are deliberately outside this index.
export const pilot = {
  purchaseCoverageRegistry: "0xD94f046eB08Fe31D4c8189f42febc8461bC44b6a",
  protectedPurchaseRouter: "0x7F5F1752f776E9387D1167064bbF35461FFAeC22",
  legacySettlement: "0xe38444567a4697B766A38F1756820796CE687458",
  usdtClaimSettlement: "0x861Cb2F6Ea3413b6fF10f5867963702DB1991982",
  testUSDC: "0xA6DD768593300d443cEd0f2d57dc534adFCE5EcE",
  testUsdt: "0xC694e7aB3c16616A30778997F17a0d77DEBbCfb7",
  partnerToken: "0x741C99E54FADc1A141E8cAa74c9c00Ecd37340dc",
};
export const checkpoint = initial;
export const abi = new Interface([
  "event PurchaseCoverageRecorded(bytes32 indexed coverageId,address indexed partnerToken,address indexed purchaser,address recipient,address paymentToken,uint256 grossPayment,uint256 premiumPayment,uint256 tokensReceived)",
  "event ClaimAttested(bytes32 indexed claimId,bytes32 indexed coverageId,address indexed monitor,uint8 approvals)",
  "event ClaimPaid(bytes32 indexed claimId,bytes32 indexed coverageId,address indexed recipient,address payoutToken,uint256 amount)",
  "function receiptCount() view returns(uint256)",
  "function usedCoverage(bytes32) view returns(bool)",
  "function claims(bytes32) view returns(bytes32 coverageId,bytes32 incidentHash,address recipient,uint256 amount,uint64 incidentTime,uint8 approvals,bool paid)",
  "function paused() view returns(bool)",
]);
const eventNames = ["PurchaseCoverageRecorded", "ClaimAttested", "ClaimPaid"];
const addresses = [pilot.purchaseCoverageRegistry, pilot.legacySettlement, pilot.usdtClaimSettlement];
const topics = eventNames.map(name => abi.getEvent(name).topicHash);
const hex = n => "0x" + n.toString(16);
const valid = (ok, msg) => { if (!ok) throw new Error(msg); };
const byPosition = (a,b) => Number(a.blockNumber)-Number(b.blockNumber) || Number(a.logIndex)-Number(b.logIndex);

export function groupReceipts(logs) {
  const receipts = new Map();
  const seen = new Set();
  for (const log of [...logs].sort(byPosition)) {
    const index = topics.indexOf(log.topics[0]);
    if (index < 0 || log.removed) continue;
    const source=getAddress(log.address);
    if(index===0 ? source!==pilot.purchaseCoverageRegistry : !addresses.slice(1).includes(source))continue;
    const key = log.transactionHash + ":" + Number(log.logIndex);
    if (seen.has(key)) continue;
    seen.add(key);
    valid(isHexString(log.transactionHash,32) && Number.isSafeInteger(log.time) && log.time > 0, "Invalid event metadata");
    const e = abi.decodeEventLog(eventNames[index],log.data,log.topics);
    const proof = {hash:log.transactionHash, time:log.time, block:Number(log.blockNumber)};
    if (index === 0) {
      valid(!receipts.has(e.coverageId), "Conflicting receipts");
      // The fixed registry authorizes recorders. Keep historical receipts even after suspension.
      valid(e.paymentToken===pilot.testUSDC && e.partnerToken!==ZeroAddress && e.partnerToken!==pilot.testUSDC &&
        e.tokensReceived>0n && e.grossPayment>e.premiumPayment && e.premiumPayment>0n,"Invalid purchase assets");
      receipts.set(e.coverageId, {
        id:e.coverageId, buyer:e.purchaser, recipient:e.recipient, partner:e.partnerToken,
        gross:e.grossPayment, premium:e.premiumPayment, output:e.tokensReceived,
        purchase:proof, claims:[], payout:null, lastBlock:proof.block,
      });
      continue;
    }
    const row = receipts.get(e.coverageId);
    valid(row, "Claim without purchase");
    row.lastBlock = proof.block;
    let claim = row.claims.find(x => x.id === e.claimId && x.settlement===source);
    if (index === 1) {
      if (!claim) {
        claim = {id:e.claimId, settlement:source, approvals:[]};
        row.claims.push(claim);
      }
      valid(source!==pilot.usdtClaimSettlement || (row.buyer!==e.monitor && row.recipient!==e.monitor),"Conflicted monitor");
      valid(!row.payout && Number(e.approvals) === claim.approvals.length+1 &&
        !claim.approvals.some(x => x.monitor === e.monitor), "Inconsistent approvals");
      claim.approvals.push({...proof,monitor:e.monitor});
    } else {
      valid(!row.payout && claim?.approvals.length === 2 && claim.approvals[1].hash === proof.hash &&
        e.recipient === row.recipient && e.payoutToken === pilot.testUsdt && e.amount > 0n,
      "Inconsistent payout");
      row.payout = {...proof, amount:e.amount, claimId:e.claimId,settlement:source};
    }
  }
  return [...receipts.values()].sort((a,b) => b.lastBlock-a.lastBlock);
}

// A purchaser may buy for someone else. Attribute spending to the payer and
// recoveries to the actual recipient, including when both are the same wallet.
export function walletView(rows, address, time) {
  const matches = a => !address || a.toLowerCase() === address.toLowerCase();
  const entries = rows.filter(r => matches(r.buyer) || matches(r.recipient)).map(r => ({
    ...r,
    status:r.payout ? "paid" : time > r.purchase.time + 30*86400 ? "expired" : r.claims.length ? "pending" : "none",
  }));
  let gross=0n, premiums=0n, paid=0n, purchases=0, payouts=0;
  for (const r of entries) {
    if (matches(r.buyer)) { gross+=r.gross; premiums+=r.premium; purchases++; }
    if (r.payout && matches(r.recipient)) { paid+=r.payout.amount; payouts++; }
  }
  return {entries,gross,premiums,paid,purchases,payouts};
}

export function rpcClient(url, signal) {
  let seq=0;
  return async (method, params=[]) => {
    const ctl=new AbortController();
    const cancel=()=>ctl.abort();
    if (signal?.aborted) cancel();
    signal?.addEventListener("abort",cancel,{once:true});
    const timer=setTimeout(cancel,8000);
    try {
      const id=++seq;
      const response=await fetch(url,{method:"POST",signal:ctl.signal,headers:{"Content-Type":"application/json"},
        body:JSON.stringify({jsonrpc:"2.0",id,method,params})});
      valid(response.ok, "Network request failed");
      const body=await response.json();
      valid(body.id===id && body.result != null && !body.error,body.error?.message || "Missing RPC result");
      return body.result;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort",cancel);
    }
  };
}

export const logEndpoint="https://bsc-testnet-rpc.publicnode.com";
export const readEndpoint="https://bsc-testnet-dataseed.bnbchain.org";

async function call(rpc, block, method, params=[], to=pilot.usdtClaimSettlement) {
  const raw=await rpc("eth_call",[{to,data:abi.encodeFunctionData(method,params)},hex(block)]);
  return abi.decodeFunctionResult(method,raw);
}

// Start from finalized, previously verified events. Only advance after every
// contiguous range succeeds. PublicNode limits log ranges and prunes old logs.
export async function advance(snapshot, rpc, ranges=6) {
  valid(Number(await rpc("eth_chainId"))===97, "Wrong network");
  const [head, anchor] = await Promise.all([
    rpc("eth_getBlockByNumber",["finalized",false]),
    rpc("eth_getBlockByNumber",[hex(snapshot.block),false]),
  ]);
  valid(anchor.hash===snapshot.hash, "Checkpoint changed");
  const latest=Number(head.number);
  valid(Number.isSafeInteger(latest) && latest>=snapshot.block && isHexString(head.hash,32), "Stale RPC");
  const through=Math.min(latest,snapshot.block+ranges*9000);
  const logs=[...snapshot.logs];
  for (let from=snapshot.block+1;from<=through;from+=9000) {
    const to=Math.min(through,from+8999);
    const found=await rpc("eth_getLogs",[{address:addresses,topics:[topics],fromBlock:hex(from),toBlock:hex(to)}]);
    valid(Array.isArray(found),"Missing logs");
    for (const log of found) {
      valid(!log.removed && Number(log.blockNumber)>=from && Number(log.blockNumber)<=to, "Unexpected event range");
      const {address,topics,data,blockNumber,transactionHash,logIndex}=log;
      const time=Number(log.blockTimestamp ?? (await rpc("eth_getBlockByNumber",[blockNumber,false])).timestamp);
      logs.push({address,topics,data,blockNumber,transactionHash,logIndex,time});
    }
  }
  const last=through===latest ? head : await rpc("eth_getBlockByNumber",[hex(through),false]);
  const rows=groupReceipts(logs);
  const [count]=await call(rpc,through,"receiptCount",[],pilot.purchaseCoverageRegistry);
  valid(BigInt(rows.length)===count,"Missing purchase events");
  return {block:through,hash:last.hash,time:Number(last.timestamp),logs,behind:latest-through};
}

export async function verifyRows(rows, block, rpc) {
  valid(Number(await rpc("eth_chainId"))===97,"Wrong network");
  const [paused]=await call(rpc,block,"paused");
  for (const row of rows) {
    const [used]=await call(rpc,block,"usedCoverage",[row.id]);
    valid(used===Boolean(row.payout),"Incomplete settlement history");
    for (const claim of row.claims) {
      valid(claim.settlement===pilot.legacySettlement||claim.settlement===pilot.usdtClaimSettlement,"Unknown settlement");
      const state=await call(rpc,block,"claims",[claim.id],claim.settlement);
      const paid=row.payout?.claimId===claim.id&&row.payout.settlement===claim.settlement;
      valid(state.coverageId===row.id && state.recipient===row.recipient &&
        Number(state.approvals)===claim.approvals.length && state.paid===paid &&
        (!paid || state.amount===row.payout.amount), "Claim record mismatch");
    }
  }
  return paused;
}
