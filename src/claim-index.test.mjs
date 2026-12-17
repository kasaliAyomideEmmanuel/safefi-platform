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

import { Wallet } from "ethers";
import { handleReport } from "./claim-intake.mjs";
import { normalize, reference, statement, types, validateReceipt, windowSeconds } from "./claim-request.mjs";

const origin="https://safefi.net";
const recipient=Wallet.createRandom();
const openRow={...rows.find(r=>!r.payout),recipient:recipient.address};
const details={coverageId:openRow.id,purchaseHash:openRow.purchase.hash,recipient:recipient.address,category:types[0],
  incidentTime:openRow.purchase.time+120,loss:"1.5",description:"The mock purchase returned fewer test tokens than I expected.",
  evidence:"https://testnet.bscscan.com/tx/"+openRow.purchase.hash,signedAt:at,agreed:true};

function environment() {
  const records=new Map();
  return {now:at,origin,records,
    lookup:async()=>({row:openRow,block:checkpoint.block,time:at}),
    store:{
      async setJSON(k,value,opts) {
        assert.equal(opts.onlyIfNew,true);
        if(records.has(k)) return {modified:false};
        records.set(k,value);
        return {modified:true};
      },
      async get(k){return records.get(k);},
    }};
}

async function signed(input=details,signer=recipient) {
  const report=normalize(input,at);
  return {report,signature:await signer.signMessage(statement(report,origin))};
}
function post(payload,env,source=origin) {
  return handleReport(new Request(origin+"/.netlify/functions/submit-claim",{method:"POST",
    headers:{"content-type":"application/json",origin:source},body:JSON.stringify(payload)}),env);
}

test("a signed report returns a private acknowledgement and concurrent retries do not overwrite it",async()=>{
  const env=environment(), body=await signed();
  const responses=await Promise.all([post(body,env),post(body,env)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,201]);
  const replies=await Promise.all(responses.map(r=>r.json()));
  assert.equal(replies[0].reference,reference(openRow.id));
  assert.equal(replies[1].reference,replies[0].reference);
  assert.equal(replies[1].receivedAt,replies[0].receivedAt);
  assert.deepEqual(Object.keys(replies[0]).sort(),["duplicate","receivedAt","reference"]);
  const retry=await post(await signed({...details,loss:"2"}),env);
  assert.equal((await retry.json()).duplicate,true);
  assert.equal(env.records.size,1);
  assert.equal([...env.records.values()][0].report.loss,"1.5");
});

test("wrong wallet, edited evidence, replay on another domain and expired signature fail before lookup",async()=>{
  const env=environment(),body=await signed();
  env.lookup=async()=>{throw Error("Unexpected chain lookup");};
  assert.equal((await post(await signed(details,Wallet.createRandom()),env)).status,403);
  assert.equal((await post({...body,report:{...body.report,evidence:""}},env)).status,403);
  assert.equal((await post(body,env,"https://example.com")).status,403);
  assert.equal((await post(body,{...env,origin:"https://safefi-platform.netlify.app"},"https://safefi-platform.netlify.app")).status,403);
  assert.equal((await post(body,{...env,now:at+601})).status,400);
  assert.equal(env.records.size,0);
});

test("the final purchase determines recipient, amount, time, identity and settlement status",async()=>{
  const env=environment(),body=await signed();
  for(const row of [{...openRow,recipient:other},{...openRow,id:latest.id},{...openRow,payout:latest.payout},
    {...openRow,claims:latest.claims},{...openRow,purchase:latest.purchase}]) {
    const res=await post(body,{...env,lookup:async()=>({row,block:1,time:at})});
    assert.ok([400,409].includes(res.status));
  }
  assert.throws(()=>validateReceipt({...details,loss:"9.990001"},openRow,at),/net purchase/);
  assert.throws(()=>validateReceipt({...details,incidentTime:openRow.purchase.time-1},openRow,at),/within 30 days/);
  assert.throws(()=>validateReceipt(details,openRow,openRow.purchase.time+windowSeconds+1),/closed/);
  validateReceipt({...details,loss:"9.99"},openRow,openRow.purchase.time+windowSeconds);
  assert.equal(env.records.size,0);
});

test("invalid dates, consent, amounts, evidence and oversized or secret-bearing reports are rejected",()=>{
  for(const wrong of [{agreed:false},{incidentTime:at+1},{loss:"0"},{loss:"-2"},{loss:"NaN"},{loss:"1e6"},
    {loss:"1.1234567"},{evidence:"javascript:alert(1)"},{evidence:"https://example.org/file?token=123"},
    {evidence:"https://user:pass@example.org"},{category:"unknown"},{description:"too short"},
    {description:"x".repeat(1601)},{description:"x ".repeat(17)+"private key: do not save"},
    {description:"a".repeat(64)},{extra:"unknown"}]) assert.throws(()=>normalize({...details,...wrong},at));
});

test("there is no public report reader and failed storage or chain reads never return success",async()=>{
  const env=environment(),body=await signed();
  assert.equal((await handleReport(new Request(origin),env)).status,405);
  assert.equal((await post({report:details,signature:"0x"},env)).status,403);
  assert.equal((await post({untrusted:"a".repeat(12500)},env)).status,413);
  const offline=async()=>{throw Error("do not expose");};
  assert.equal((await post(body,{...env,lookup:offline})).status,503);
  const response=await post(body,{...env,store:{setJSON:offline}});
  assert.equal(response.status,503);
  assert.doesNotMatch(await response.text(),/do not expose|signature|0x/);
  assert.equal(env.records.size,0);
});
