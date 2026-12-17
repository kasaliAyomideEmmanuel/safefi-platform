import test from "node:test";
import assert from "node:assert/strict";
import { abi, advance, checkpoint, groupReceipts, pilot, verifyRows, walletView } from "./claim-index.mjs";

const wallet = "0xD3205Df9f1dBee121fEE5e5CCE22E127062719f9";
const other = "0x0000000000000000000000000000000000000001";
const rows = groupReceipts(checkpoint.logs);
const latest = rows.find(r => r.id === "0x3aef729f0a32e9e04dbbdb5fabeae6337926e7c0bd0ef380a204984d76e06a88");
const logs = checkpoint.logs.filter(l => l.topics.includes(latest.id));
const at = checkpoint.time;

test("the public checkpoint reconstructs the confirmed payout and a separate unclaimed receipt",()=>{
  const view = walletView(rows, wallet.toLowerCase(), at);
  assert.equal(view.gross, 20000000n);
  assert.equal(view.premiums, 20000n);
  assert.equal(view.paid, 1000000n);
  assert.deepEqual(view.entries.map(r=>r.status).sort(),["none","paid"]);
  assert.equal(latest.claims[0].approvals.length,2);
  assert.equal(latest.payout.hash,"0xfeb7cf4dfc85642db5eef7c363afe25a86abc516e2430fcf8b16b7b189ec15d5");
  assert.equal(walletView(rows,null,at).paid,2000000n);
  assert.equal(walletView(rows,other,at).entries.length,0);
});

test("one approval stays pending through the exact 30-day boundary and does not imply payment",()=>{
  const one = groupReceipts(logs.slice(0,2));
  const end = latest.purchase.time + 30*86400;
  assert.equal(walletView(one,wallet,end).entries[0].status,"pending");
  assert.equal(walletView(one,wallet,end).paid,0n);
  assert.equal(walletView(one,wallet,end+1).entries[0].status,"expired");
  assert.equal(walletView([latest],wallet,end+1).entries[0].status,"paid");
});

test("different buyer and payee are credited with the right amounts",()=>{
  const split=[{...latest,buyer:other}];
  const buyer=walletView(split,other,at), receiver=walletView(split,wallet,at);
  assert.equal(buyer.paid,0n);
  assert.equal(buyer.gross,10000000n);
  assert.equal(receiver.gross,0n);
  assert.equal(receiver.paid,1000000n);
  assert.equal(receiver.premiums,0n);
});

test("unordered and duplicate events count once, unrelated contracts are excluded",()=>{
  const mixed=[...logs,...logs,{...logs[0],address:pilot.testUSDC}].reverse();
  assert.deepEqual(groupReceipts(mixed),[latest]);
  assert.throws(()=>groupReceipts([logs[0],logs[1],logs[3]]),/Inconsistent payout/);
  assert.throws(()=>groupReceipts(logs.slice(1)),/Claim without purchase/);
});

test("two records from the same monitor cannot authorize payment",()=>{
  const second = {...logs[2],topics:[...logs[2].topics]};
  second.topics[3]=logs[1].topics[3];
  assert.throws(()=>groupReceipts([logs[0],logs[1],second]),/Inconsistent approvals/);
});

test("different claim IDs for one purchase never pool their approvals",()=>{
  const different={...logs[2],topics:[...logs[2].topics],data:logs[1].data};
  different.topics[1]="0x"+"b".repeat(64);
  const items=groupReceipts([logs[0],logs[1],different]);
  assert.deepEqual(items[0].claims.map(c=>c.approvals.length),[1,1]);
  assert.equal(walletView(items,wallet,at).entries[0].status,"pending");
});

function simulated(count=rows.length) {
  const calls=[];
  async function rpc(method,[args]=[]) {
    if(method==="eth_chainId") return "0x61";
    if(method==="eth_getBlockByNumber") return {number:checkpoint.block+9100,hash:checkpoint.hash,timestamp:at+150};
    if(method==="eth_getLogs") {calls.push([Number(args.fromBlock),Number(args.toBlock)]);return [];}
    const fn=abi.parseTransaction(args).name;
    return abi.encodeFunctionResult(fn,[fn==="receiptCount"?count:false]);
  }
  return {rpc,calls};
}

test("checkpoint advances with no gaps and rejects incomplete history",async()=>{
  const {rpc,calls}=simulated();
  const result=await advance(checkpoint,rpc);
  const b=checkpoint.block;
  assert.deepEqual(calls,[[b+1,b+9000],[b+9001,b+9100]]);
  assert.equal(result.block,b+9100);
  assert.equal(result.behind,0);
  await assert.rejects(advance(checkpoint,simulated(4).rpc),/Missing purchase/);
  await assert.rejects(advance(checkpoint,async()=>"0x38"),/Wrong network/);
  await assert.rejects(advance({...checkpoint,hash:"0x00"},rpc),/Checkpoint changed/);
  await assert.rejects(advance(checkpoint,async()=>{throw Error("offline");}),/offline/);
});

test("a payment cannot be reported as verified if the contract says coverage is unused",async()=>{
  await assert.rejects(verifyRows([latest],checkpoint.block,simulated().rpc),/Incomplete settlement/);
});
