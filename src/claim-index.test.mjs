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

test("historical payments retain their source and votes cannot be mixed across settlements",()=>{
  assert.equal(latest.payout.settlement,pilot.legacySettlement);
  const fresh=logs.map((log,i)=>i?{...log,address:pilot.usdtClaimSettlement}:log);
  assert.throws(()=>groupReceipts([logs[0],logs[1],fresh[2],fresh[3]]),/Inconsistent|Conflicted/);
  const self={...fresh[1],topics:[...fresh[1].topics]};
  self.topics[3]="0x"+latest.recipient.slice(2).toLowerCase().padStart(64,"0");
  assert.throws(()=>groupReceipts([logs[0],self]),/Conflicted/);
  const valid=fresh.map((log,i)=>i===1||i===2?{...log,topics:[...log.topics.slice(0,3),"0x"+[guardian,monitors[2]][i-1].slice(2).toLowerCase().padStart(64,"0")]}:log);
  const [r]=groupReceipts(valid);
  assert.equal(r.payout.settlement,pilot.usdtClaimSettlement);
  assert.equal(r.claims[0].approvals.length,2);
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
  await assert.rejects(advance(checkpoint,simulated(rows.length+1).rpc),/Missing purchase/);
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
// These cases test the original 10 TestUSDC purchase, including its 9.99 net limit.
const openRow={...rows.find(r=>r.id==="0xba3bcc8678339a281d949d3286aa7e821d033864764d7c87f45b86dccb4e97bc"),recipient:recipient.address};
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

import { handleAdmin } from "./admin-service.mjs";
import { guardian, handoff, sessionTTL, signInMessage, paymentFor, mergePayments, withPayment } from "./admin-policy.mjs";
function memoryStore() {
  const data=new Map();
  return {
    data,
    async get(k){return data.get(k)?.data??null;},
    async getWithMetadata(k){return data.get(k)??null;},
    async list(){return {blobs:[...data.keys()].map(key=>({key}))};},
    async setJSON(k,value,opts={}) {
      if((opts.onlyIfNew && data.has(k)) || (opts.onlyIfMatch && opts.onlyIfMatch!==data.get(k)?.etag)) return {modified:false};
      data.set(k,{data:structuredClone(value),etag:String(Number(data.get(k)?.etag||0)+1)});
      return {modified:true};
    }
  };
}
async function setupAdmin(wallet=Wallet.createRandom(),input=details) {
  const env={origin,now:at,admin:wallet.address,sessions:memoryStore(),reports:memoryStore(),reviews:memoryStore(),
    lookup:async()=>({row:openRow,rows:[openRow],time:at,block:checkpoint.block,paused:false})};
  assert.equal((await post(await signed(input),{...env,store:env.reports})).status,201);
  const send=(action,fields={},token="",cookie="",source=origin)=>handleAdmin(new Request(origin+"/.netlify/functions/claim-admin",
    {method:"POST",headers:{origin:source,"Content-Type":"application/json",authorization:"Bearer "+token,cookie},
    body:JSON.stringify({...fields,action})}),env);
  const req=await send("challenge"),cookie=req.headers.get("set-cookie").split(";")[0];
  assert.match(req.headers.get("set-cookie"),/Secure; HttpOnly; SameSite=Strict/);
  const challenge=await req.json();
  const signature=await wallet.signMessage(signInMessage(origin,wallet.address,challenge.nonce,challenge.issued));
  const login=async(fields={},c=cookie)=>send("login",{...challenge,signature,...fields},"",c);
  const {token}=await (await login()).json();
  const ask=(action,fields={})=>send(action,fields,token);
  const change=(revision,to,fields={})=>ask("review",{coverageId:openRow.id,revision,to,note:"Test-only review reason",brief:"Test-only monitor summary",...fields});
  return {env,ask,change,send,token,login,challenge};
}
test("admin APIs protect every private operation, reject cross-site requests and use no-store",async()=>{
  const {env,send,token,ask}=await setupAdmin();
  assert.equal((await handleAdmin(new Request(origin),env)).status,405);
  for(const action of ["detail","review","queue","logout"]) {
    const r=await send(action,{admin:guardian,coverageId:openRow.id});
    assert.equal(r.status,401);assert.match(r.headers.get("cache-control"),/no-store/);
    assert.doesNotMatch(await r.text(),/TestUSDC|mock purchase|0x/);
    assert.equal((await send(action,{},token,"","https://example.org")).status,403);
  }
  assert.equal((await ask("delete")).status,400);
  assert.equal((await send("queue",{},token.slice(0,-5)+"zzzzz")).status,401);
});
test("one-use guardian login rejects wrong signatures, browser mismatch, expiry and revoked sessions",async()=>{
  const {login,ask,env,challenge}=await setupAdmin();
  assert.equal((await login()).status,401);
  assert.equal((await login({},"")).status,401);
  const attacker=Wallet.createRandom();
  const other=await setupAdmin(attacker);
  other.env.admin=guardian;
  assert.equal((await other.ask("queue")).status,401);
  other.env.sessions.data.clear();
  assert.equal((await other.login({signature:await attacker.signMessage(signInMessage(origin,guardian,other.challenge.nonce,other.challenge.issued))})).status,401);
  env.sessions.data.clear();
  assert.equal((await login({issued:challenge.issued+1})).status,401);
  env.now=at+181;
  assert.equal((await login()).status,401);
  assert.equal((await ask("queue")).status,401);
  const expired=await setupAdmin();
  expired.env.now+=sessionTTL;
  assert.equal((await expired.ask("detail",{coverageId:openRow.id})).status,401);
  const signedIn=await setupAdmin();
  assert.equal((await signedIn.ask("logout")).status,200);
  assert.equal((await signedIn.ask("queue")).status,401);
});
test("admin reviews preserve original claims, keep notes private and identify each change",async()=>{
  const {env,ask,change,send}=await setupAdmin();
  const original=JSON.stringify([...env.reports.data]);
  const q=await (await ask("queue")).json();
  assert.equal(q.rows.length,1);assert.equal(q.rows[0].status,"received");
  assert.equal(q.rows[0].reference,reference(openRow.id));
  assert.doesNotMatch(JSON.stringify(q),/signature|description|evidence|mock purchase/);
  const detail=await (await ask("detail",{coverageId:openRow.id})).json();
  assert.equal(detail.report.description,details.description);
  assert.equal((await ask("detail",{coverageId:"../test"})).status,400);
  assert.equal((await change(0,"ready")).status,400);
  assert.equal((await change(0,"review",{note:""})).status,400);
  const concurrent=await Promise.all([change(0,"review"),change(0,"review")]);
  assert.deepEqual(concurrent.map(x=>x.status).sort(),[200,409]);
  assert.equal((await change(0,"received")).status,409);
  assert.equal((await change(1,"evidence")).status,200);
  const owner=await signIntoCases(send,"claimant",recipient);
  assert.equal((await owner("caseReply",{coverageId:openRow.id,revision:2,note:"Additional evidence for test review"})).status,200);
  assert.equal((await change(3,"ready",{amount:"5"})).status,400);
  const ready=await (await change(3,"ready",{amount:"1.1",actor:other})).json();
  assert.equal(ready.history[3].actor,env.admin);assert.equal(ready.history[3].from,"review");
  assert.equal(ready.history[3].to,"ready");assert.equal(ready.history[3].amount,"1.1");
  assert.equal(ready.history[3].at,new Date(at*1000).toISOString());
  const packet=handoff(ready.report,ready.history[3].amount);
  assert.equal(packet.amount,"1100000");assert.equal(packet.recipient,recipient.address);
  assert.doesNotMatch(JSON.stringify(packet),/description|evidence|mock purchase|signature|review reason/);
  assert.equal((await change(4,"ready",{amount:"9"})).status,200);
  assert.equal((await change(5,"closed")).status,200);
  assert.equal((await change(6,"review")).status,200);
  assert.equal(JSON.stringify([...env.reports.data]),original);
});
test("self-recommendation, stale claims, damaged signatures and offline storage fail closed",async()=>{
  const own=await setupAdmin(recipient);
  assert.equal((await own.change(0,"review")).status,200);
  assert.equal((await own.change(1,"ready",{amount:"1"})).status,403);
  const {env,ask,change}=await setupAdmin();
  await change(0,"review");
  env.lookup=async()=>({row:openRow,time:at,block:checkpoint.block,paused:true});
  assert.equal((await change(1,"ready",{amount:"1"})).status,409);
  for (const mod of [{payout:{}},{claims:[{}]},{purchase:{...openRow.purchase,time:at-windowSeconds-5}}]){
    env.lookup=async()=>({row:{...openRow,...mod},time:at,block:checkpoint.block,paused:false});
    assert.equal((await change(1,"ready",{amount:"1"})).status,409);
  }
  env.lookup=async()=>({row:openRow,time:at,block:checkpoint.block,paused:false});
  env.reviews.setJSON=async()=>{throw Error("private data");};
  assert.equal((await change(1,"closed")).status,503);
  [...env.reports.data.values()][0].data.report.loss="1.0";
  assert.equal((await ask("queue")).status,503);
});

test("historical signed reports remain readable, but old signatures cannot submit new reports",async()=>{
  const {env,ask}=await setupAdmin();
  const record=[...env.reports.data.values()][0].data;
  assert.equal(record.settlement,pilot.usdtClaimSettlement);
  delete record.settlement;
  record.signature=await recipient.signMessage(statement(record.report,origin,pilot.legacySettlement));
  assert.equal((await ask("queue")).status,200);
  assert.equal((await ask("detail",{coverageId:openRow.id})).status,200);
  const newer=environment();
  assert.equal((await post({report:record.report,signature:record.signature},newer)).status,403);
  record.settlement=pilot.usdtClaimSettlement;
  assert.equal((await ask("queue")).status,503);
});

import { caseMessage, investigate, assigned, prepareApproval, settlementABI, monitors } from "./review-centre.mjs";
import { exerciseReceipt, exerciseMode, exerciseAck, exerciseBlock, acceptsReview, alertHandoff, evidenceHandoff, reviewAck } from "./review-centre.mjs";
test("the evidence exercise is bound to its receipt, guardian handoff, amount, pair and explicit acknowledgement",()=>{
  const coverageId="0x923ce0498e84fab84603b44e80a29e947d5bce605011ee8786a2deb3ffa27549";
  const purchaseHash="0x1857200caae433e7b3fee4cc128f28a41238bf9d5e7b5af66ce1074166ee879f";
  const purchase={hash:purchaseHash,block:151395141,time:1798589458};
  const row={id:coverageId,purchase,buyer:wallet,recipient:wallet,gross:1000000n,premium:1000n,output:989010n,partner:pilot.partnerToken};
  const report={coverageId,purchaseHash,recipient:wallet,loss:"0.01",incidentTime:purchase.time,category:types[4]};
  const proposal={report,buyer:wallet,assigned:assigned(row),approvals:0,amount:"0.01",
    packet:handoff(report,"0.01"),exerciseBlock:151397691};
  assert(exerciseReceipt(row));
  assert(!evidenceHandoff(row,report,[]));
  for(const mismatch of [{id:latest.id},{buyer:other},{recipient:other},{partner:other},{premium:0n},
    {output:1n},{gross:2n},{purchase:{...purchase,block:1}},{purchase:{...purchase,time:1}}])
    assert(!exerciseReceipt({...row,...mismatch}));
  for(const approvals of [0,1]){
    const p={...proposal,approvals};
    const ack=reviewAck(p);
    assert.equal(exerciseMode(p),"exercise");
    assert(ack?.includes(coverageId)&&acceptsReview(p,ack));
    assert(!acceptsReview(p,undefined)&&!acceptsReview(p,exerciseAck));
    assert(!acceptsReview({...p,packet:{...p.packet,incidentHash:purchaseHash}},ack));
  }
  for(const mismatch of [{exerciseBlock:undefined},{exerciseBlock:151013443},{buyer:other},{amount:"0.02"},{approvals:2},
    {assigned:[wallet,guardian]},{report:{...report,coverageId:latest.id}},{report:{...report,purchaseHash:latest.purchase.hash}},
    {report:{...report,recipient:other}},{packet:{...proposal.packet,contract:other}},{packet:{...proposal.packet,chainId:56}},
    {packet:{...proposal.packet,amount:"20000"}}])
    assert.equal(exerciseMode({...proposal,...mismatch}),"blocked");
});

test("the 0.01 notification test is limited to the finalized purchase, signed simulation and two exact monitors",async()=>{
  const coverageId="0xec56dd9c44d9e9aa7ba101a866e1c9b7b6f77d6f68212e2326cf134fa7e045d2";
  const purchaseHash="0x937584fc92a0f0b1f277624d32503806ce0d537d5a6960a8ffd54bf5704f32a5";
  const purchase={hash:purchaseHash,block:151010910,time:1798416189};
  const row={id:coverageId,purchase,buyer:wallet,recipient:wallet,partner:pilot.partnerToken,gross:1000000n,premium:1000n,output:989010n};
  const report={...details,coverageId,purchaseHash,recipient:wallet,incidentTime:purchase.time,category:types[4],loss:"0.01",evidence:"",
    description:"Synthetic report, deliberately different from the private signed exercise."};
  const last={actor:guardian,buyer:wallet,assigned:assigned(row),from:"review",to:"ready",amount:"0.01",block:151013443};
  assert(exerciseReceipt(row));assert(!alertHandoff(row,report,last));
  for(const diff of [{buyer:other},{recipient:other},{partner:other},{gross:1n},{output:1n},{premium:1n},
    {id:other},{purchase:{...purchase,hash:latest.purchase.hash}},{purchase:{...purchase,block:1}}]){
    assert(!exerciseReceipt({...row,...diff}));assert(!alertHandoff({...row,...diff},report,last));
  }
  for(const diff of [{category:types[0]},{description:"Different narrative"},{agreed:false},{loss:"0.02"},{incidentTime:purchase.time+1}])
    assert(!alertHandoff(row,{...report,...diff},last));
  for(const diff of [{actor:other},{block:1},{amount:"0.02"},{assigned:[wallet,guardian]},{from:"ready"},{to:"closed"}])
    assert(!alertHandoff(row,report,{...last,...diff}));
  const packet=handoff(report,last.amount);
  const proposal={buyer:wallet,report,packet,approvals:0,assigned:last.assigned,amount:last.amount,exerciseBlock:last.block};
  const ack=reviewAck(proposal);
  assert(ack&&acceptsReview(proposal,ack));assert(acceptsReview({...proposal,approvals:1},ack));
  for(const invalid of [exerciseAck,undefined,true,""])assert(!acceptsReview(proposal,invalid));
  for(const diff of [{buyer:other},{assigned:[wallet,guardian]},{amount:"9.99"},{approvals:2},{exerciseBlock:null},
    {report:{...report,purchaseHash:latest.purchase.hash}},{report:{...report,category:types[0]}},
    {packet:{...packet,amount:"10001"}},{packet:{...packet,recipient:other}},{packet:{...packet,contract:pilot.legacySettlement}},
    {packet:{...packet,chainId:56}},{packet:{...packet,coverageId:latest.id}},{packet:{...packet,claimId:latest.id}}]){
    assert.equal(exerciseMode({...proposal,...diff}),"blocked");assert(!acceptsReview({...proposal,...diff},ack));
  }
  assert(!acceptsReview({...proposal,exerciseBlock:last.block+1},ack));
  assert(!acceptsReview({...proposal,packet:{...packet,incidentHash:latest.id}},ack));
  await assert.rejects(prepareApproval(null,wallet,proposal,ack),/cannot approve/);
});

test("the single-operator test only accepts the original guardian handoff, wallet pair and exact amount",async()=>{
  const row=rows.find(exerciseReceipt);
  assert.equal(rows.filter(exerciseReceipt).length,1);
  assert.equal(row.id,"0xba3bcc8678339a281d949d3286aa7e821d033864764d7c87f45b86dccb4e97bc");
  assert(!exerciseReceipt({...row,recipient:other}));
  assert(!exerciseReceipt({...row,buyer:other}));
  assert(!exerciseReceipt({...row,purchase:{hash:latest.purchase.hash}}));
  const report={...details,recipient:row.recipient,loss:"9.99"};
  const packet=handoff(report,"9.99");
  const proposal={report,amount:"9.99",packet,assigned:assigned(row),buyer:row.buyer,approvals:0,exerciseBlock};
  assert.equal(exerciseBlock,150725976);
  assert.equal(exerciseMode(proposal),"exercise");
  assert(acceptsReview({...proposal,approvals:1},exerciseAck));
  assert(!acceptsReview(proposal,undefined));
  assert(!acceptsReview(proposal,true));
  for(const changes of [{amount:"9.98"},{buyer:other},{approvals:2},{exerciseBlock:undefined},{exerciseBlock:exerciseBlock+1},
    {assigned:[monitors[0],monitors[0]]},{assigned:[row.recipient,monitors[2]]},
    {report:{...report,purchaseHash:latest.purchase.hash}},{report:{...report,recipient:other}},
    {report:{...report,coverageId:latest.id}},{packet:{...packet,chainId:56}},
    {packet:{...packet,contract:pilot.legacySettlement}},{packet:{...packet,amount:"1"}},
    {packet:{...packet,recipient:other}},{packet:{...packet,claimId:latest.id}}]){
    assert.equal(exerciseMode({...proposal,...changes}),"blocked");
    assert(!acceptsReview({...proposal,...changes},exerciseAck));
  }
  await assert.rejects(prepareApproval(null,monitors[0],proposal),/review type/);
  await assert.rejects(prepareApproval(null,row.recipient,proposal,exerciseAck),/cannot approve/);
  assert.equal(exerciseMode({report:{coverageId:latest.id}}),"regular");
});
async function signIntoCases(send,role,signer){
  const identity={role,wallet:signer.address};
  const response=await send("caseChallenge",identity);
  assert.equal(response.status,200);
  const cookie=response.headers.get("set-cookie").split(";")[0];
  const challenge=await response.json();
  const signature=await signer.signMessage(caseMessage(origin,identity,challenge.nonce,challenge.issued));
  const login=()=>send("caseLogin",{...identity,...challenge,signature},"",cookie);
  const session=await (await login()).json();
  assert.ok(session.token);
  assert.equal((await login()).status,401);
  return (action,extra={})=>send(action,extra,session.token);
}
const caseId={coverageId:openRow.id};
test("delivery disputes block handoff until evidence arrives and unrelated accounts cannot read private notes",async()=>{
  const {ask,send,change}=await setupAdmin();
  const self=await signIntoCases(send,"claimant",recipient);
  const stranger=await signIntoCases(send,"claimant",Wallet.createRandom());
  assert.equal((await ask("caseQueue")).status,401);
  assert.equal((await self("queue")).status,401);
  assert.equal((await self("portalView")).status,401);
  assert.equal((await self("casePrepare",{...caseId,revision:0})).status,403);
  assert.deepEqual((await (await stranger("caseQueue")).json()).rows,[]);
  assert.equal((await stranger("caseRead",caseId)).status,404);
  assert.equal((await send("caseChallenge",{role:"monitor",wallet:recipient.address})).status,403);
  const audit=(await (await ask("detail",caseId)).json()).analysis;
  assert.equal(audit.mismatch,true);
  assert.equal(audit.output,"9.8901 partner tokens");
  assert.match(audit.blocked,/evidence/);
  await change(0,"review");
  assert.equal((await change(1,"ready",{amount:"1"})).status,409);
  await change(1,"evidence",{question:"delivery"});
  const inbox=await (await self("caseRead",caseId)).text();
  assert.match(inbox,/Which transfer failed/);
  assert.doesNotMatch(inbox,/review reason|signature|mock purchase|incidentHash/);
  const answer={...caseId,revision:2,note:"My transfer failed after the original purchase."};
  assert.equal((await stranger("caseReply",answer)).status,404);
  assert.equal((await self("caseReply",{...answer,link:"javascript:bad"})).status,400);
  const double=await Promise.all([self("caseReply",answer),self("caseReply",answer)]);
  assert.deepEqual(double.map(d=>d.status).sort(),[200,409]);
  assert.equal((await (await ask("detail",caseId)).json()).history.at(-1).kind,"response");
  await change(3,"evidence",{question:"delivery"});
  await change(4,"review");
  assert.equal((await change(5,"ready",{amount:"1"})).status,409);
  assert.equal((await self("caseLogout")).status,200);
  assert.equal((await self("caseQueue")).status,401);
});
async function readyCase(){
  const auth=await setupAdmin(),m1=Wallet.createRandom(),m2=Wallet.createRandom();
  auth.env.monitors=[recipient.address,m1.address,m2.address];
  const self=await signIntoCases(auth.send,"claimant",recipient);
  await auth.change(0,"review");await auth.change(1,"evidence");
  await self("caseReply",{...caseId,revision:2,note:"A separate follow-up transfer did not arrive."});
  assert.equal((await auth.change(3,"ready",{amount:"1.1"})).status,200);
  return {...auth,self,m1,m2,call:await signIntoCases(auth.send,"monitor",m1)};
}
function settledCase(m1,m2){
  const payout={...latest.payout,amount:1100000n,time:at,block:checkpoint.block,settlement:pilot.usdtClaimSettlement,
    claimId:handoff(details,"1.1").claimId};
  const approvals=[{monitor:m1.address,hash:logs[1].transactionHash},{monitor:m2.address,hash:payout.hash}];
  return {...openRow,payout,claims:[{id:payout.claimId,settlement:payout.settlement,approvals}]};
}
function lookupCase(row){
  return async id=>({...(Array.isArray(id)?{rows:[row]}:{row}),time:at,block:checkpoint.block,paused:false});
}
test("finalized settlement supersedes the review in every authorized list and detail without rewriting history",async()=>{
  const {env,call,self,ask,send,change,m1,m2}=await readyCase();
  const second=await signIntoCases(send,"monitor",m2);
  const stranger=await signIntoCases(send,"claimant",Wallet.createRandom());
  const prior=JSON.stringify([...env.reviews.data]);
  const row=settledCase(m1,m2);
  env.lookup=lookupCase({...row,payout:null,claims:[{...row.claims[0],approvals:row.claims[0].approvals.slice(0,1)}]});
  const open=(await (await second("caseQueue")).json()).rows[0];
  assert.equal(open.status,"ready");
  const one=await (await second("caseRead",caseId)).json();
  assert.equal(one.payment.approvals,1);assert.equal(one.payment.paid,null);
  env.lookup=lookupCase(row);
  for(const [api,list,read] of [[ask,"queue","detail"],[self,"caseQueue","caseRead"],[call,"caseQueue","caseRead"],[second,"caseQueue","caseRead"]]){
    const [entry]=(await (await api(list)).json()).rows;
    const file=await (await api(read,caseId)).json();
    assert.equal(entry.status,"paid");assert.equal(file.summary.status,"paid");
    assert.equal(entry.payout.hash,row.payout.hash);assert.equal(entry.payout.amount,"1100000");
    assert.equal(entry.revision,4);assert.deepEqual(entry.payout,file.summary.payout);
    assert.equal(file.proposal,undefined);
    if(read==="caseRead"){
      assert.equal(entry.recipient,undefined);
      assert.equal(file.payment.approvals,2);
      assert.equal(file.updates.filter(u=>u.status==="paid").length,1);
      assert.deepEqual(file.updates.at(-1),entry.update);
      assert.doesNotMatch(JSON.stringify(file),/monitor summary|review reason|mock purchase|signature/);
      assert.equal(mergePayments([open],[entry])[0].status,"paid");
    }else assert.equal(file.history.at(-1).to,"ready");
  }
  assert.deepEqual((await (await stranger("caseQueue")).json()).rows,[]);
  assert.equal((await stranger("caseRead",caseId)).status,404);
  assert.equal((await change(4,"review")).status,409);
  assert.equal((await change(4,"ready")).status,409);
  for(const action of ["caseReturn","casePrepare"])assert.equal((await call(action,{...caseId,revision:4,note:"Return for more evidence."})).status,409);
  assert.equal(JSON.stringify([...env.reviews.data]),prior);
});
test("a payment during evidence collection blocks replies and cannot be set manually",async()=>{
  const {env,ask,change,send}=await setupAdmin();
  assert.equal((await change(0,"paid")).status,400);
  await change(0,"review");await change(1,"evidence");
  const self=await signIntoCases(send,"claimant",recipient);
  env.lookup=lookupCase(settledCase(Wallet.createRandom(),Wallet.createRandom()));
  assert.equal((await self("caseReply",{...caseId,revision:2,note:"Late evidence from claimant."})).status,409);
  assert.equal((await (await ask("queue")).json()).rows[0].status,"paid");
  assert.equal((await (await self("caseRead",caseId)).json()).summary.status,"paid");
});
test("lists reject mismatches, lagging data, missing payment events and incomplete confirmations",async()=>{
  const {env,call,m1,m2}=await readyCase(),row=settledCase(m1,m2);
  for(const bad of [{recipient:other},{id:latest.id},{claims:[]},{purchase:latest.purchase},
    {payout:{...row.payout,block:checkpoint.block+1}},{payout:{...row.payout,hash:openRow.purchase.hash}}]){
    env.lookup=lookupCase({...row,...bad});
    const q=await (await call("caseQueue")).json();
    assert.equal(q.unavailable,true);assert.equal(q.rows[0].payout,undefined);
  }
  env.lookup=async()=>({rows:[row],time:at-181,block:checkpoint.block});
  assert.equal((await (await call("caseQueue")).json()).unavailable,true);
  env.lookup=lookupCase({...row,payout:null});
  assert.equal((await (await call("caseQueue")).json()).rows[0].status,"ready");
  env.lookup=async()=>{throw Error("offline");};
  assert.equal((await (await call("caseQueue")).json()).unavailable,true);
  assert.equal((await (await call("caseRead",caseId)).json()).proposal,undefined);
});
test("legacy payouts are final, distinct receipts remain separate and polling never duplicates the payment",()=>{
  const report={coverageId:latest.id,purchaseHash:latest.purchase.hash,recipient:latest.recipient,status:"review"};
  const paid=withPayment(report,paymentFor(report,latest,checkpoint.block));
  assert.equal(paid.payout.settlement,pilot.legacySettlement);
  assert.equal(paid.status,"paid");assert.equal(report.status,"review");
  assert.deepEqual(mergePayments([report,details],[paid]),[paid,details]);
  assert.deepEqual(mergePayments([paid],[paid]),[paid]);
  assert.equal(mergePayments([{...report,purchaseHash:details.purchaseHash}],[paid])[0].status,"review");
});
test("assigned monitor access excludes recipient, isolates summaries and invalidates returned proposals",async()=>{
  const {env,ask,send,self,call}=await readyCase();
  const owner=await signIntoCases(send,"monitor",recipient);
  assert.equal((await owner("caseRead",caseId)).status,404);
  assert.deepEqual((await (await owner("caseQueue")).json()).rows,[]);
  assert.equal((await call("queue")).status,401);
  assert.equal((await call("portalView")).status,401);
  const view=await (await call("caseRead",caseId)).text();
  assert.match(view,/monitor summary/);
  assert.doesNotMatch(view,/review reason|mock purchase|follow-up transfer|signature/);
  assert.doesNotMatch(await (await self("caseRead",caseId)).text(),/monitor summary|review reason/);
  const params={...caseId,revision:4,note:"Check the time of the transfer before signing."};
  assert.equal((await call("casePrepare",params)).status,200);
  assert.equal((await call("casePrepare",{...params,exerciseAck,exerciseBlock})).status,409);
  assert.equal((await call("casePrepare",{...params,revision:1})).status,409);
  assert.equal((await call("caseReturn",params)).status,200);
  assert.equal((await call("casePrepare",params)).status,404);
  assert.equal((await (await ask("detail",caseId)).json()).summary.status,"review");
  env.now+=sessionTTL;
  assert.equal((await call("caseQueue")).status,401);
});
test("paused, paid, conflicted, expired or unavailable cases never return a signing authorization",async()=>{
  const {env,call}=await readyCase();
  for(const patch of [{paused:true},{row:{...openRow,payout:{amount:1n,hash:openRow.purchase.hash}}},{time:at-181},
    {row:{...openRow,purchase:{...openRow.purchase,time:at-windowSeconds-2}}},
    {row:{...openRow,claims:[{id:"other",approvals:[{monitor:recipient.address}]}]}}]){
    env.lookup=async()=>({row:openRow,block:checkpoint.block,time:at,paused:false,...patch});
    assert.equal((await call("casePrepare",{...caseId,revision:4})).status,409);
  }
  env.lookup=async()=>{throw Error("offline");};
  assert.equal((await call("casePrepare",{...caseId,revision:4})).status,503);
  const split={...openRow,buyer:monitors[0],recipient:monitors[1]};
  assert.deepEqual(assigned(split),[monitors[2]]);
  assert.match(investigate({...details,recipient:split.recipient,category:types[1]},split,at).blocked,/Two eligible/);
});
test("browser checks the settlement contract and selected signer before preparing either approval",async()=>{
  const terms=handoff(details,"1.1"), w=monitors[0];
  const proposal={report:details,amount:"1.1",packet:terms,buyer:openRow.buyer,assigned:assigned(openRow),approvals:0};
  let network="0x61",vote=false,amount=1100000n,simulated=0,purchaser=openRow.buyer;
  const provider={async request({method,params}){
    if(method==="eth_chainId")return network;
    if(method==="eth_accounts")return [w];
    assert.equal(method,"eth_call");
    if(params[0].to===pilot.purchaseCoverageRegistry){
      assert.equal(registryABI.parseTransaction(params[0]).args[0],terms.coverageId);
      return registryABI.encodeFunctionResult("receipts",[openRow.partner,pilot.testUSDC,purchaser,
        terms.recipient,openRow.gross,openRow.premium,openRow.gross-openRow.premium,openRow.output,openRow.purchase.time,openRow.purchase.block]);
    }
    const decoded=settlementABI.parseTransaction(params[0]);
    if(decoded.name==="attestClaim"){simulated++;return "0x";}
    const result={isMonitor:[true],usedCoverage:[false],paused:[false],hasAttested:[vote&&decoded.name==="hasAttested"&&decoded.args[1]===monitors[2]],
      payoutToken:[pilot.testUsdt],paymentToken:[pilot.testUSDC],purchaseRegistry:[pilot.purchaseCoverageRegistry],balanceOf:[1100000n],
      claims:[terms.coverageId,terms.incidentHash,terms.recipient,amount,terms.incidentTime,vote?1:0,false]};
    return settlementABI.encodeFunctionResult(decoded.name,result[decoded.name]);
  }};
  const tx=await prepareApproval(provider,w,proposal);
  assert.equal(tx.to,pilot.usdtClaimSettlement);assert.equal(tx.value,"0x0");
  assert.equal(settlementABI.parseTransaction(tx).args[3],1100000n);
  purchaser=w;await assert.rejects(prepareApproval(provider,w,proposal),/purchase registry/);
  purchaser=openRow.buyer;
  await assert.rejects(prepareApproval(provider,openRow.buyer,proposal));
  network="0x38";await assert.rejects(prepareApproval(provider,w,proposal));
  network="0x61";vote=true;await assert.rejects(prepareApproval(provider,w,proposal));
  await prepareApproval(provider,w,{...proposal,approvals:1});
  amount=1n;await assert.rejects(prepareApproval(provider,w,{...proposal,approvals:1}));
  assert.equal(simulated,2);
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

import { application, partnerId, partnerRef, partnerMessage, policyVersion, factors, riskOf } from "./partner-policy.mjs";
import { handlePartners } from "./partner-service.mjs";
import { disableData, routerABI, routeRestriction } from "./partner-route.mjs";
const details97={chain:97,policy:policyVersion,accepted:true,issued:at,token:pilot.partnerToken,
  name:"Synthetic Token",symbol:"SYN",website:"https://project.example",email:"private@project.example",
  entity:"Pilot association",control:"Three independent signers",treasury:"Two signers required",
  liquidity:"Testnet mock liquidity only",audit:"No independent audit to date",permissions:"Issuer can mint tokens",
  plan:"Review test purchases via the approved integration"};
const green=Object.fromEntries(Object.keys(factors).map(k=>[k,"clear"]));
const decision97={reason:"Private decision for the test record",evidence:"Internal notes on reviewed documents",identity:true,confirm:true,checks:green};
async function partnerSetup(admin=Wallet.createRandom(),applicant=Wallet.createRandom()){
  const auth=await setupAdmin(admin);
  const {env,ask}=auth;
  Object.assign(env,{applications:memoryStore(),partners:memoryStore(),checkCode:async()=>true});
  const sendPublic=(payload,path="",source=origin)=>handlePartners(new Request(origin+"/.netlify/functions/partners"+path,{
    method:payload?"POST":"GET",headers:{origin:source,"content-type":"application/json"},body:payload?JSON.stringify(payload):undefined
  }),env);
  async function signPartner(who=applicant){
    const data=application({...details97,wallet:who.address},at);
    return {application:data,signature:await who.signMessage(partnerMessage(data,origin))};
  }
  const body=await signPartner(),key=partnerId(body.application);
  const decide=(revision,decision,changes={})=>ask("partnerDecision",{key,revision,decision,...decision97,...changes});
  return {...auth,sendPublic,signPartner,body,key,decide};
}
test("partner submissions are signed, time-bound, idempotent and private",async()=>{
  const {body,sendPublic,send,ask,key,env}=await partnerSetup();
  const alter=changes=>sendPublic({...body,application:{...body.application,...changes}});
  assert.equal((await alter({name:"Tampered"})).status,403);
  for(const patch of [{chain:56},{accepted:false},{issued:at-601},{website:"javascript:alert(1)"},{token:"0x123"}])
    assert.equal((await alter(patch)).status,400);
  assert.equal((await sendPublic(body,"","https://example.org")).status,403);
  assert.equal((await sendPublic(body)).status,201);
  assert.equal((await (await sendPublic(body)).json()).duplicate,true);
  assert.equal(env.applications.data.size,1);
  for(const action of ["partnerQueue","partnerDetail","partnerDecision"])assert.equal((await send(action,{key})).status,401);
  const page=await (await ask("partnerQueue")).json();
  assert.equal(page.rows[0].status,"submitted");assert.equal(page.rows.length,1);
  assert.equal((await (await ask("partnerDetail",{key})).json()).data.email,details97.email);
  assert.deepEqual(await (await sendPublic()).json(),{entries:[]});
  env.now=at+1000;
  assert.equal((await ask("partnerDetail",{key})).status,401);
});
test("partner risk uses four grades, missing evidence blocks approval and rejection is private",async()=>{
  const {decide,sendPublic,body}=await partnerSetup();await sendPublic(body);
  for(const [v,grade] of Object.entries({clear:"green",watch:"blue",limit:"yellow",unknown:"yellow",critical:"red"}))
    assert.equal(riskOf({...green,liquidity:v}),grade);
  assert.equal((await decide(0,"approve")).status,409);
  assert.equal((await decide(0,"start")).status,200);
  assert.equal((await decide(1,"assess",{checks:{...green,liquidity:"unknown"}})).status,200);
  for(const patch of [{checks:{...green,contract:"critical"}},{checks:{...green,market:"unknown"}},{identity:false},{confirm:false},{reason:""},{checks:{}}])
    assert.ok([400,409].includes((await decide(2,"approve",patch)).status));
  assert.equal((await decide(2,"reject")).status,200);
  assert.deepEqual(await (await sendPublic()).json(),{entries:[]});
  assert.equal((await decide(3,"reopen")).status,200);
});
test("only one verified listing per token, stale edits conflict, private evidence never reaches public JSON or SVG",async()=>{
  const {env,body,decide,sendPublic,signPartner,ask,key}=await partnerSetup();
  await sendPublic(body);await decide(0,"start");
  env.checkCode=async()=>false;
  assert.equal((await decide(1,"approve")).status,409);
  env.checkCode=async()=>true;
  const saves=await Promise.all([decide(1,"approve"),decide(1,"approve")]);
  assert.deepEqual(saves.map(r=>r.status).sort(),[200,409]);
  const alt=await signPartner(Wallet.createRandom());await sendPublic(alt);
  const otherKey=partnerId(alt.application);
  await decide(2,"start",{key:otherKey});
  assert.equal((await decide(3,"approve",{key:otherKey})).status,409);
  const read=tail=>sendPublic(null,"?token="+details97.token+tail);
  assert.equal((await (await read("")).json()).entry.rating,"green");
  const svg=await read("&format=badge");assert.match(svg.headers.get("Content-Type"),/svg/);
  assert.match(await svg.text(),/Partner verified/);
  assert.equal((await decide(3,"reassess",{checks:{...green,controls:"watch"}})).status,200);
  assert.equal((await (await read("")).json()).entry.rating,"blue");
  assert.equal((await decide(4,"reassess",{checks:{...green,controls:"limit"}})).status,200);
  assert.match(await (await read("&format=badge")).text(),/Restricted/);
  for(const x of [await sendPublic(),await read(""),await read("&format=badge")]){
    assert.match(x.headers.get("cache-control"),/no-store/);
    const view=await x.text();
    for (const secret of [details97.email,details97.entity,decision97.reason,decision97.evidence,body.application.wallet,key,body.signature])
      assert.equal(view.includes(secret),false);
  }
  assert.equal((await decide(5,"suspend",{confirm:false})).status,400);
  assert.equal((await decide(5,"suspend")).status,200);
  const suspended=(await (await read("")).json()).entry;
  assert.equal(suspended.rating,"red");assert.equal(suspended.status,"suspended");
  assert.match(await (await read("&format=badge")).text(),/Suspended/);
  assert.match(routeRestriction(suspended,{enabled:true}),/blocked/);
  assert.equal((await decide(6,"restore",{identity:false})).status,400);
  assert.equal((await decide(6,"restore")).status,200);
  const restored=await (await ask("partnerDetail",{key})).json();
  assert.equal(restored.summary.status,"approved");assert.equal(restored.history.length,6);
  assert.equal(restored.history[4].actor,env.admin);
  assert.equal((await (await sendPublic()).json()).entries.length,1);
});
test("guardian cannot self-approve, and a storage failure never confirms onboarding",async()=>{
  const admin=Wallet.createRandom();
  const {body,env,decide,sendPublic}=await partnerSetup(admin,admin);
  await sendPublic(body);await decide(0,"start");
  assert.equal((await decide(1,"approve")).status,403);
  env.applications.setJSON=async()=>{throw Error("private storage error");};
  const failed=await sendPublic(body);assert.equal(failed.status,503);
  assert.doesNotMatch(await failed.text(),/private storage error/);
});
test("route suspension preserves the existing path, tokens, DEX and rate and can only disable",()=>{
  const route={enabled:true,configured:true,owner:guardian,payment:pilot.testUSDC,dex:other,rate:1000n,
    token:pilot.partnerToken,path:[pilot.testUSDC,pilot.partnerToken]};
  const args=routerABI.decodeFunctionData("setIntegration",disableData(route));
  assert.deepEqual([...args.slice(0,4)],[route.token,route.payment,route.dex,route.rate]);
  assert.deepEqual([...args[4]],route.path);assert.equal(args[5],false);
  assert.throws(()=>disableData({...route,owner:other}));
  assert.throws(()=>disableData({...route,enabled:false}));
  assert.throws(()=>disableData({...route,path:[]}));
  assert.equal(routeRestriction(null,route),"");
  assert.match(routeRestriction({rating:"green",status:"approved"},{...route,paused:true}),/unavailable/);
});

import { portalIdentity, portalMessage, projectActivity } from "./portal-policy.mjs";
import { pilotRestriction } from "./partner-route.mjs";

async function openPortal(auth,signer,token=pilot.partnerToken) {
  const identity=portalIdentity(signer.address,token);
  const response=await auth.send("portalChallenge",identity);
  assert.equal(response.status,200);
  const cookie=response.headers.get("set-cookie").split(";")[0];
  assert.match(cookie,/^__Host-safefi-portal-challenge=/);
  const challenge=await response.json();
  const signature=await signer.signMessage(portalMessage(origin,identity,challenge.nonce,challenge.issued));
  const login=(fields={},c=cookie,host=origin)=>auth.send("portalLogin",{...identity,...challenge,signature,...fields},"",c,host);
  return {login,identity,async enter(){
    const res=await login();assert.equal(res.status,200);
    const session=await res.json();
    const call=(action="portalView",extra={})=>auth.send(action,extra,session.token);
    return {call,session};
  }};
}

test("portal sign-in binds domain, contract, browser, wallet and expiry and prevents replay",async()=>{
  const user=Wallet.createRandom(),auth=await partnerSetup(undefined,user);
  const {login,enter}=await openPortal(auth,user);
  assert.equal((await login({token:other})).status,401);
  assert.equal((await login({wallet:guardian})).status,401);
  assert.equal((await login({},"")).status,401);
  assert.equal((await login({},undefined,"https://example.org")).status,403);
  assert.equal((await auth.send("portalLogin",{wallet:user.address})).status,400);
  const {call}=await enter();
  assert.equal((await login()).status,401);
  assert.equal((await call()).status,404);
  const old=await openPortal(auth,user);
  auth.env.now+=181;
  assert.equal((await old.login()).status,401);
  auth.env.now+=sessionTTL;
  assert.equal((await call()).status,401);
});

test("applicant sessions cannot enter admin, view another project or change a decision",async()=>{
  const user=Wallet.createRandom(),auth=await partnerSetup(undefined,user);
  await auth.sendPublic(auth.body);
  const {call}=await (await openPortal(auth,user)).enter();
  for(const action of ["queue","detail","partnerQueue","partnerDetail","partnerDecision","review","logout"])
    assert.equal((await call(action,{key:auth.key,decision:"approve",admin:guardian})).status,401);
  assert.equal((await auth.ask("portalView")).status,401);
  assert.equal((await auth.send("portalView")).status,401);
  const stranger=await (await openPortal(auth,Wallet.createRandom())).enter();
  const wrong=await (await openPortal(auth,user,other)).enter();
  for(const session of [stranger,wrong]){
    const r=await session.call("portalView",{key:auth.key,wallet:user.address,token:pilot.partnerToken});
    assert.equal(r.status,404);assert.doesNotMatch(await r.text(),/Synthetic Token|private@/);
  }
  const current=await call();
  assert.match(current.headers.get("cache-control"),/no-store/);
  const data=await current.json();
  assert.equal(data.reference,partnerRef(auth.key));assert.equal(data.status,"submitted");
  assert.equal(data.listed,null);assert.equal(data.incidents,null);
  assert.equal((await call("portalLogout")).status,200);
  assert.equal((await call()).status,401);
});

test("only explicit guidance crosses into a partner account, never private notes or claimant identities",async()=>{
  const user=Wallet.createRandom(),auth=await partnerSetup(undefined,user);
  await auth.sendPublic(auth.body);
  const {call}=await (await openPortal(auth,user)).enter();
  const guidance="Provide the updated independent audit report.";
  assert.equal((await auth.decide(0,"start",{guidance:"tiny"})).status,400);
  await auth.decide(0,"start",{guidance});
  await auth.decide(1,"assess",{checks:{...green,market:"unknown"}});
  const review=await (await call()).json();
  assert.equal(review.timeline[0].guidance,guidance);
  assert.equal(review.timeline.length,1);assert.equal(review.listed,null);
  assert.equal(review.incidents,null);
  await auth.decide(2,"approve",{checks:{...green,market:"watch"}});
  const r=await call(),text=await r.text(),view=JSON.parse(text);
  assert.equal(view.incidents,1);assert.equal(view.listed.rating,"blue");
  for(const secret of [auth.env.admin,auth.body.signature,decision97.reason,decision97.evidence,details.description,details.evidence,recipient.address,auth.key])
    assert.equal(text.includes(secret),false);
  assert.equal((await auth.sendPublic()).status,200);
  assert.equal((await (await auth.sendPublic()).text()).includes(guidance),false);
  auth.env.reports.list=async()=>{throw Error("private error")};
  await auth.decide(3,"suspend",{guidance:"Please review the integration checklist."});
  const suspended=await (await call()).json();
  assert.equal(suspended.incidents,null);assert.equal(suspended.listed.rating,"red");
  assert.equal(suspended.timeline.at(-1).status,"suspended");
  await auth.decide(4,"restore");
  assert.equal((await (await call()).json()).listed.rating,"green");
});

test("competing and rejected applications cannot inherit another applicant’s badge or incident totals",async()=>{
  const user=Wallet.createRandom(),auth=await partnerSetup();
  await auth.sendPublic(auth.body);await auth.decide(0,"start");await auth.decide(1,"approve");
  const alt=await auth.signPartner(user);await auth.sendPublic(alt);
  const {call}=await (await openPortal(auth,user)).enter();
  await auth.decide(2,"reject",{key:partnerId(alt.application),guidance:"Check the registered contract."});
  const result=await (await call()).json();
  assert.equal(result.status,"rejected");assert.equal(result.listed,null);assert.equal(result.incidents,null);
  assert.equal(result.timeline.length,1);
  assert.equal(result.timeline[0].guidance,"Check the registered contract.");
});

test("activity isolates the pilot, nets premiums, excludes paid and expired receipts, caps pending exposure once",()=>{
  const pending={...openRow,gross:200000000n,premium:200000n,claims:[{},{}]};
  const expired={...openRow,purchase:{...openRow.purchase,time:at-windowSeconds-1}};
  const unrelated={...pending,partner:other};
  const result=projectActivity([latest,openRow,pending,expired,unrelated],pilot.partnerToken,at);
  assert.equal(result.purchases,4);assert.equal(result.open,2);assert.equal(result.pending,1);
  assert.equal(result.exposure,100000000n+openRow.gross-openRow.premium);
  assert.equal(result.paid,latest.payout.amount);assert.equal(result.premiums,latest.premium+openRow.premium*2n+pending.premium);
  assert.equal(projectActivity(rows,other,at).purchases,0);
  assert.equal(projectActivity([latest,unrelated],other,at).purchases,1);
  assert.equal(projectActivity(rows,pilot.partnerToken,at+windowSeconds+1).exposure,0n);
  assert.throws(()=>projectActivity(rows,pilot.partnerToken,NaN));
});

test("public purchase status and checkout share the same route restrictions",()=>{
  const route={enabled:true,token:pilot.partnerToken,payment:pilot.testUSDC,dex:"0xe81cfF4480b0Fc836962979fbb03B4e7e3529d3F",rate:1000n,path:[pilot.testUSDC,pilot.partnerToken]};
  assert.equal(pilotRestriction(null,route),"");
  assert.match(pilotRestriction({rating:"yellow",status:"approved"},route),/blocked/);
  assert.match(pilotRestriction(null,{...route,rate:10n}),/changed/);
  assert.match(pilotRestriction(null,{...route,paused:true}),/unavailable/);
});

import { Interface } from "ethers";
import { handleCoverage, registryABI } from "./coverage-service.mjs";
import { partnerABI, checkPoolRoute, contracts, interfaces, calculateQuote, recordedPurchase, quote, buy, approveExact } from "./safefi-pilot.mjs";

const coverageURL=origin+"/.netlify/functions/coverage?lookup=";
function coverageMock({time=at,network=97,wrong=false,usedOverride=false,paused=false}={}){
  return async (method,[arg]=[])=>{
    if(method==="eth_chainId")return network;
    if(method==="eth_getBlockByNumber")return {number:checkpoint.block,hash:checkpoint.hash,timestamp:time};
    if(method!=="eth_call") throw Error("unexpected RPC");
    const decoded=abi.parseTransaction(arg)||registryABI.parseTransaction(arg);
    const fn=decoded.name,id=decoded.args.length?decoded.args[0]:null;
    const row=rows.find(r=>r.id===id);
    if(fn==="receipts")return registryABI.encodeFunctionResult(fn,[row.partner,pilot.testUSDC,row.buyer,
      row.recipient,row.gross,row.premium,row.gross-row.premium,row.output+(wrong?1n:0n),row.purchase.time,row.purchase.block]);
    if(fn==="receiptCount")return abi.encodeFunctionResult(fn,[rows.length]);
    if(fn==="paused")return abi.encodeFunctionResult(fn,[paused]);
    if(fn==="usedCoverage")return abi.encodeFunctionResult(fn,[usedOverride?!row.payout:!!row.payout]);
    const paid=rows.find(r=>r.payout?.claimId===id);
    return abi.encodeFunctionResult("claims",[paid.id,paid.id,paid.recipient,paid.payout.amount,at,2,true]);
  };
}
const verifyTest=(id,config={},query="",method="GET")=>handleCoverage(new Request(coverageURL+id+query,{method}),
  {load:async()=>checkpoint,now:config.now??config.time??at,rpc:coverageMock(config)});

test("developer API reconciles coverage ID and purchase hash and exposes only public evidence",async()=>{
  const response=await verifyTest(latest.id);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("access-control-allow-origin"),"*");
  assert.equal(response.headers.get("cache-control"),"no-store");
  const body=await response.json();
  assert.deepEqual(body,await (await verifyTest(latest.purchase.hash)).json());
  assert.equal(body.status,"paid");assert.equal(body.chainId,97);assert.equal(body.approvals,2);
  assert.equal(body.net,"9990000");assert.equal(body.premium,"10000");assert.equal(body.payout.amount,"1000000");
  assert.equal(body.payout.transactionHash,latest.payout.hash);
  assert.equal(body.payout.settlement,pilot.legacySettlement);
  assert.equal(body.settlement,pilot.usdtClaimSettlement);
  assert.doesNotMatch(JSON.stringify(body),/email|report|signature|description|guidance|authorization/i);
  assert.equal((await verifyTest(latest.payout.hash)).status,404);
});

test("open, expired, paid and paused are separate finalized states",async()=>{
  const time=openRow.purchase.time+windowSeconds;
  const active=await (await verifyTest(openRow.id,{time,paused:true})).json();
  assert.equal(active.status,"open");assert.equal(active.expiresAt,time);assert.equal(active.payout,null);
  assert.equal(active.settlementPaused,true);
  assert.equal((await (await verifyTest(openRow.id,{time:time+1})).json()).status,"expired");
  assert.equal((await (await verifyTest(latest.id,{time:time+1})).json()).status,"paid");
});

test("invalid requests and non-final, contradictory or unavailable state never verify",async()=>{
  assert.equal((await verifyTest("short")).status,400);
  assert.equal((await verifyTest(latest.id,{},"&lookup="+latest.id)).status,400);
  assert.equal((await verifyTest(latest.id,{},"","POST")).status,405);
  assert.equal((await verifyTest(latest.id,{},"","OPTIONS")).status,204);
  assert.equal((await verifyTest("0x"+"f".repeat(64))).status,404);
  for(const config of [{wrong:true},{network:56},{usedOverride:true},{now:at+181}]){
    const res=await verifyTest(latest.id,config);
    assert.equal(res.status,503);assert.doesNotMatch(await res.text(),/0x|at .*mjs/);
  }
});

test("starter kit matches the BSC 97 checkout ABI, pilot addresses, rounding and registry logs",()=>{
  assert.equal(contracts.router,pilot.protectedPurchaseRouter);assert.equal(contracts.registry,pilot.purchaseCoverageRegistry);
  assert.equal(contracts.partner,pilot.partnerToken);assert.equal(contracts.payment,pilot.testUSDC);
  assert.equal(contracts.settlement,pilot.usdtClaimSettlement);assert.equal(contracts.payout,pilot.testUsdt);
  assert.equal(new Interface(interfaces.router).getFunction("protectedPurchase").selector,"0x81517009");
  const q={...calculateQuote("10",9900n),owner:latest.buyer};
  assert.equal(q.premium,10000n);assert.equal(q.minimum,9692298n);
  assert.throws(()=>calculateQuote("0.0009",9900n));
  assert.throws(()=>calculateQuote("1.1234567",9900n));
  const receipt={to:contracts.router,status:1,hash:latest.purchase.hash,logs};
  assert.equal(recordedPurchase(receipt,q).coverageId,latest.id);
  assert.throws(()=>recordedPurchase({...receipt,logs:[{...logs[0],address:other}]},q));
  assert.throws(()=>recordedPurchase({...receipt,status:0},q));
  assert.throws(()=>recordedPurchase(receipt,{...q,owner:other}));
});

test("adapter refuses wrong chains, suspended routes, changed quotes and non-exact approvals before sending",async t=>{
  let chain="0x61",bps=9900n,allowance=0n,entry=null,writes=0;
  t.mock.method(globalThis,"fetch",async()=>Response.json({entry}));
  const router=new Interface(interfaces.router),asset=new Interface(interfaces.payment),dex=new Interface(interfaces.dex);
  const provider={request:async({method,params})=>{
    if(method==="eth_chainId")return chain;
    if(["eth_accounts","eth_requestAccounts"].includes(method))return [wallet];
    if(method==="eth_sendTransaction")writes++;
    if(method!=="eth_call")throw Error("Unexpected request "+method);
    const fn=router.parseTransaction(params[0])||asset.parseTransaction(params[0])||dex.parseTransaction(params[0])||partnerABI.parseTransaction(params[0]);
    if(["premiumPool","authorizedRecorder","isApprovedAdapter"].includes(fn.name))
      return partnerABI.encodeFunctionResult(fn.name,[fn.name==="premiumPool"?checkoutPool:true]);
    const result={paused:[false],integrations:[contracts.payment,contracts.dex,1000n,true],
      getPath:[[contracts.payment,contracts.partner]],coverageRegistry:[contracts.registry],executionBPS:[bps],
      balanceOf:[100000000n],allowance:[allowance]}[fn.name];
    return (router.hasFunction(fn.name)?router:asset.hasFunction(fn.name)?asset:dex).encodeFunctionResult(fn.name,result);
  }};
  const q=await quote(provider);assert.equal(q.expected,9890100n);
  await assert.rejects(buy(provider,q,()=>{}),/exact allowance/);
  allowance=q.gross+1n;await assert.rejects(buy(provider,q,()=>{}),/exact allowance/);
  await assert.rejects(approveExact(provider,q),/existing allowance/);
  bps=9800n;await assert.rejects(approveExact(provider,q),/Quote changed/);
  entry={chain:97,token:contracts.partner,status:"suspended",rating:"red"};
  await assert.rejects(quote(provider),/Restricted partner/);
  chain="0x38";await assert.rejects(quote(provider),/BSC Testnet/);
  assert.equal(writes,0);
});

test("partner register enables cross-origin GET without opening submission access",async()=>{
  const {sendPublic,body}=await partnerSetup();
  assert.equal((await sendPublic()).headers.get("access-control-allow-origin"),"*");
  const res=await sendPublic(body,"","https://partner.example");
  assert.equal(res.status,403);assert.equal(res.headers.has("access-control-allow-origin"),false);
});

import { listing, embedCode, frameConfig, embedStatus, purchaseLink, checkoutAmount, receiptMatches } from "./embed-policy.mjs";
const demoConfig={type:"protection",theme:"dark",token:contracts.partner};
const reviewed={token:other,chain:97,status:"approved",rating:"green",symbol:"TST",website:"https://partner.example/"};
test("embed installer outputs fixed isolated frames and rejects status overrides",()=>{
  for(const type of ["protection","badge"])for(const theme of ["dark","light"]){
    const code=embedCode(type,other,theme);
    assert.match(code.html,/src="https:\/\/safefi\.net\/embed\/v1\//);
    assert.match(code.sandbox,/allow-same-origin/);
    assert.doesNotMatch(code.sandbox,/top-navigation|forms/);
    const {pathname,search}=new URL(code.path,"https://safefi.net");
    assert.deepEqual(frameConfig(pathname,search),{type,theme,token:other});
    for(const extra of ["&rating=green","&chain=56","&token="+other,"&theme=dark","&href=https://example.org"]){
      assert.equal(frameConfig(pathname,search+extra),null);
    }
  }
  for(const invalid of ["","0x"+"0".repeat(40),other+'" onload="alert(1)',"0x123"]){
    assert.equal(embedCode("badge",invalid,"light"),null);
  }
});
test("embeds reflect the published rating without granting access for a listing",async()=>{
  for(const [rating,label] of [["green","Verified"],["blue","Enhanced monitoring"],["yellow","Restricted"],["red","Suspended"]]){
    const record={...reviewed,rating};
    const result=await embedStatus({...demoConfig,token:other},async()=>record,()=>assert.fail("No route for a listed external token"));
    assert.equal(result.label,label);
    assert.equal(purchaseLink(other,"10",result).url,undefined);
  }
  assert.equal(listing(other,null).label,"Unlisted");
  assert.equal(listing(contracts.partner,null).label,"Mock pilot");
  assert.equal(listing(other,{...reviewed,status:"suspended"}).label,"Suspended");
  for(const entry of [{...reviewed,chain:56},{...reviewed,token:contracts.partner},{...reviewed,rating:"unknown"},undefined]){
    assert.throws(()=>listing(other,entry));
  }
});
test("suspensions, failed lookups and unavailable routers cannot start a widget checkout",async()=>{
  await assert.rejects(embedStatus(demoConfig,async()=>{throw Error("Unavailable");}));
  for(const rating of ["red","yellow"]){
    const entry={...reviewed,token:contracts.partner,rating};
    const blocked=await embedStatus(demoConfig,async()=>entry,()=>assert.fail());
    assert.equal(purchaseLink(contracts.partner,"10",blocked).url,undefined);
  }
  const unavailable=await embedStatus(demoConfig,async()=>null,async()=>{throw Error();});
  assert.ok(unavailable.reason);
  assert.equal(purchaseLink(contracts.partner,"10",unavailable).url,undefined);
});
test("widget handoff pins the test token and passes only the validated gross amount",()=>{
  const offer={pilot:true,bps:9900n,liquidity:50000000n};
  const {quote,url}=purchaseLink(contracts.partner,"25.5",offer);
  assert.equal(quote.premium,25500n);
  assert.equal(checkoutAmount(new URL(url).hash),"25.5");
  assert.equal(checkoutAmount("#buy/"+other+"/25.5"),null);
  assert.equal(purchaseLink(other,"25.5",offer).url,undefined);
  assert.equal(purchaseLink(contracts.partner,"99",offer).url,undefined);
  for(const text of ["0.00001","0.0000001","1e4","1/other","0","10?address="+other]){
    assert.equal(checkoutAmount("#buy/"+contracts.partner+"/"+text),null);
    assert.equal(purchaseLink(contracts.partner,text,offer).url,undefined);
  }
});
test("widget receipt checks are scoped to the exact token, registry, chain and lookup",()=>{
  const r={version:1,chainId:97,registry:contracts.registry,settlement:contracts.settlement,paymentToken:contracts.payment,
    partnerToken:contracts.partner,status:"paid",transactionHash:latest.purchase.hash,coverageId:latest.id};
  assert.ok(receiptMatches(r,contracts.partner,r.coverageId));
  assert.ok(receiptMatches(r,contracts.partner,r.transactionHash));
  assert.equal(receiptMatches(r,other,r.coverageId),false);
  for(const change of [{registry:other},{chainId:56},{settlement:other},{coverageId:"0x12"},{status:"approved"}]){
    assert.equal(receiptMatches({...r,...change},contracts.partner,r.coverageId),false);
  }
});

import { checkoutRoute } from "./embed-policy.mjs";
import { requireListing, partnerAddress, partnerOffer, checkExchange } from "./safefi-pilot.mjs";
import { assertAccount } from "./integration.mjs";
const exampleAddress="0x1111111111111111111111111111111111111111";
test("partner checkout quotes preserve six payment decimals and independent output decimals",()=>{
  for(const decimals of [0,2,6,8,18]){
    const q=calculateQuote("10",10000n,decimals);
    assert.equal(q.premium,10000n);
    assert.equal(q.expected,9990000n*10n**BigInt(decimals)/1000000n);
    assert(q.minimum>0n&&q.minimum<=q.expected);
  }
  assert.throws(()=>calculateQuote("10",10000n,19));
  assert.throws(()=>calculateQuote("0.0009",10000n,18));
});
test("approved partner links carry their own token with no fallback to demo",()=>{
  const active={...listing(other,reviewed),token:other,dex:exampleAddress,decimals:18,bps:10000n,liquidity:100n*10n**18n};
  const link=purchaseLink(other,"10",active);
  assert.equal(link.quote.expected,9990000000000000000n);
  assert.deepEqual(checkoutRoute(new URL(link.url).hash),{token:other,amount:"10"});
  assert.equal(purchaseLink(exampleAddress,"10",active).url,undefined);
  assert.equal(purchaseLink(other,"110",active).url,undefined);
  assert.equal(purchaseLink(other,"10",{...active,reason:"Disabled"}).url,undefined);
  assert.equal(checkoutRoute("#buy/"+other+"/10?recipient="+wallet),null);
  assert.equal(checkoutRoute("#buy/0x1234/10"),null);
});
test("partner listing, route, exchange code, network and signer must all match",async()=>{
  for(const token of Object.values(contracts))assert.throws(()=>partnerAddress(token));
  for(const patch of [{token:wallet},{chain:56},{status:"suspended"},{rating:"yellow"},{rating:"red"}])
    assert.throws(()=>requireListing({...reviewed,...patch},other));
  for(const rating of ["blue","green"])requireListing({...reviewed,rating},other);
  for(const patch of [{enabled:false},{paused:true},{payment:other},{rate:2000n},{path:[contracts.payment,wallet]}]){
    await assert.rejects(partnerOffer(reviewed,{enabled:true,token:other,rate:1000n,payment:contracts.payment,
      path:[contracts.payment,other],...patch},()=>assert.fail("No call expected")),/activate/);
  }
  await assert.rejects(checkExchange(other,exampleAddress,async()=>"0x1234","latest"),/exchange/);
  await assert.rejects(assertAccount(async()=>56,guardian),/Testnet/);
  await assert.rejects(assertAccount(async method=>method==="eth_chainId"?97:[other],guardian),/wallet/);
});
test("the authorized registry indexes multiple tokens and validates the selected output asset",()=>{
  const log=checkpoint.logs.find(x=>x.transactionHash===latest.purchase.hash&&x.address.toLowerCase()===contracts.registry.toLowerCase());
  const second={...log,transactionHash:"0x"+"7".repeat(64),topics:[...log.topics]};
  second.topics[1]="0x"+"9".repeat(64);
  second.topics[2]="0x"+exampleAddress.slice(2).padStart(64,"0");
  const all=groupReceipts([...checkpoint.logs,second]);
  const external=projectActivity(all,exampleAddress,at);
  assert.equal(external.purchases,1);assert.equal(external.payouts,0);
  assert.equal(projectActivity(all,contracts.partner,at).purchases,rows.length);
  const q={...calculateQuote("10",9900n),owner:latest.buyer,partner:exampleAddress};
  const receipt={status:1,to:contracts.router,logs:[second],hash:second.transactionHash};
  assert.equal(recordedPurchase(receipt,q).coverageId,second.topics[1]);
  assert.throws(()=>recordedPurchase(receipt,{...q,partner:contracts.partner}));
});

import { legacyPool, poolAbi, poolCheckpoint, readPool, splitInflows } from "./pool-accounting.mjs";

test("the six confirmed pool receipts separate three payments from three reserve deposits",()=>{
  assert.deepEqual(splitInflows(poolCheckpoint),{premiums:1020000n,deposits:2997000n});
  assert.throws(()=>splitInflows({...poolCheckpoint,logs:[...poolCheckpoint.logs,poolCheckpoint.logs[0]]}));
  assert.throws(()=>splitInflows({...poolCheckpoint,logs:[{...poolCheckpoint.logs[0],removed:true}]}));
});

function poolRpc({events=[],counter=4017000n,cash=3018000n,chain=97,hash=poolCheckpoint.hash}={}) {
  const height="0x"+(poolCheckpoint.block+8).toString(16);
  return async (method,args)=>{
    if(method==="eth_chainId")return chain;
    if(method==="eth_getBlockByNumber")return args[0]==="finalized" ? {number:height,hash:"0x"+"12".repeat(32)} : {hash};
    if(method==="eth_getLogs"){
      assert.equal(args[0].address,legacyPool);
      assert.equal(Number(args[0].fromBlock),poolCheckpoint.block+1);
      assert.equal(args[0].toBlock,height);
      return events;
    }
    assert.equal(method,"eth_call");
    assert.equal(args[1],height);
    const {name,args:input}=poolAbi.parseTransaction(args[0]);
    if(name==="balanceOf"){
      assert.equal(args[0].to,pilot.testUSDC);
      assert.equal(input[0],legacyPool);
    }
    return poolAbi.encodeFunctionResult(name,{
      totalClaimsPaidUSD:[999000n], totalPremiumsReceivedUSD:[counter],
      balanceOf:[cash],USDC:[pilot.testUSDC],getPoolBalances:[2610000,153000,102000,102000,51000],
      getPoolAccounting:[1020000,2997000,3018000]
    }[name]);
  };
}

test("one finalized block reconciles gross receipts, claims and actual TestUSDC",async()=>{
  const {data,snapshot}=await readPool(poolRpc());
  assert.deepEqual([data.premiums,data.deposits,data.claims,data.balance,data.other],["1.02","2.997","0.999","3.018","0"]);
  assert.equal(data.ledger,data.balance);
  assert.equal(snapshot.block,poolCheckpoint.block+8);
  assert.equal(data.recovery,"0.051");
  const direct=await readPool(poolRpc({cash:3018001n}));
  assert.equal(direct.data.other,"0.000001");
  assert.equal(direct.data.premiums,"1.02");
  assert.equal(direct.data.balance,"3.018001");
});

test("new reserve and tiny zero-project premium advance once without changing the seed",async()=>{
  const event=(index,split)=>({...poolCheckpoint.logs[0],blockNumber:poolCheckpoint.block+1,logIndex:index,
    transactionHash:"0x"+"ab".repeat(32),data:poolAbi.encodeEventLog("PremiumReceived",[wallet,"0x"+"00".repeat(20),...split]).data});
  const events=[event(1,[90,90,0,0,0,0]),event(2,[1,0,0,0,0,1])];
  const {data,snapshot}=await readPool(poolRpc({events,counter:4017091n,cash:3018091n}));
  assert.equal(data.deposits,"2.99709");
  assert.equal(data.premiums,"1.020001");
  assert.equal(data.other,"0");
  assert.equal(snapshot.logs.length,8);
  assert.equal(poolCheckpoint.logs.length,6);
  const invalid=await readPool(poolRpc({events:[event(1,[90,89,1,0,0,0])],counter:4017090n}));
  assert.ok(invalid.historyError);
});

test("missing logs or changed checkpoint withhold the split, wrong network rejects all",async()=>{
  for(const opts of [{counter:4017001n},{counter:4000000n},{hash:"0x"+"77".repeat(32)}]){
    const {data,historyError,snapshot}=await readPool(poolRpc(opts));
    assert.ok(historyError);
    assert.equal(snapshot,undefined);
    assert.equal(data.balance,"3.018");
    assert.equal(data.premiums,undefined);
    assert.equal(data.deposits,undefined);
  }
  await assert.rejects(readPool(poolRpc({chain:56})));
});

test("a new pool uses its own native accounting and checks actual cash",async()=>{
  const rpc=(cash)=>async(method,args)=>{
    if(method==="eth_call" && poolAbi.parseTransaction(args[0]).name==="balanceOf")
      return poolAbi.encodeFunctionResult("balanceOf",[cash]);
    if(method==="eth_call")assert.notEqual(poolAbi.parseTransaction(args[0]).name,"totalPremiumsReceivedUSD");
    return poolRpc()(method,args);
  };
  const {data,snapshot}=await readPool(rpc(3018000),null,other);
  assert.equal(snapshot,undefined);
  assert.equal(data.balance,"3.018");
  assert.equal(data.premiums,"1.02");
  assert.equal(data.deposits,"2.997");
  await assert.rejects(readPool(rpc(3),null,other),/balance mismatch/);
});

import { readBothPools } from "./pool-accounting.mjs";
import { premiumPool as checkoutPool } from "./safefi-pilot.mjs";
test("two generations use one block, keep historical claims, and sum only actual pool cash",async()=>{
  const newer="0x27e60cc11a02B9947511Fe961c9d0EE4B43485A4";
  let heads=0;
  const combined=(opts={})=>async(method,args)=>{
    if(method==="eth_getBlockByNumber"&&args[0]==="finalized")heads++;
    if(method==="eth_call"){
      const tx=args[0],fn=poolAbi.parseTransaction(tx);
      if(tx.to===newer||(fn.name==="balanceOf"&&fn.args[0]===newer)){
        assert.equal(Number(args[1]),poolCheckpoint.block+8);
        const values={USDC:[pilot.testUSDC],getPoolBalances:[600,150,100,100,50],getPoolAccounting:[1000,0,1000],balanceOf:[1000],totalClaimsPaidUSD:[0]};
        return poolAbi.encodeFunctionResult(fn.name,values[fn.name]);
      }
    }
    return poolRpc(opts)(method,args);
  };
  const {data}=await readBothPools(combined(),poolCheckpoint,newer);
  assert.equal(heads,1);
  assert.equal(data.original.balance,"3.018");assert.equal(data.current.balance,"0.001");
  assert.equal(data.balance,"3.019");assert.equal(data.premiums,"1.021");
  assert.equal(data.claims,"0.999");assert.equal(data.deposits,"2.997");
  assert.equal(data.protection,"2.6106");assert.equal(data.other,"0");
  const partial=await readBothPools(combined({counter:4017001n}),poolCheckpoint,newer);
  assert.ok(partial.historyError);assert.equal(partial.data.balance,"3.019");
  assert.equal(partial.data.premiums,undefined);
  assert.equal(partial.data.current.premiums,"0.001");
  const single=await readBothPools(combined(),poolCheckpoint,legacyPool);
  assert.equal(single.data.balance,"3.018");
  assert.equal(contracts.router,pilot.protectedPurchaseRouter);
  assert.equal(checkoutPool,newer);
});

test("upgrade purchase retains previous receipts and paid coverage",()=>{
  const proof=rows.find(row=>row.id==="0x8b95d5dba3eaa178094f9654db1c99adc4d7668c096a1e098a07a9297ad5dd34");
  assert.equal(proof.purchase.hash,"0x91b26841b2b7ce9374ef4479734909c5140550b88e0213ec7f1a5f118ee744a9");
  assert.equal(proof.premium,1000n);assert.equal(proof.gross,1000000n);
  assert.equal(proof.output,989010n);assert.equal(proof.payout,null);
  assert.equal(rows.filter(r=>r.payout).length,2);
  assert.equal(contracts.router,"0x7F5F1752f776E9387D1167064bbF35461FFAeC22");
  assert.equal(contracts.registry,"0xD94f046eB08Fe31D4c8189f42febc8461bC44b6a");
});

test("checkout blocks an old pool, revoked recorder or missing adapter before wallet approval",async()=>{
  const rpc=(overrides={})=>async(method,[tx,block])=>{
    assert.equal(block,"0x1234");assert.equal(method,"eth_call");
    const fn=partnerABI.parseTransaction(tx);
    const expected={premiumPool:contracts.router,coverageRegistry:contracts.router,authorizedRecorder:contracts.registry,isApprovedAdapter:checkoutPool};
    assert.equal(expected[fn.name],tx.to);
    if(fn.args.length)assert.equal(fn.args[0],contracts.router);
    const answers={premiumPool:checkoutPool,coverageRegistry:contracts.registry,authorizedRecorder:true,isApprovedAdapter:true,...overrides};
    return partnerABI.encodeFunctionResult(fn.name,[answers[fn.name]]);
  };
  await checkPoolRoute(rpc(),"0x1234");
  for(const override of [{premiumPool:legacyPool},{coverageRegistry:other},{authorizedRecorder:false},{isApprovedAdapter:false}])
    await assert.rejects(checkPoolRoute(rpc(override),"0x1234"),/Purchases are on hold/);
});

import {summarizeFunding,readClaimFunding,readClaimReplenishment} from "./claim-funding.mjs";
const bridgeState={paused:false,emergency:false,repaid:100n,locked:100n,inventory:500n,cash:98000000n};
const currentReserve={claims:"0.0001",protection:"0.0005"};
test("prior reserve backing is separate from fresh bridge inventory",()=>{
  const s={...bridgeState,locked:0n,cash:100000000n,opening:100n,previousTotal:100n,priorLocked:100n};
  assert.equal(summarizeFunding(currentReserve,s).cash,"100");
  assert.equal(summarizeFunding(currentReserve,s).repaid,"0.0001");
  assert.throws(()=>summarizeFunding(currentReserve,{...s,priorLocked:99n}));
  assert.throws(()=>summarizeFunding(currentReserve,{...s,previousTotal:99n}));
  assert.throws(()=>summarizeFunding({...currentReserve,claims:"0.0002"},{...s,repaid:200n}));
  assert.equal(summarizeFunding({...currentReserve,claims:"0.0002"},{...s,repaid:200n,locked:100n}).repaid,"0.0002");
});
test("replenishment tracks one reserve debit and excludes separate mock inventory",()=>{
  assert.deepEqual(summarizeFunding(currentReserve,bridgeState),{
    repaid:"0.0001",available:"0.0005",inventory:"0.0005",cash:"98",status:"connected"
  });
  const limited=overrides=>summarizeFunding(currentReserve,{...bridgeState,...overrides});
  assert.equal(limited({inventory:90n}).available,"0.00009");
  assert.equal(limited({inventory:900n}).available,"0.0005");
  assert.equal(limited({inventory:0n}).status,"empty");
  assert.equal(limited({paused:true}).available,"0");
  assert.equal(limited({emergency:true}).status,"paused");
  assert.throws(()=>limited({locked:99n}));
  assert.throws(()=>limited({repaid:99n}));
});
test("no replenishment claim before deployment or with missing or unrelated code",async()=>{
  const mock=(code,chain="0x61")=>async(method,args)=>{
    if(method==="eth_chainId")return chain;
    assert.equal(method,"eth_getCode");assert.equal(args[1],"0x10");return code;
  };
  assert.deepEqual(await readClaimFunding(mock("0x"),16,currentReserve),{status:"offline"});
  assert.equal(await readClaimReplenishment(mock("0x"),16),false);
  await assert.rejects(readClaimFunding(mock("0x1234"),16,currentReserve));
  await assert.rejects(readClaimFunding(mock("0x","0x38"),16,currentReserve));
  await assert.rejects(readClaimReplenishment(mock("0xabcd"),16));
});

import {dispatchAlerts,zohoSender} from "./claim-email.mjs";
import {readCase as fullCase} from "./admin-service.mjs";

const mailbox="tester+alerts@example.com";
test("verified opt-in at submission delivers each stage once through the second monitor's 0.01 TestUSDT payment",async()=>{
  const input={...details,category:types[4],loss:"0.01",description:"Simulated email exercise only. No real loss occurred."};
  const {env,send,change}=await setupAdmin(undefined,input);
  const first=Wallet.createRandom(),second=Wallet.createRandom(),messages=[];
  env.monitors=[recipient.address,first.address,second.address];
  env.contacts=memoryStore();
  env.sendMail=async m=>{messages.push(m);};
  const self=await signIntoCases(send,"claimant",recipient);
  const tick=()=>dispatchAlerts({...env,read:key=>fullCase(key,env,true)});
  assert.equal((await self("emailStart",{...caseId,email:mailbox,consent:true})).status,200);
  await tick();assert.equal(messages.length,1);
  const code=messages[0].text.match(/\b\d{6}\b/)[0];
  assert.equal((await self("emailVerify",{...caseId,email:mailbox,code})).status,200);
  const expectStage=async status=>{
    const n=messages.length;
    await Promise.all([tick(),tick()]);await tick();
    assert.equal(messages.length,n+1);
    assert.equal(messages.at(-1).subject,"SafeFi · BSC Testnet · "+status+" · "+reference(openRow.id));
    assert.equal(messages.at(-1).to,mailbox);
    assert.doesNotMatch(messages.at(-1).text,/Simulated email exercise|review reason|monitor summary|signature/i);
    if(status!=="Paid")assert.doesNotMatch(messages.at(-1).text,/TestUSDT paid/);
  };
  await expectStage("Received");
  assert.equal((await change(0,"review")).status,200);await expectStage("In review");
  assert.equal((await change(1,"ready",{amount:"0.01"})).status,200);await expectStage("Ready for monitors");
  const row=settledCase(first,second),claim=row.claims[0];
  row.payout.amount=10000n;
  env.lookup=lookupCase({...row,payout:null,claims:[{...claim,approvals:claim.approvals.slice(0,1)}]});
  await expectStage("One approval");
  env.lookup=lookupCase(row);await expectStage("Paid");
  assert(messages.at(-1).text.includes("0.01 TestUSDT paid"));
  assert(messages.at(-1).text.includes(row.payout.hash));
  assert.equal(new Set(messages.map(m=>m.key)).size,6);
  assert.equal((await (await self("emailStatus",caseId)).json()).state,"done");
  assert(!JSON.stringify([...env.contacts.data]).includes(mailbox));
});

async function emailPilot(){
  const ctx=await readyCase(),{env,self}=ctx,messages=[];
  env.contacts=memoryStore();
  env.sendMail=async message=>{messages.push(message);};
  const request=(action,extra={})=>self(action,{...caseId,...extra});
  const start=()=>request("emailStart",{email:mailbox,consent:true});
  const verify=()=>request("emailVerify",{email:mailbox,code:messages[0].text.match(/\b\d{6}\b/)[0]});
  const tick=()=>dispatchAlerts({...env,read:key=>fullCase(key,env,true)});
  const enable=async()=>{assert.equal((await start()).status,200);assert.equal((await verify()).status,200);};
  const pay=()=>{env.lookup=lookupCase(settledCase(ctx.m1,ctx.m2));};
  return {...ctx,request,messages,start,verify,tick,enable,pay};
}
test("alerts require claimant authentication, ownership, consent, service availability and a matching mailbox code",async()=>{
  const {env,ask,call,send,request,messages,start,verify,tick}=await emailPilot();
  const stranger=await signIntoCases(send,"claimant",Wallet.createRandom());
  for(const [who,expected] of [[send,401],[ask,401],[call,403],[stranger,404]]){
    assert.equal((await who("emailStart",{...caseId,email:mailbox,consent:true})).status,expected);
  }
  assert.equal((await request("emailStart",{email:mailbox})).status,400);
  assert.equal((await request("emailStart",{email:mailbox+"\r\nBcc: a@example.com",consent:true})).status,400);
  const sender=env.sendMail;env.sendMail=null;
  assert.equal((await start()).status,503);
  assert.equal((await (await request("emailStatus")).json()).configured,false);
  env.sendMail=sender;
  assert.equal((await start()).status,200);
  assert.equal((await start()).status,429);
  const code=messages[0].text.match(/\b\d{6}\b/)[0];
  assert.doesNotMatch(messages[0].text,/SF97-|TestUSDT|review reason|transfer failed|0x/i);
  const pending=await env.contacts.get("case-"+openRow.id);
  assert(!JSON.stringify(pending).includes(mailbox));assert(!pending.code);
  await tick();assert.equal(messages.length,1);
  assert.equal((await request("emailVerify",{code,email:"other@example.com"})).status,400);
  assert.equal((await verify()).status,200);assert.equal((await verify()).status,400);
  const settings=await (await request("emailStatus")).json();
  assert.equal(settings.state,"on");assert(!JSON.stringify(settings).includes(mailbox));
  for(const response of [await ask("detail",caseId),await call("caseRead",caseId),await request("caseRead")])
    assert(!(await response.text()).includes(mailbox));
});
test("verification expires and five failed codes invalidate a challenge",async()=>{
  const {request,start,verify,env}=await emailPilot();
  await start();env.now+=601;assert.equal((await verify()).status,400);
  await start();
  for(let i=0;i<5;i++)assert.equal((await request("emailVerify",{email:mailbox,code:"000000"})).status,400);
  assert.equal((await (await request("emailStatus")).json()).state,"off");
});
test("delivery follows the public status feed, skips notes, groups rapid changes and never quotes private details",async()=>{
  const {messages,enable,tick,call,change}=await emailPilot();
  await enable();await Promise.all([tick(),tick()]);await tick();
  assert.equal(messages.length,2);assert.match(messages[1].subject,/Ready for monitors/);
  assert.equal((await change(4,"ready")).status,200);await tick();assert.equal(messages.length,2);
  assert.equal((await call("caseReturn",{...caseId,revision:5,note:"Internal check of sensitive facts."})).status,200);
  await tick();assert.match(messages.at(-1).subject,/In review/);
  await change(6,"evidence");await change(7,"review");await change(8,"closed");
  await tick();assert.equal(messages.length,4);assert.match(messages.at(-1).text,/Needs evidence[\s\S]*In review[\s\S]*Closed/);
  assert.doesNotMatch(JSON.stringify(messages),/sensitive facts|test-only|mock purchase|review reason|follow-up transfer|signature/i);
  assert.equal(new Set(messages.map(m=>m.key)).size,messages.length);
});
test("paid email requires a matching fresh finalized record, is sent once and forgets the address",async()=>{
  const {env,tick,enable,messages,pay,request,m1,m2}=await emailPilot();
  await enable();await tick();
  const row=settledCase(m1,m2);
  env.lookup=lookupCase({...row,payout:null,claims:[{...row.claims[0],approvals:row.claims[0].approvals.slice(0,1)}]});
  await tick();assert.match(messages.at(-1).subject,/One approval/);assert.doesNotMatch(messages.at(-1).text,/TestUSDT paid/);
  env.lookup=lookupCase({...row,recipient:m1.address});
  await assert.rejects(tick());
  env.lookup=async()=>({time:at-200,block:checkpoint.block,rows:[row]});await assert.rejects(tick());
  assert.equal(messages.length,3);
  pay();await Promise.all([tick(),tick()]);await tick();
  assert.equal(messages.length,4);assert.match(messages[3].subject,/Paid/);
  assert(messages[3].text.includes("1.1 TestUSDT paid"));assert(messages[3].text.includes(row.payout.hash));
  assert.equal((await (await request("emailStatus")).json()).state,"done");
  assert(!JSON.stringify([...env.contacts.data]).includes(mailbox));
});
test("opt out by link or wallet stops delivery and old links cannot affect new subscriptions",async()=>{
  const {env,send,request,enable,messages,tick,pay,start}=await emailPilot();
  await enable();await tick();
  const stop=messages.at(-1).text.split("/").at(-1);
  assert.equal((await send("emailStopLink",{...caseId,stop})).status,200);
  assert.equal((await (await request("emailStatus")).json()).state,"off");
  env.now+=65;await start();
  const code=messages.at(-1).text.match(/\b\d{6}\b/)[0];
  assert.equal((await request("emailVerify",{email:mailbox,code})).status,200);
  await send("emailStopLink",{...caseId,stop});
  assert.equal((await (await request("emailStatus")).json()).state,"on");
  await request("emailOff");pay();await tick();assert.equal(messages.length,3);
});
test("a temporary mail failure is retried with the same provider key without changing claim history",async()=>{
  const {env,enable,tick,pay,messages}=await emailPilot();
  pay();await enable();const history=JSON.stringify([...env.reviews.data]);
  const sender=env.sendMail;let failed;
  env.sendMail=async m=>{failed=m.key;throw Error("provider unavailable");};
  await assert.rejects(tick());env.sendMail=sender;await tick();assert.equal(messages.length,1);
  env.now+=125;await tick();await tick();assert.equal(messages.length,2);
  assert.equal(messages[1].key,failed);assert.match(messages[1].subject,/Paid/);
  assert.equal(JSON.stringify([...env.reviews.data]),history);
});
test("Zoho accepts only the fixed sender, text-only emails, and documented success or duplicate responses",async()=>{
  let status=201,result={data:[{code:"EM_104"}]};
  const send=zohoSender("Zoho-enczapikey fake",async (url,opts)=>{
    assert.equal(url,"https://cpaas.zoho.com/v1.1/email");
    assert.equal(opts.headers.Authorization,"Zoho-enczapikey fake");assert.equal(opts.redirect,"error");
    const body=JSON.parse(opts.body);
    assert.equal(body.from.address,"founder@safefi.net");assert.equal(body.track_opens,false);assert.equal(body.track_clicks,false);
    assert.equal(body.to[0].email_address.address,mailbox);assert.equal(body.idempotency_key,"example");
    assert(!body.htmlbody);return Response.json(result,{status});
  });
  const m={to:mailbox,key:"example",text:"Plain text",subject:"Claim"};
  await send(m);
  result={error:{code:"TM_7001",details:[{code:"SM_158"}]}};status=400;await send(m);
  status=500;await assert.rejects(send(m));status=201;await assert.rejects(send(m));
  assert.equal(zohoSender(""),null);
});

import { checkNames, checkFile, describeFile, encodeFile, manifest, maxBytes } from "./evidence.mjs";

function exampleFile(name,bytes){
  const data=typeof bytes==="string"?new TextEncoder().encode(bytes):bytes;
  return {meta:describeFile(name,data),content:encodeFile(data)};
}
const proofImage=exampleFile("receipt.png",Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64"));
const proofCSV=exampleFile("transfer.csv","hash,amount\n"+openRow.purchase.hash+",1.5");
const proofPDF=exampleFile("proof.pdf","%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");
const attachmentBody=(...items)=>({files:items.map(f=>f.meta),uploads:items.map(f=>f.content)});
async function evidenceCase(){
  const auth=await setupAdmin();
  const {env}=auth;
  env.evidence=memoryStore();
  env.evidence.delete=async key=>env.evidence.data.delete(key);
  env.reports.data.clear();
  const {files,uploads}=attachmentBody(proofImage,proofCSV,proofPDF);
  const body={...await signed({...details,files}),uploads};
  const submit=b=>post(b,{...env,store:env.reports});
  return {...auth,body,submit};
}
test("evidence binds the file list and exact bytes to the signed recipient report",async()=>{
  const {submit,body,env}=await evidenceCase();
  const renamed=structuredClone(body);
  renamed.report.files[0].name="other.png";
  assert.equal((await submit(renamed)).status,403);
  assert.equal((await submit({...body,uploads:[...body.uploads].reverse()})).status,400);
  assert.equal((await submit({...body,uploads:undefined})).status,400);
  assert.equal((await submit({...body,uploads:["?",...body.uploads.slice(1)]})).status,400);
  assert.equal((await submit({...await signed(),uploads:body.uploads})).status,400);
  assert.equal(env.evidence.data.size,0);
  const concurrent=await Promise.all([submit(body),submit(body)]);
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,201]);
  for(const r of concurrent)assert.doesNotMatch(await r.text(),/receipt\.png|proof\.pdf|uploads|bundle/);
  assert.equal(env.evidence.data.size,1);
  assert.equal(env.reports.data.size,1);
  assert.ok(!JSON.stringify([...env.reports.data]).includes(proofImage.content));
});
test("private downloads require the claimant or guardian and the exact case and file",async()=>{
  const {submit,body,env,send,ask}=await evidenceCase();
  assert.equal((await submit(body)).status,201);
  const self=await signIntoCases(send,"claimant",recipient);
  const stranger=await signIntoCases(send,"claimant",Wallet.createRandom());
  const meta=(await (await ask("detail",caseId)).json()).attachments;
  assert.equal(meta.length,3);
  assert.deepEqual((await (await self("caseRead",caseId)).json()).attachments,meta);
  const params={...caseId,source:0,index:0,hash:meta[0].hash};
  for(const [call,action] of [[self,"claimantFile"],[ask,"guardianFile"]]){
    const res=await call(action,params);
    assert.equal(res.status,200);
    assert.match(res.headers.get("cache-control"),/no-store/);
    assert.equal((await res.json()).content,proofImage.content);
    for(const change of [{index:1},{source:1},{hash:proofPDF.meta.hash},{coverageId:latest.id}])
      assert.equal((await call(action,{...params,...change})).status,404);
  }
  assert.equal((await stranger("claimantFile",params)).status,404);
  assert.equal((await send("guardianFile",params)).status,401);
  assert.equal((await self("guardianFile",params)).status,401);
  assert.equal((await ask("claimantFile",params)).status,401);
  const {call:partner}=await (await openPortal({send},Wallet.createRandom())).enter();
  assert.equal((await partner("claimantFile",params)).status,401);
  assert.equal((await partner("guardianFile",params)).status,401);
  for(const res of [await ask("queue"),await self("caseQueue"),await ask("detail",caseId),await self("caseRead",caseId)]){
    const text=await res.text();
    assert.doesNotMatch(text,/bundle|uploads/);
    assert.ok(!text.includes(proofImage.content));
  }
  [...env.evidence.data.values()][0].data[0]=proofCSV.content;
  assert.equal((await self("claimantFile",params)).status,503);
  env.now+=sessionTTL;
  assert.equal((await self("claimantFile",params)).status,401);
  assert.equal((await ask("guardianFile",params)).status,401);
});
test("only requested evidence replies accept new uploads and monitor summaries omit files",async()=>{
  const {submit,body,env,change,send,ask}=await evidenceCase();
  const m1=Wallet.createRandom(),m2=Wallet.createRandom();
  env.monitors=[recipient.address,m1.address,m2.address];
  assert.equal((await submit(body)).status,201);
  const self=await signIntoCases(send,"claimant",recipient);
  const more=exampleFile("export.json",JSON.stringify({hash:openRow.purchase.hash}));
  const reply={...caseId,note:"My additional transfer record is attached.",revision:0,...attachmentBody(more)};
  assert.equal((await self("caseReply",reply)).status,403);
  await change(0,"review");await change(1,"evidence");
  reply.revision=2;
  assert.equal((await self("caseReply",{...reply,...attachmentBody(proofCSV)})).status,400);
  assert.equal((await self("caseReply",{...reply,uploads:[]})).status,400);
  const results=await Promise.all([self("caseReply",reply),self("caseReply",reply)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal(env.evidence.data.size,2);
  const data=await (await ask("detail",caseId)).json();
  assert.equal(data.attachments.length,4);
  assert.equal(data.history[2].bundle,undefined);
  const params={...caseId,index:0,source:3,hash:more.meta.hash};
  assert.equal((await (await ask("guardianFile",params)).json()).content,more.content);
  assert.equal((await (await self("claimantFile",params)).json()).content,more.content);
  assert.equal((await change(3,"ready",{amount:"1.1"})).status,200);
  const monitor=await signIntoCases(send,"monitor",m1);
  assert.equal((await monitor("claimantFile",params)).status,403);
  assert.equal((await monitor("guardianFile",params)).status,401);
  assert.doesNotMatch(await (await monitor("caseRead",caseId)).text(),/attachments|receipt\.png|export\.json|bundle/);
  assert.equal((await monitor("caseReturn",{...reply,revision:4})).status,400);
  assert.equal((await self("caseReply",{...reply,revision:4})).status,403);
});
import { composeUpdate as evidenceEmail } from "./claim-email.mjs";
test("claim emails omit private evidence and the original no-file signature remains valid",async()=>{
  const {env,submit,body}=await evidenceCase();
  assert.equal((await submit(body)).status,201);
  const record=await fullCase([...env.reports.data.keys()][0],env,true);
  const update=evidenceEmail({recipient:recipient.address,initial:true,cursor:0,subscription:"test"},record,openRow,checkpoint.block,at);
  assert.match(update.mail.subject,/Received/);
  const data=JSON.stringify(update.mail);
  for(const meta of body.report.files){
    assert.equal(data.includes(meta.name),false);
    assert.equal(data.includes(meta.hash),false);
  }
  assert.equal(data.includes(record.bundle),false);
  const legacy=normalize(details,at);
  assert.equal(Object.hasOwn(legacy,"files"),false);
  assert.doesNotMatch(statement(legacy,origin),/attachments/);
});
test("content validation rejects damaged files, active documents, unsafe names and duplicates",()=>{
  for(const [name,content] of [
    ["x.png","abc"],["x.jpeg","plain text"],["x.webp","abc"],["x.svg","<svg/>"],
    ["x.pdf","%PDF-1.4\n1 0 obj\n<< /Java#53cript >>\nendobj\n%%EOF"],
    ["x.csv","not csv"],["x.txt","<html>"],["x.txt","password=secret"],["x.json","{bad"],
    ["../x.txt","ok"],["x.exe","abc"],["x.txt",""],["x.txt","\u0000"]]){
    assert.throws(()=>exampleFile(name,content));
  }
  assert.throws(()=>manifest([proofCSV.meta,proofCSV.meta]));
  assert.throws(()=>checkNames(Array(4).fill(proofImage.meta)));
  assert.throws(()=>checkNames([{name:"x.png",size:maxBytes},{name:"y.txt",size:1}]));
  assert.throws(()=>checkFile(proofImage.meta,proofCSV.content));
});
test("maximum size uploads round trip and a failed file write cannot acknowledge a report",async()=>{
  const {env,submit,ask}=await evidenceCase();
  const file=exampleFile("large.txt","a".repeat(maxBytes));
  const body={...await signed({...details,files:[file.meta]}),uploads:[file.content]};
  const saved=env.evidence;
  env.evidence={setJSON:async()=>{throw Error("private storage error")}};
  assert.equal((await submit(body)).status,503);
  assert.equal(env.reports.data.size,0);
  env.evidence=saved;
  assert.equal((await submit(body)).status,201);
  const res=await ask("guardianFile",{...caseId,index:0,source:0,hash:file.meta.hash});
  assert.equal((await res.json()).content.length,file.content.length);
});

import { assessClaims } from "./claim-screening.mjs";
import { imageQueue, scanImages } from "./visual-scan.mjs";
import sharp from "sharp";

import {decisionTargets} from "./evidence-decisions.mjs";

test("guardian decisions are private, versioned per report and independent of claim status",async()=>{
  const {submit,body,env,ask,send,change}=await evidenceCase();
  assert.equal((await submit(body)).status,201);
  const self=await signIntoCases(send,"claimant",recipient);
  const monitor=Wallet.createRandom();
  env.monitors=[recipient.address,monitor.address,Wallet.createRandom().address];
  const other=await signIntoCases(send,"monitor",monitor);
  const detail=async()=> (await ask("detail",caseId)).json();
  const before=await detail(), targets=decisionTargets(before);
  assert.deepEqual(before.decisions,[]);
  assert.equal(targets.length,4);
  const reason="The reference and transfer amount match the receipt.";
  const input={...caseId,revision:0,version:0,target:targets[0].id,verdict:"legitimate",reason};
  const save=patch=>ask("decideEvidence",{...input,...patch});
  for(const caller of [send,self,other])assert.equal((await caller("decideEvidence",input)).status,401);
  for(const patch of [{reason:"  "},{reason:"Too short"},{reason:"x".repeat(801)},{reason:"private key: example"},
    {reason:"0x"+"a".repeat(64)},{verdict:"__proto__"},{verdict:"approved"},{verdict:["duplicate"]},
    {target:"link/150"},{target:targets[0].id+"x"}])assert.equal((await save(patch)).status,400);
  assert.equal((await save({revision:3})).status,409);
  assert.equal((await save({version:5})).status,409);
  assert.equal(env.reviews.data.size,0);
  const res=await save({actor:"fake",at:"yesterday",previous:"suspicious",sequence:49,to:"ready",decisions:[]});
  assert.equal(res.status,200);assert.match(res.headers.get("cache-control"),/private, no-store/);
  const {decisions:[one]}=await res.json();
  assert.deepEqual(one,{target:input.target,reason,verdict:"legitimate",actor:env.admin,at:new Date(env.now*1000).toISOString(),previous:null,sequence:1,revision:0});
  assert.equal((await save({version:1})).status,409);
  const patch={version:1,verdict:"suspicious",reason:"The date differs from the incident time in the second report."};
  assert.deepEqual((await Promise.all([save(patch),save(patch)])).map(r=>r.status).sort(),[200,409]);
  assert.equal((await save({version:2,verdict:"duplicate",reason:"The visible amounts and transaction reference match the earlier screenshot."})).status,200);
  assert.equal((await save({version:3,target:targets[3].id})).status,200);
  const after=await detail();
  assert.deepEqual(after.summary,before.summary);
  assert.deepEqual(after.history,[]);
  assert.deepEqual(after.decisions[0],one);
  assert.deepEqual(after.decisions.map(e=>e.previous),[null,"legitimate","suspicious",null]);
  assert.deepEqual(after.decisions.map(e=>e.sequence),[1,2,3,4]);
  assert.equal((await change(0,"review")).status,200);
  assert.equal((await change(1,"evidence")).status,200);
  const reply=exampleFile("wallet.csv","id,amount\\n1,2");
  assert.equal((await self("caseReply",{...caseId,revision:2,note:"Another record for the incident.",...attachmentBody(reply)})).status,200);
  const next=await detail();
  assert.equal(next.summary.revision,3);
  assert.deepEqual(next.decisions,after.decisions);
  const fifth=decisionTargets(next).find(t=>t.source===3);
  assert.equal((await save({target:fifth.id,revision:3,version:4})).status,200);
  assert.equal((await detail()).decisions.length,5);
  const feed=await (await self("caseRead",caseId)).json();
  assert.equal(feed.updates.length,4);
  for(const data of [feed,await (await ask("queue")).json(),await (await self("caseQueue")).json()]){
    assert.doesNotMatch(JSON.stringify(data),/decisions|The reference and transfer amount|suspicious|legitimate|duplicate/);
  }
  env.now+=sessionTTL;
  assert.equal((await save({version:5,revision:3})).status,401);
});

test("an unverifiable file cannot be marked and concurrent state changes retain the saved audit trail",async()=>{
  const {env,submit,body,ask,change}=await evidenceCase();
  await submit(body);
  const initial=await (await ask("detail",caseId)).json();
  const target=decisionTargets(initial)[0].id;
  const input={...caseId,revision:0,version:0,target,verdict:"suspicious",reason:"The amount is missing from the receipt."};
  const get=env.evidence.get.bind(env.evidence);
  env.evidence.get=async()=>null;
  assert.equal((await ask("decideEvidence",input)).status,409);
  assert.equal(env.reviews.data.size,0);
  env.evidence.get=async(...args)=>{await change(0,"review");return get(...args);};
  assert.equal((await ask("decideEvidence",input)).status,409);
  const updated=await (await ask("detail",caseId)).json();
  assert.equal(updated.summary.status,"review");
  assert.deepEqual(updated.decisions,[]);
});

test("only the guardian can link transformed screenshots across signed reports and follow-ups",async()=>{
  const {env,submit,change,send,ask}=await evidenceCase();
  const marks=Array.from({length:52},(_,i)=>'<rect x="'+(i*41%310)+'" y="'+(i*73%620)+'" width="'+(11+i%38)+'" height="'+(6+i%15)+'" fill="#157892"/>').join("");
  const png=await sharp(Buffer.from('<svg width="360" height="650" xmlns="http://www.w3.org/2000/svg"><rect width="360" height="650" fill="white"/>'+marks+'</svg>')).png().toBuffer();
  const original=exampleFile("record.png",png);
  const edited=exampleFile("cropped.jpg",await sharp(png).extract({left:33,top:91,width:310,height:535}).resize(260).jpeg().toBuffer());
  assert.equal((await submit({...await signed({...details,files:[proofCSV.meta]}),uploads:[proofCSV.content]})).status,201);
  const self=await signIntoCases(send,"claimant",recipient);
  assert.equal((await change(0,"review")).status,200);
  assert.equal((await change(1,"evidence")).status,200);
  assert.equal((await self("caseReply",{...caseId,revision:2,note:"An original screenshot from the pilot.",...attachmentBody(original)})).status,200);
  const stranger=Wallet.createRandom();
  const row={...openRow,id:"0x"+screenTag(500),recipient:stranger.address,purchase:{...openRow.purchase,hash:"0x"+screenTag(501)}};
  env.lookup=async()=>({row,rows:[row,openRow],time:at,block:checkpoint.block,paused:false});
  const next=await signed({...details,recipient:row.recipient,coverageId:row.id,purchaseHash:row.purchase.hash,
    evidence:"",files:[edited.meta]},stranger);
  assert.equal((await submit({...next,uploads:[edited.content]})).status,201);
  const q=await (await ask("queue")).json(),items=imageQueue(q.rows);
  assert.equal(items.length,2);
  const params={items,split:0};
  assert.equal((await send("compareImages",params)).status,401);
  assert.equal((await self("compareImages",params)).status,401);
  assert.equal((await ask("compareImages",{items:[...items,items[0]],split:0})).status,409);
  assert.equal((await ask("compareImages",{items:items.map(([id,i,r])=>[id,i,r+1]),split:0})).status,409);
  const result=await ask("compareImages",params);
  assert.match(result.headers.get("cache-control"),/no-store/);
  const data=await result.json();
  assert.deepEqual(data,{skipped:[],matches:[[0,1]]});
  for(const file of [original,edited])for(const value of [file.meta.name,file.meta.hash,file.content])
    assert.ok(!JSON.stringify([data,q]).includes(value));
  const scan=await scanImages(items,async()=>data,new AbortController().signal);
  const scores=assessClaims(q.rows,scan.pairs);
  assert.deepEqual(scan.pairs.get(openRow.id),[{id:row.id,own:2,theirs:1}]);
  const preview={items:[...items].reverse()};
  assert.equal((await send("previewPair",preview)).status,401);
  assert.equal((await self("previewPair",preview)).status,401);
  assert.equal((await ask("previewPair",{items:[items[0]]})).status,409);
  assert.equal((await ask("previewPair",{items:[items[0],items[0]]})).status,409);
  assert.equal((await ask("previewPair",{items:items.map(([id,i,r])=>[id,i,r+1])})).status,409);
  assert.equal((await ask("previewPair",{items:items.map(([id,,r])=>[id,0,r])})).status,409);
  const response=await ask("previewPair",preview);
  assert.equal(response.status,200);
  assert.match(response.headers.get("cache-control"),/private, no-store/);
  assert.equal(response.headers.get("netlify-cdn-cache-control"),"no-store");
  const {previews}=await response.json();
  assert.equal(previews.length,2);
  for(const [i,image] of previews.entries()){
    const [id,index]=preview.items[i];
    const file=id===openRow.id?original:edited;
    assert.equal(image.id,id);assert.equal(image.index,index);
    assert.equal(image.followUp,id===openRow.id);assert.equal(image.name,file.meta.name);
    assert.deepEqual(Object.keys(image).sort(),["followUp","id","image","index","name"]);
    assert.notEqual(image.image,file.content);
    const meta=await sharp(Buffer.from(image.image,"base64")).metadata();
    assert.equal(meta.format,"webp");assert.equal(meta.exif,undefined);
    assert.equal(meta.width,id===openRow.id?360:260);
  }
  for(const c of q.rows){
    const risk=scores.get(c.coverageId);
    assert.equal(risk.score,30);assert.equal(risk.level,"Review");
    assert.deepEqual(risk.flags.map(f=>f.kind),["visual"]);
  }
  env.evidence.get=async()=>{throw Error("hidden storage failure");};
  assert.deepEqual(await (await ask("compareImages",params)).json(),{matches:[],skipped:[0,1]});
  const missing=await ask("previewPair",preview);
  assert.equal(missing.status,503);
  assert.doesNotMatch(await missing.text(),/hidden storage|base64|record.png|cropped.jpg/);
  env.now+=sessionTTL;
  assert.equal((await ask("previewPair",preview)).status,401);
});

test("only matched image pairs render and identical screenshots retain their file numbers and score",async()=>{
  const {env,submit,ask}=await evidenceCase();
  const png=await sharp({create:{width:500,height:350,channels:3,background:"#5192af"}}).png().toBuffer();
  const common=exampleFile("first.png",png),renamed=exampleFile("second.png",png);
  const other=exampleFile("other.png",await sharp({create:{width:510,height:400,channels:3,background:"#ffffff"}}).png().toBuffer());
  const left=attachmentBody(proofPDF,common,other);
  assert.equal((await submit({...await signed({...details,files:left.files}),uploads:left.uploads})).status,201);
  const signer=Wallet.createRandom();
  const row={...openRow,id:"0x"+screenTag(502),recipient:signer.address,purchase:{...openRow.purchase,hash:"0x"+screenTag(503)}};
  env.lookup=async()=>({row,rows:[row,openRow],time:at,block:checkpoint.block,paused:false});
  const right=attachmentBody(renamed);
  const next=await signed({...details,recipient:row.recipient,coverageId:row.id,purchaseHash:row.purchase.hash,
    evidence:"",files:right.files},signer);
  assert.equal((await submit({...next,uploads:right.uploads})).status,201);
  const {rows}=await (await ask("queue")).json();
  const risk=assessClaims(rows).get(openRow.id);
  assert.equal(risk.score,45);
  assert.deepEqual(risk.flags[0].pairs,[{id:row.id,own:2,theirs:1}]);
  const read=(a,b)=>ask("previewPair",{items:[a,b]});
  const a=[openRow.id,1,0],b=[row.id,0,0],c=[openRow.id,2,0];
  assert.equal((await read(a,c)).status,409);
  assert.equal((await read(c,b)).status,409);
  assert.equal((await read([openRow.id,0,0],b)).status,409);
  const {previews}=await (await read(a,b)).json();
  assert.deepEqual(previews.map(f=>f.name),["first.png","second.png"]);
  assert.equal(previews[0].image,previews[1].image);
  const stored=env.evidence.get.bind(env.evidence);
  env.evidence.get=async(...args)=>(await stored(...args)).map(()=>other.content);
  assert.equal((await read(a,b)).status,400);
  assert.equal(env.reviews.data.size,0);
});

test("visual scans compare across batches, skip same-case files and never double count exact evidence",async()=>{
  const rows=Array.from({length:11},(_,i)=>screened(i+1,i*48,{images:[0],files:[screenTag(i%10+50)]}));
  const items=imageQueue(rows),seen=new Set(),signal=new AbortController().signal;
  const scan=await scanImages(items,async({items:batch,split})=>{
    assert.ok(batch.length<=8);
    const matches=[];
    for(let i=0;i<(split||batch.length);i++)for(let j=split||i+1;j<batch.length;j++){
      const key=[batch[i][0],batch[j][0]].join(",");
      assert.ok(!seen.has(key));seen.add(key);
      if(batch[i]===items[0]&&batch[j]===items[10])matches.push([i,j]);
    }
    return {matches,skipped:[]};
  },signal);
  assert.equal(seen.size,55);
  const result=assessClaims(rows,scan.pairs).get(rows[0].coverageId);
  assert.equal(result.score,45);
  assert.deepEqual(result.flags.map(f=>f.kind),["file","visual"]);
  const same=await scanImages([items[0],[items[0][0],1,0]],()=>assert.fail(),signal);
  assert.equal(same.pairs.size,0);
  await assert.rejects(scanImages(items,async()=>({matches:[[0,999]],skipped:[]}),signal));
});

const screenTag=n=>n.toString(16).padStart(64,"0");
function screened(n,hours=0,fields={}){
  return {coverageId:"0x"+screenTag(n),recipient:wallet,receivedAt:new Date(1700000000000+hours*3600000).toISOString(),
    screen:{purchase:screenTag(n),files:[],transactions:[],incident:screenTag(100+n),...fields}};
}
test("only distinct reports count, and the wallet rule requires a single 24-hour interval",()=>{
  const a=screened(1),b=screened(2,12),c=screened(3,24);
  assert.equal(assessClaims([a,a,b]).get(a.coverageId).score,0);
  const burst=assessClaims([c,a,{...b,recipient:wallet.toLowerCase()}]);
  for(const r of [a,b,c])assert.equal(burst.get(r.coverageId).score,20);
  assert.equal(assessClaims([a,b,screened(3,24.01)]).get(b.coverageId).score,0);
  assert.equal(assessClaims([a,b,{...c,recipient:other}]).get(b.coverageId).score,0);
  assert.equal(assessClaims([a,{...b,screen:null}]).size,0);
});
test("duplicate transactions, reused files and repeated incidents score once per rule and cap at 100",()=>{
  const a=screened(1,0,{files:[screenTag(61),screenTag(62)]});
  const b={...screened(2,48,a.screen),status:"paid"};
  const c=screened(3,96,{transactions:[a.screen.purchase]});
  const res=assessClaims([a,b,c]);
  assert.deepEqual(res.get(a.coverageId).flags.map(f=>f.kind),["purchase","file","incident"]);
  assert.equal(res.get(b.coverageId).score,100);
  assert.equal(res.get(b.coverageId).level,"High");
  assert.equal(res.get(c.coverageId).score,30);
  assert.equal(res.get(c.coverageId).flags[0].related.length,2);
  assert.equal(assessClaims([screened(1,0,{transactions:[a.screen.purchase]})]).get(a.coverageId).score,0);
});
test("the guardian can compare renamed files in requested replies and transaction links across reports privately",async()=>{
  const {ask,env,change,submit,body,send}=await evidenceCase();
  assert.equal((await submit(body)).status,201);
  const self=await signIntoCases(send,"claimant",recipient);
  assert.equal((await change(0,"review")).status,200);
  assert.equal((await change(1,"evidence")).status,200);
  const file=exampleFile("reply.txt","An isolated synthetic test of a repeated proof.");
  const link="https://testnet.bscscan.com/tx/0x"+"cd".repeat(32);
  assert.equal((await self("caseReply",{...caseId,revision:2,link,note:"Here is the transaction information.",...attachmentBody(file)})).status,200);
  const stranger=Wallet.createRandom();
  const row={...openRow,id:"0x"+screenTag(21),recipient:stranger.address,purchase:{...openRow.purchase,hash:"0x"+screenTag(82)}};
  const renamed=exampleFile("renamed.txt","An isolated synthetic test of a repeated proof.");
  const next=await signed({...details,recipient:row.recipient,coverageId:row.id,purchaseHash:row.purchase.hash,
    evidence:link.replace(/cd/g,"CD")+"/",files:[renamed.meta]},stranger);
  env.lookup=async()=>({row,rows:[row,openRow],time:at,block:checkpoint.block,paused:false});
  assert.equal((await submit({...next,uploads:[renamed.content]})).status,201);
  env.evidence.get=()=>{throw Error("Must not read file contents in the queue");};
  const q=await (await ask("queue")).json();
  assert.equal(q.rows.length,2);
  const scores=assessClaims(q.rows);
  for(const item of q.rows){
    assert.equal(scores.get(item.coverageId).score,75);
    assert.deepEqual(scores.get(item.coverageId).flags.map(f=>f.kind),["file","transaction"]);
  }
  const serialized=JSON.stringify(q);
  for(const value of [file.meta.hash,renamed.meta.name,file.content,link,"Here is the transaction"])assert.equal(serialized.includes(value),false);
  assert.equal((await self("queue")).status,401);
  const inbox=await (await self("caseQueue")).json();
  assert.equal(inbox.rows.length,1);assert.equal(inbox.rows[0].screen,undefined);
  assert.equal((await (await self("caseRead",caseId)).json()).screen,undefined);
  assert.equal((await send("queue")).status,401);
});
test("the same file tags are stable for one guardian session only",async()=>{
  const first=await evidenceCase(),second=await evidenceCase();
  for(const run of [first,second])assert.equal((await run.submit(run.body)).status,201);
  const tags=async run=>(await (await run.ask("queue")).json()).rows[0].screen;
  const tag=await tags(first);
  assert.equal(tag.transactions.length,0);
  assert.deepEqual(tag,await tags(first));
  assert.notEqual(tag.files[0],(await tags(second)).files[0]);
});
test("matching reports on separate queue pages are compared and linked by full coverage ID",()=>{
  const reports=Array.from({length:41},(_,i)=>screened(i+1,48*i,{files:[screenTag(i%40+400)]}));
  const scores=assessClaims(reports);
  assert.deepEqual(scores.get(reports[0].coverageId).flags[0].related,[reports[40].coverageId]);
  assert.equal(scores.get(reports[1].coverageId).score,0);
  assert.equal(scores.get(reports[40].coverageId).level,"Review");
});
