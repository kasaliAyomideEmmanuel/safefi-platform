// SafeFi BSC Testnet pilot · ethers v6 · mock assets only.
// Import these functions in a browser app. Nothing runs on import.
import { BrowserProvider, Contract, Interface, getAddress, isHexString, parseUnits, keccak256, ZeroAddress } from "ethers";

export const contracts = {
  router: "0x7F5F1752f776E9387D1167064bbF35461FFAeC22",
  registry: "0xD94f046eB08Fe31D4c8189f42febc8461bC44b6a",
  payment: "0xA6DD768593300d443cEd0f2d57dc534adFCE5EcE",
  partner: "0x741C99E54FADc1A141E8cAa74c9c00Ecd37340dc",
  dex: "0xe81cfF4480b0Fc836962979fbb03B4e7e3529d3F",
  settlement: "0x861Cb2F6Ea3413b6fF10f5867963702DB1991982",
  payout: "0xC694e7aB3c16616A30778997F17a0d77DEBbCfb7"
};
export const interfaces = {
  router: [
    "function protectedPurchase(address partnerToken,address recipient,uint256 grossPayment,uint256 minTokensOut,uint256 deadline) returns(bytes32 coverageId,uint256 tokensReceived)",
    "function integrations(address) view returns(address paymentToken,address dexRouter,uint256 ratePPM,bool enabled)",
    "function getPath(address) view returns(address[])",
    "function paused() view returns(bool)",
    "function coverageRegistry() view returns(address)",
    "event ProtectedPurchase(bytes32 indexed coverageId,address indexed partnerToken,address indexed purchaser,address recipient,address paymentToken,uint256 grossPayment,uint256 premiumPayment,uint256 tokensReceived)"
  ],
  registry: [
    "event PurchaseCoverageRecorded(bytes32 indexed coverageId,address indexed partnerToken,address indexed purchaser,address recipient,address paymentToken,uint256 grossPayment,uint256 premiumPayment,uint256 tokensReceived)",
    "function isCovered(bytes32) view returns(bool)",
    "function receipts(bytes32) view returns(address partnerToken,address paymentToken,address purchaser,address recipient,uint256 grossPayment,uint256 premiumPayment,uint256 purchasePayment,uint256 tokensReceived,uint256 timestamp,uint256 blockNumber)"
  ],
  settlement: [
    "function usedCoverage(bytes32) view returns(bool)",
    "function paused() view returns(bool)",
    "event ClaimAttested(bytes32 indexed claimId,bytes32 indexed coverageId,address indexed monitor,uint8 approvals)",
    "event ClaimPaid(bytes32 indexed claimId,bytes32 indexed coverageId,address indexed recipient,address payoutToken,uint256 amount)"
  ],
  payment: [
    "function approve(address spender,uint256 amount) returns(bool)",
    "function allowance(address owner,address spender) view returns(uint256)",
    "function balanceOf(address) view returns(uint256)"
  ],
  dex: ["function executionBPS() view returns(uint256)"]
};
const api = "https://safefi.net/.netlify/functions/";
const check = (ok,message) => { if (!ok) throw Error(message); };

async function read(path) {
  const r = await fetch(api+path, { credentials:"omit", cache:"no-store", signal:AbortSignal.timeout(25000) });
  if (!r.ok) throw Object.assign(Error("SafeFi lookup failed (HTTP "+r.status+")"), { status:r.status });
  return r.json();
}

export async function verifyCoverage(lookup,partner=contracts.partner) {
  check(isHexString(lookup,32), "Expected a coverage ID or purchase hash");
  const result = await read("coverage?lookup="+lookup);
  check(result.version===1 && result.chainId===97 && result.registry===contracts.registry &&
    result.settlement===contracts.settlement && result.partnerToken===getAddress(partner) &&
    result.paymentToken===contracts.payment && [result.coverageId,result.transactionHash].includes(lookup.toLowerCase()),
    "Unexpected coverage response");
  return result;
}

export function calculateQuote(input,bps,decimals=6) {
  check(typeof input==="string" && /^(0|[1-9]\d{0,8})(\.\d{1,6})?$/.test(input), "Use a decimal TestUSDC string");
  const gross = parseUnits(input,6);
  const premium = gross * 1000n / 1000000n;
  check(Number.isInteger(decimals) && decimals>=0 && decimals<=18,"Invalid token decimals");
  const expected = (gross-premium) * bps * 10n**BigInt(decimals) / 10000000000n;
  const minimum = expected * 98n / 100n;
  check(premium>0n && minimum>0n, "Amount too small");
  return { gross, premium, expected, minimum };
}

async function account(provider,expected) {
  check(Number(await provider.request({method:"eth_chainId"}))===97, "Select BSC Testnet (97)");
  const [selected] = await provider.request({method:"eth_accounts"});
  check(selected && getAddress(selected)===expected, "Wallet changed. Refresh the quote.");
}

// The partner exchange uses a fixed 1:1 test rate in whole tokens.
export const partnerExchangeHash="0x757a101f6c4f70df9cf8c2aa1f4408b8a41f81fb260b90e8a42a4bb6cedd423a";
export const teamRegistry="0xE5837834c919507FA551A23Cde590eD6A3738C4A";
export const premiumPool="0x27e60cc11a02B9947511Fe961c9d0EE4B43485A4";
export const partnerABI=new Interface([
  "function router() view returns(address)", "function payment() view returns(address)",
  "function partner() view returns(address)", "function outputDecimals() view returns(uint8)",
  "function decimals() view returns(uint8)", "function balanceOf(address) view returns(uint256)",
  "function tadRegistry() view returns(address)", "function premiumPool() view returns(address)",
  "function coverageRegistry() view returns(address)", "function isTADSigned(address) view returns(bool)",
  "function authorizedRecorder(address) view returns(bool)", "function isApprovedAdapter(address) view returns(bool)",
  "function getTAD(address) view returns((address projectContract,string projectName,address[] teamWallets,bytes32 identityHash,bytes32 tadContentHash,uint256 signedAt,uint256 signedBlock,address signingWallet,bool kycVerified,uint8 status))"
]);
export function partnerAddress(input){
  const token=getAddress(input);
  check(![ZeroAddress,teamRegistry,premiumPool,"0x31E78650D330A51f4979a22b6d11d696EAD65A65","0xEb1caf34ad163f7A1F04BD7d1642c426591D7c45",...Object.values(contracts)].includes(token),"Use your own test token contract.");
  return token;
}
export function requireListing(entry,token){
  check(entry?.chain===97 && entry.token===token && entry.status==="approved" &&
    ["green","blue"].includes(entry.rating),"An approved green or blue listing for this contract is required.");
}
export function readAt(rpc,block){
  return async(to,method,...args)=>{
    const raw=await rpc("eth_call",[{to,data:partnerABI.encodeFunctionData(method,args)},block]);
    return partnerABI.decodeFunctionResult(method,raw)[0];
  };
}
export async function checkExchange(token,dex,rpc,block){
  partnerAddress(token);
  check(dex!==token && keccak256(await rpc("eth_getCode",[dex,block]))===partnerExchangeHash,
    "The exchange does not match SafeFi’s test contract.");
  const call=readAt(rpc,block);
  const [router,payment,partner,precision,decimals,liquidity]=await Promise.all([
    call(dex,"router"),call(dex,"payment"),call(dex,"partner"),call(dex,"outputDecimals"),
    call(token,"decimals"),call(token,"balanceOf",dex)
  ]);
  check(router===contracts.router && payment===contracts.payment && partner===token &&
    precision===decimals && decimals<=18n,"Unexpected exchange pair or token decimals.");
  return {decimals:Number(decimals),liquidity};
}
export async function checkPoolRoute(rpc,block) {
  const call=readAt(rpc,block);
  const [pool,registry,recorder,adapter]=await Promise.all([
    call(contracts.router,"premiumPool"),call(contracts.router,"coverageRegistry"),
    call(contracts.registry,"authorizedRecorder",contracts.router),
    call(premiumPool,"isApprovedAdapter",contracts.router)
  ]);
  check(pool===premiumPool && registry===contracts.registry && recorder && adapter,
    "The new pool or receipt registry is unavailable. Purchases are on hold.");
}
export async function checkTeam(token,rpc,block){
  const call=readAt(rpc,block);
  const [tad,pool,registry,active,record,recorder,adapter]=await Promise.all([
    call(contracts.router,"tadRegistry"),call(contracts.router,"premiumPool"),
    call(contracts.router,"coverageRegistry"),call(teamRegistry,"isTADSigned",token),
    call(teamRegistry,"getTAD",token),call(contracts.registry,"authorizedRecorder",contracts.router),
    call(premiumPool,"isApprovedAdapter",contracts.router)
  ]);
  check(tad===teamRegistry && pool===premiumPool && registry===contracts.registry && recorder && adapter,
    "The SafeFi testnet contracts are not ready.");
  return {record,active:active && record.status===2n && record.projectContract===token &&
    record.signedAt>0n && record.kycVerified && record.teamWallets.includes(record.signingWallet)};
}
export async function partnerOffer(entry,route,rpc){
  const token=partnerAddress(route.token);
  requireListing(entry,token);
  check(route.enabled && !route.paused && route.payment===contracts.payment && route.rate===1000n &&
    route.path.length===2 && route.path[0]===contracts.payment && route.path[1]===token,
    "SafeFi must activate this token’s testnet route.");
  const block="0x"+BigInt(route.block).toString(16);
  const [{active},info]=await Promise.all([checkTeam(token,rpc,block),checkExchange(token,route.dex,rpc,block)]);
  check(active,"Team declaration is inactive.");
  check(info.liquidity>0n,"The project must add test tokens to the exchange.");
  return {...info,token,dex:route.dex,bps:10000n,block:route.block};
}

async function prepare(provider,input,expectedAccount,asset=contracts.partner) {
  const owner=getAddress(expectedAccount), partner=getAddress(asset);
  await account(provider,owner);
  const rpc=(method,params=[])=>provider.request({method,params});
  const web=new BrowserProvider(provider);
  const signer=await web.getSigner(owner);
  const token=new Contract(contracts.payment,interfaces.payment,signer);
  const router=new Contract(contracts.router,interfaces.router,signer);
  const demo=partner===contracts.partner;
  if(!demo)partnerAddress(partner);
  const blockTag=demo?"latest":await rpc("eth_blockNumber");
  const [record,config,paused,path,registry,balance,allowance]=await Promise.all([
    read("partners?token="+partner),router.integrations(partner,{blockTag}),router.paused({blockTag}),
    router.getPath(partner,{blockTag}),router.coverageRegistry({blockTag}),token.balanceOf(owner,{blockTag}),
    token.allowance(owner,contracts.router,{blockTag})
  ]);
  check(registry===contracts.registry,"Wrong registry");
  const entry=record.entry;
  let offer;
  if(demo){
    await checkPoolRoute(rpc,blockTag);
    check(entry===null || (entry?.chain===97 && entry.token===partner &&
      entry.status==="approved" && ["green","blue"].includes(entry.rating)), "Restricted partner");
    check(!paused && config.enabled && config.ratePPM===1000n && config.paymentToken===contracts.payment &&
      config.dexRouter===contracts.dex && path.length===2 && path[0]===contracts.payment && path[1]===partner,"Unexpected route");
    const [bps,liquidity]=await Promise.all([new Contract(contracts.dex,interfaces.dex,web).executionBPS(),
      new Contract(partner,interfaces.payment,web).balanceOf(contracts.dex)]);
    offer={bps,liquidity,decimals:6,dex:contracts.dex};
  }else{
    offer=await partnerOffer(entry,{token:partner,dex:config.dexRouter,rate:config.ratePPM,payment:config.paymentToken,
      enabled:config.enabled,block:blockTag,paused,path},rpc);
  }
  const amounts=calculateQuote(input,offer.bps,offer.decimals);
  check(balance>=amounts.gross && offer.liquidity>=amounts.expected,"Check TestUSDC and test exchange balances");
  await account(provider,owner);
  return {token,router,quote:{...amounts,input,owner,allowance,partner,decimals:offer.decimals,dex:offer.dex}};
}

export async function quote(provider,input="10",partner=contracts.partner) {
  const [selected]=await provider.request({method:"eth_requestAccounts"});
  return (await prepare(provider,input,selected,partner)).quote;
}

async function recheck(provider,shown) {
  const current = await prepare(provider,shown.input,shown.owner,shown.partner);
  for (const key of ["owner","gross","premium","expected","minimum","partner","decimals","dex"])
    check(current.quote[key]===shown[key], "Quote changed. Show a new quote before continuing.");
  return current;
}

// One explicit confirmation. An allowance is not a coverage receipt.
export async function approveExact(provider,shown,onSubmitted) {
  const {token,quote:q} = await recheck(provider,shown);
  check(q.allowance===0n, "Check the existing allowance before approving");
  const tx = await token.approve(contracts.router,q.gross);
  onSubmitted?.(tx.hash);
  return tx.wait();
}

export function recordedPurchase(receipt,q) {
  check(receipt.status===1 && getAddress(receipt.to)===contracts.router, "Unexpected transaction");
  const registry = new Interface(interfaces.registry);
  const events = receipt.logs.filter(log=>getAddress(log.address)===contracts.registry &&
    log.topics[0]===registry.getEvent("PurchaseCoverageRecorded").topicHash);
  check(events.length===1, "Find the coverage ID in the registry before continuing");
  const r = registry.parseLog(events[0]).args;
  check(r.partnerToken===(q.partner??contracts.partner) && r.paymentToken===contracts.payment &&
    r.purchaser===q.owner && r.recipient===q.owner && r.grossPayment===q.gross &&
    r.premiumPayment===q.premium && r.tokensReceived>=q.minimum, "Receipt does not match quote");
  return { coverageId:r.coverageId, transactionHash:receipt.hash };
}

// Separate Buy click. Save the transaction hash before waiting.
// Never repeat a submitted transaction solely because an API lookup failed.
export async function buy(provider,shown,onSubmitted) {
  check(typeof onSubmitted==="function","Provide a transaction hash handler");
  const {router,quote:q} = await recheck(provider,shown);
  check(q.allowance===q.gross, "An exact allowance is required");
  const args = [q.partner,q.owner,q.gross,q.minimum,Math.floor(Date.now()/1000)+1200];
  await router.protectedPurchase.staticCall(...args);
  await account(provider,q.owner);
  if(q.partner!==contracts.partner)requireListing((await read("partners?token="+q.partner)).entry,q.partner);
  await account(provider,q.owner);
  const tx = await router.protectedPurchase(...args);
  onSubmitted(tx.hash);
  return recordedPurchase(await tx.wait(),q);
}
