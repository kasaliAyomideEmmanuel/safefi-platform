// SafeFi BSC Testnet pilot · ethers v6 · mock assets only.
// Import these functions in a browser app. Nothing runs on import.
import { BrowserProvider, Contract, Interface, getAddress, isHexString, parseUnits } from "ethers";

export const contracts = {
  router: "0xEb1caf34ad163f7A1F04BD7d1642c426591D7c45",
  registry: "0xD94f046eB08Fe31D4c8189f42febc8461bC44b6a",
  payment: "0xA6DD768593300d443cEd0f2d57dc534adFCE5EcE",
  partner: "0x741C99E54FADc1A141E8cAa74c9c00Ecd37340dc",
  dex: "0xe81cfF4480b0Fc836962979fbb03B4e7e3529d3F",
  settlement: "0xe38444567a4697B766A38F1756820796CE687458",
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

export async function verifyCoverage(lookup) {
  check(isHexString(lookup,32), "Expected a coverage ID or purchase hash");
  const result = await read("coverage?lookup="+lookup);
  check(result.version===1 && result.chainId===97 && result.registry===contracts.registry &&
    result.settlement===contracts.settlement && result.partnerToken===contracts.partner &&
    result.paymentToken===contracts.payment && [result.coverageId,result.transactionHash].includes(lookup.toLowerCase()),
    "Unexpected coverage response");
  return result;
}

export function calculateQuote(input,bps) {
  check(typeof input==="string" && /^(0|[1-9]\d{0,8})(\.\d{1,6})?$/.test(input), "Use a decimal TestUSDC string");
  const gross = parseUnits(input,6);
  const premium = gross * 1000n / 1000000n;
  const expected = (gross-premium) * bps / 10000n;
  const minimum = expected * 98n / 100n;
  check(premium>0n && minimum>0n, "Amount too small");
  return { gross, premium, expected, minimum };
}

async function account(provider,expected) {
  check(Number(await provider.request({method:"eth_chainId"}))===97, "Select BSC Testnet (97)");
  const [selected] = await provider.request({method:"eth_accounts"});
  check(selected && getAddress(selected)===expected, "Wallet changed. Refresh the quote.");
}

async function prepare(provider,input,expectedAccount) {
  const owner = getAddress(expectedAccount);
  await account(provider,owner);
  const wallet = new BrowserProvider(provider);
  const signer = await wallet.getSigner(owner);
  const token = new Contract(contracts.payment,interfaces.payment,signer);
  const router = new Contract(contracts.router,interfaces.router,signer);
  const dex = new Contract(contracts.dex,interfaces.dex,wallet);
  const output = new Contract(contracts.partner,interfaces.payment,wallet);
  const [record,config,paused,path,registry,bps,balance,allowance,liquidity] = await Promise.all([
    read("partners?token="+contracts.partner), router.integrations(contracts.partner),
    router.paused(), router.getPath(contracts.partner), router.coverageRegistry(), dex.executionBPS(),
    token.balanceOf(owner), token.allowance(owner,contracts.router), output.balanceOf(contracts.dex)
  ]);
  // The fixed mock route can exist before it has a public partner badge.
  const entry = record.entry;
  check(entry===null || (entry?.chain===97 && entry.token===contracts.partner &&
    entry.status==="approved" && ["green","blue"].includes(entry.rating)), "Restricted partner");
  check(!paused && config.enabled && config.ratePPM===1000n && registry===contracts.registry &&
    config.paymentToken===contracts.payment && config.dexRouter===contracts.dex &&
    path.length===2 && path[0]===contracts.payment && path[1]===contracts.partner, "Unexpected route");
  const amounts = calculateQuote(input,bps);
  check(balance>=amounts.gross && liquidity>=amounts.expected, "Check TestUSDC and mock DEX balances");
  await account(provider,owner);
  return { token, router, quote:{...amounts,input,owner,allowance} };
}

// Call this on a user click. Display the wallet, gross, premium, expected
// and minimum output using formatUnits(value,6) before any wallet approval.
export async function quote(provider,input="10") {
  const [selected] = await provider.request({method:"eth_requestAccounts"});
  return (await prepare(provider,input,selected)).quote;
}

async function recheck(provider,shown) {
  const current = await prepare(provider,shown.input,shown.owner);
  for (const key of ["owner","gross","premium","expected","minimum"])
    check(current.quote[key]===shown[key], "Quote changed. Show a new quote before continuing.");
  return current;
}

// One explicit confirmation. An allowance is not a coverage receipt.
export async function approveExact(provider,shown) {
  const {token,quote:q} = await recheck(provider,shown);
  check(q.allowance===0n, "Check the existing allowance before approving");
  const tx = await token.approve(contracts.router,q.gross);
  return tx.wait();
}

export function recordedPurchase(receipt,q) {
  check(receipt.status===1 && getAddress(receipt.to)===contracts.router, "Unexpected transaction");
  const registry = new Interface(interfaces.registry);
  const events = receipt.logs.filter(log=>getAddress(log.address)===contracts.registry &&
    log.topics[0]===registry.getEvent("PurchaseCoverageRecorded").topicHash);
  check(events.length===1, "Find the coverage ID in the registry before continuing");
  const r = registry.parseLog(events[0]).args;
  check(r.partnerToken===contracts.partner && r.paymentToken===contracts.payment &&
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
  const args = [contracts.partner,q.owner,q.gross,q.minimum,Math.floor(Date.now()/1000)+1200];
  await router.protectedPurchase.staticCall(...args);
  await account(provider,q.owner);
  const tx = await router.protectedPurchase(...args);
  onSubmitted(tx.hash);
  return recordedPurchase(await tx.wait(),q);
}
