import { useEffect, useRef, useState } from "react";
import { formatUnits, Interface, isHexString } from "ethers";
import { contracts, interfaces, calculateQuote } from "./safefi-pilot.mjs";
import adapter from "./safefi-pilot.mjs?raw";
import { pilot, rpcClient, logEndpoint } from "./claim-index.mjs";
import { directory, readRoute, pilotRestriction } from "./partner-route.mjs";
import "./DeveloperCentre.css";
import { EmbedBuilder } from "./PartnerEmbed.jsx";
import { useReceiptRefresh } from "./useReceiptRefresh.js";

const base="https://safefi.net/.netlify/functions/";
const explorer="https://testnet.bscscan.com/";
const samples=[
  ["Paid receipt","0x3aef729f0a32e9e04dbbdb5fabeae6337926e7c0bd0ef380a204984d76e06a88"],
  ["Purchase hash","0x0225531febc89f2fc80b0e0210fb153de0fa8daf641621a585ebd26b9e21707f"]
];
const sections={start:"Quickstart",testnet:"Testnet guide",api:"API reference",examples:"Code examples",contracts:"Contracts & events",verify:"Verify coverage",embeds:"Badges & widget"};
const states={open:"Open window",pending:"Awaiting approval",expired:"Window closed",paid:"Paid"};
const fmt=n=>formatUnits(n,6).replace(/\.0$/,"");
const date=t=>new Date(t*1000).toUTCString();
const href=id=>"#developers/"+id;
const endpoint=key=>base+"coverage?lookup="+key;
const assetLabels={router:"Purchase router",registry:"Coverage registry",payment:"TestUSDC",partner:"Mock partner token",dex:"Mock DEX",settlement:"Claim settlement",payout:"TestUSDT"};
const manifest=JSON.stringify({chainId:97,contracts,abi:Object.fromEntries(Object.entries(interfaces).map(([k,v])=>[k,JSON.parse(new Interface(v).formatJson())]))},null,2);

function Copy({value,label="Copy"}){
  const [text,set]=useState("");
  useEffect(()=>{set("");},[value]);
  return <button type="button" className="dc-copy" onClick={async()=>{
    try{await navigator.clipboard.writeText(value);set("Copied");}catch{set("Select text to copy");}
  }}>{text||label}</button>;
}
function Code({title,children}){
  return <div className="dc-code"><div className="dc-row"><span>{title}</span><Copy value={children}/></div>
    <pre tabIndex={0} aria-label={title}><code>{children}</code></pre></div>;
}
function Download({file,children}){
  return <button className="dc-download" onClick={()=>{
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob([children],{type:file.endsWith(".json")?"application/json":"text/javascript"}));
    a.download=file;document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }}>↓ {file}</button>;
}
function Kit(){
  return <div className="dc-actions"><Download file="safefi-pilot.mjs">{adapter}</Download>
    <Download file="safefi-bsc-97.json">{manifest}</Download></div>;
}
function Link({path,children}){
  return <a target="_blank" rel="noreferrer" href={explorer+path}>{children} ↗</a>;
}
function Heading({title,children}){
  return <header className="dc-heading"><h2>{title}</h2><p>{children}</p></header>;
}
function Reference({label,value,kind="address"}){
  return <div className="dc-ref"><div><small>{label}</small><Link path={kind+"/"+value}><code>{value}</code></Link></div><Copy label="Copy" value={value}/></div>;
}
function Receipt({receipt:r}){
  return <article className="dc-result">
    <div className="dc-row"><h3>Receipt verified</h3><span className="dc-tag">{states[r.status]}</span></div>
    <p role="status">Registry and settlement checked at finalized block {r.finalizedBlock.toLocaleString()} · {date(r.asOf)}</p>
    {r.settlementPaused&&<p className="dc-note">Settlement was paused at this block.</p>}
    <div className="dc-figures">{[["Gross",fmt(r.gross)+" TestUSDC"],["Premium",fmt(r.premium)+" TestUSDC"],["Net purchase",fmt(r.net)+" TestUSDC"],["Tokens received",r.outputDecimals==null?r.tokensReceived+" base units":formatUnits(r.tokensReceived,r.outputDecimals)]].map(([k,v])=><div key={k}><small>{k}</small><b>{v}</b></div>)}</div>
    <div className="dc-row"><span>{r.approvals} of 2 monitor approvals</span>
      <b>{r.payout?fmt(r.payout.amount)+" TestUSDT paid":"No payout recorded"}</b></div>
    <p>Purchased {date(r.purchasedAt)}<br/>Window ends {date(r.expiresAt)}</p>
    <div className="dc-ref"><div><small>Coverage ID</small><code>{r.coverageId}</code></div><Copy value={r.coverageId}/></div>
    <Reference label="Partner token" value={r.partnerToken}/>
    <Reference label="Purchase transaction" kind="tx" value={r.transactionHash}/>
    <Reference label="Recipient" value={r.recipient}/>
    {r.payout&&<Reference label="Payout transaction" kind="tx" value={r.payout.transactionHash}/>}
    <div className="dc-actions"><a href={"#claims/"+r.transactionHash}>View claim history →</a><Copy label="Copy verification link" value={location.origin+"/#developers/verify/"+r.coverageId}/></div>
  </article>;
}
export function CoverageLookup({initial=""}){
  const [key,setKey]=useState(initial),[result,setResult]=useState({}),active=useRef(null);
  useReceiptRefresh(result.receipt,setResult);
  async function lookup(value){
    active.current?.abort();
    const input=value.trim();
    setKey(input);
    if(!isHexString(input,32)){setResult({error:"Enter 0x followed by 64 hexadecimal characters. Use a coverage ID or purchase hash."});return;}
    const control=new AbortController();
    active.current=control;
    setResult({busy:true});
    const timer=setTimeout(()=>control.abort(),26000);
    try{
      const res=await fetch("/.netlify/functions/coverage?lookup="+input,{cache:"no-store",signal:control.signal});
      if(res.status===429)throw Error("Too many checks. Wait a minute and retry.");
      if(!res.headers.get("content-type")?.includes("application/json"))throw Error("The verification service is unavailable. Retry shortly.");
      const r=await res.json();
      if(!res.ok)throw Error(r.error||"Could not verify the receipt.");
      if(r.version!==1||r.chainId!==97||r.registry!==contracts.registry||r.settlement!==contracts.settlement||
        ![r.coverageId,r.transactionHash].includes(input.toLowerCase())||!Object.hasOwn(states,r.status))throw Error("Unexpected network or receipt. No result confirmed.");
      if(active.current===control)setResult({receipt:r});
    }catch(e){if(active.current===control)setResult({error:control.signal.aborted||e instanceof TypeError?"Verification interrupted. Retry the lookup.":e.message});}
    finally{clearTimeout(timer);}
  }
  useEffect(()=>{
    setKey(initial);setResult({});
    if(initial)lookup(initial);
    return ()=>{active.current?.abort();active.current=null;};
  },[initial]);
  return <section className="sf-dev dc-lookup">
    <Heading title="Verify coverage">Check a finalized BSC Testnet purchase without connecting a wallet. A recorded receipt alone cannot guarantee a payment.</Heading>
    <form onSubmit={e=>{e.preventDefault();lookup(key);}}>
      <label htmlFor="dc-id">Coverage ID or purchase transaction hash</label>
      <div className="dc-input"><input id="dc-id" autoComplete="off" spellCheck={false} placeholder="0x…" value={key} onChange={e=>{active.current?.abort();active.current=null;setKey(e.target.value);setResult({});}}/>
        <button className="dc-primary" disabled={result.busy}>{result.busy?"Checking…":"Verify receipt"}</button></div>
    </form>
    <div className="dc-actions"><small>Try a real testnet example</small>{samples.map(([label,value])=><button key={value} onClick={()=>lookup(value)}>{label}</button>)}</div>
    <small>Use public IDs only. Approval, claim and payout hashes are separate from the purchase hash.</small>
    {result.error&&<p className="dc-note" role="alert">{result.error}</p>}
    {result.stale&&<p className="dc-note" role="status">Showing the last confirmed result. Retrying in 30 seconds.</p>}
    {result.receipt&&<Receipt receipt={result.receipt}/>}
  </section>;
}

function Quote(){
  const [state,set]=useState({}),[amount,change]=useState("10"),[n,retry]=useState(0);
  useEffect(()=>{
    let current=true;
    set({});
    const rpc=rpcClient(logEndpoint);
    (async()=>{
      const [route,entry]=await Promise.all([readRoute(contracts.partner,rpc),directory(contracts.partner)]);
      const block=pilotRestriction(entry,route);
      if(block)throw Error(block);
      const dex=new Interface(interfaces.dex);
      const raw=await rpc("eth_call",[{to:contracts.dex,data:dex.encodeFunctionData("executionBPS")},"0x"+route.block.toString(16)]);
      const [bps]=dex.decodeFunctionResult("executionBPS",raw);
      if(current)set({bps,block:route.block});
    })().catch(()=>{if(current)set({error:true});});
    return ()=>{current=false;};
  },[n]);
  let quote;
  try{if(state.bps)quote=calculateQuote(amount,state.bps);}catch{ /* Show the inline validation below. */ }
  return <section className="dc-quote">
    <div className="dc-row"><h3>Preview a test purchase</h3><button onClick={()=>retry(v=>v+1)}>Refresh rate</button></div>
    <label>Gross amount · TestUSDC<input inputMode="decimal" value={amount} onChange={e=>change(e.target.value)}/></label>
    {state.error?<p className="dc-note" role="alert">Route unavailable or restricted. Recheck before integrating.</p>:
     !state.block?<p role="status">Checking the pilot route…</p>:!quote?<p className="dc-note" role="alert">Use at least 0.001 TestUSDC and up to six decimal places.</p>:
     <><div className="dc-figures" aria-live="polite">{[["Premium · 0.10%",quote.premium],["Net TestUSDC",quote.gross-quote.premium],["Mock output",quote.expected],["Minimum output",quote.minimum]].map(([k,v])=><div key={k}><small>{k}</small><b>{fmt(v)}</b></div>)}</div>
       <small>Mock execution rate at block {state.block.toLocaleString()} · 2% tolerance. This preview sends no transaction and does not reserve liquidity.</small></>}
  </section>;
}

function Start(){
  return <>
    <section className="dc-intro">
      <div className="dc-kicker">Developer quickstart</div>
      <h2>From checkout to a verified receipt</h2>
      <p>Add a protected purchase to a partner frontend. Try the existing mock route first, then use the testnet guide to connect your own interface.</p>
      <div className="dc-actions"><a className="dc-primary" href={href("testnet")}>Start on testnet →</a><a className="dc-plain" href={href("verify")}>Check a receipt</a></div>
    </section>
    <div className="dc-flow">{[["01","Approve","Allow the exact TestUSDC amount.","examples"],["02","Purchase","Send the net amount through the mock DEX.","contracts"],["03","Verify","Match the registry event and settlement.","verify"]].map(([n,label,detail,page])=><a key={n} href={href(page)}><small>{n} / 03</small><h3>{label} ↗</h3><p>{detail}</p></a>)}</div>
    <a className="dc-plain" href="#developers/embeds">Add a badge or protection widget to your website →</a>
    <details><summary>Enable your own partner token</summary><SetupGuide/></details>
    <Quote/>
    <Heading title="Partner starter kit">Download the browser adapter and contract interfaces for chain 97. <a href="#developers/examples">See the integration example →</a></Heading>
    <Kit/>
    <p className="dc-note">This unaudited pilot uses mock assets with no monetary value. Approved partners can connect their own BSC Testnet token after the team, exchange and inventory checks.</p>
  </>;
}
function SetupGuide(){
  return <>
    <h3>From approval to checkout</h3>
    <ol className="dc-steps">{[
      ["Apply with your token","Use a dedicated team wallet and a standard, transferable BSC Testnet ERC-20 with 0–18 decimals. Avoid transfer fees, rebasing and restrictive transfer rules. Use only disposable test assets."],
      ["Complete the team review","SafeFi registers the applicant wallet and document digests. Compare the agreed declaration file locally and sign from that wallet. SafeFi confirms KYC only after completing its checks."],
      ["Link the test exchange","SafeFi deploys a dedicated exchange and links it with purchases disabled. Save the deployment address. Only the registered router can swap against this inventory."],
      ["Supply test inventory","Open the partner dashboard and send test tokens to the checked exchange. There is no withdrawal function. Anyone can mint TestUSDC, so never send assets of value."],
      ["Activate and embed","SafeFi checks inventory and enables the route in the owner wallet. Enter your token in Badges & widget and paste the HTML into your website. The widget opens SafeFi for approval and purchase."],
      ["Verify the first receipt","Start with 10 TestUSDC. The premium is 0.01 and the exchange returns one token per net TestUSDC, rounded down to your token’s precision. Verify the receipt and token address after finality."]
    ].map(([title,body],i)=><li key={title}><span>{i+1}</span><div><h3>{title}</h3><p>{body}</p></div></li>)}</ol>
    <div className="dc-actions"><a href="#partner">Apply with a token →</a><a href="#partner/dashboard">Partner dashboard →</a><a href="#developers/embeds">Widget builder →</a></div>
    <p className="dc-note">A green or blue review and an active route are required. Restriction or suspension stops website purchases. SafeFi must separately disable the on-chain route. Prior receipts remain visible.</p>
  </>;
}
function Testnet(){
  const steps=[
    ["Prepare a test wallet",<>Use a separate test wallet and select BNB Smart Chain Testnet, chain ID 97 (0x61). On mobile, open safefi.net inside MetaMask. Follow the <a href="https://docs.bnbchain.org/bnb-smart-chain/developers/wallet-configuration/" target="_blank" rel="noreferrer">BNB Chain wallet guide ↗</a> and obtain tBNB for gas from the <a href="https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/" target="_blank" rel="noreferrer">testnet faucet guide ↗</a>. Never enter keys or seed phrases on SafeFi.</>],
    ["Get mock TestUSDC",<>Open <a href="#buy">Buy Protected</a> and connect the test wallet. Choose <b>Get 100 test tokens</b>. Confirm the mock mint and wait for the balance to update. No real USDC or USDT is required.</>],
    ["Review the quote",<>Enter 10 TestUSDC. The 0.10% premium is 0.01 TestUSDC, leaving 9.99 TestUSDC for the mock swap. Review the recipient, current output, minimum output and available mock tokens.</>],
    ["Approve and buy",<>Choose <b>Approve exact amount</b> if needed. Confirm that the spender is the <a href="#developers/contracts">purchase router</a>. Wait for confirmation, then choose <b>Buy with SafeFi Protection</b>. This second transaction performs the purchase. Save its hash.</>],
    ["Confirm the receipt",<>Select <b>Verify coverage</b> after the purchase, or paste the purchase hash in <a href="#developers/verify">the lookup</a>. Wait for finality. Match the recipient, token, amount and premium. If no match appears yet, retry the lookup before considering any new purchase.</>],
    ["Prepare your own integration",<>Submit a <a href="#partner">signed partner application</a> with your testnet contract and security disclosures. Track the review in the <a href="#partner/dashboard">partner dashboard</a>. Separate technical onboarding, an active TAD registration, an enabled route and receipt tracking are required before a new token can use this checkout.</>]
  ];
  return <>
    <SetupGuide/>
    <Heading title="Run your first test purchase">Allow a few minutes and keep enough tBNB for each wallet confirmation. This guide uses the existing SafeFi pilot token.</Heading>
    <ol className="dc-steps">{steps.map(([name,body],i)=><li key={name}><span>{i+1}</span><div><h3>{name}</h3><p>{body}</p></div></li>)}</ol>
    <div className="dc-actions"><a className="dc-primary" href="#buy">Open Buy Protected →</a><a href="#developers/examples">Build your own interface →</a></div>
    <details><summary>Transaction troubleshooting</summary><p>Wrong network or wallet changed? Switch back to chain 97 and request a new quote. For an existing allowance, inspect the spender and amount before changing it. If the minimum output, liquidity or deadline check fails, refresh the quote. For a pending hash, check BscScan first. Never automatically resubmit a purchase.</p></details>
  </>;
}
const requestExamples={
  "cURL":'curl -i "'+endpoint(samples[0][1])+'"',
  "JavaScript":'const result = await fetch("'+endpoint(samples[0][1])+'");\nif (!result.ok) throw Error("Lookup failed: " + result.status);\nconst receipt = await result.json();\nconsole.log(receipt.status, receipt.coverageId);',
  "Python":'import json\nfrom urllib.request import urlopen\n\nurl = "'+endpoint(samples[0][1])+'"\nwith urlopen(url, timeout=30) as response:\n    receipt = json.load(response)\n    print(receipt["status"], receipt["coverageId"])'
};
function Api(){
  const [lang,set]=useState("cURL");
  return <>
    <Heading title="API reference">Public, read-only HTTPS endpoints for BSC Testnet. No API key, cookie or wallet is required. Use GET without credentials. These endpoints cannot approve tokens, buy, file claims or pay out.</Heading>
    <div className="dc-method"><b>GET</b><code>/.netlify/functions/coverage?lookup=&#123;id&#125;</code></div>
    <p>Send one <code>lookup</code> value on <code>https://safefi.net</code>. Use a coverage ID or the original purchase transaction hash, each encoded as 0x plus 64 hex digits. Supply no extra parameters.</p>
    <div className="dc-actions">{Object.keys(requestExamples).map(k=><button key={k} aria-pressed={k===lang} onClick={()=>set(k)}>{k}</button>)}</div>
    <Code title={lang+" · request"}>{requestExamples[lang]}</Code>
    <p><a href={"#developers/verify/"+samples[0][1]}>View the example receipt →</a></p>
    <h3>Response fields · version 1</h3>
    <dl className="dc-glossary">{[
      ["version, chainId, registry, settlement","Expect version 1, chain 97 and the pinned pilot addresses."],
      ["coverageId, transactionHash, purchaseBlock","Immutable receipt ID, original purchase hash and block number."],
      ["asOf, finalizedBlock, purchasedAt, expiresAt","Block time, block height, purchase time and 30-day deadline. Times are Unix seconds."],
      ["partnerToken, paymentToken, purchaser, recipient","Match your partner token, TestUSDC and intended wallets. Only the recipient can file a report."],
      ["gross, premium, net, tokensReceived, decimals, outputDecimals","Integer strings in base units. TestUSDC uses 6 decimals. Format tokensReceived with outputDecimals, or display raw base units when unavailable."],
      ["status","open = unspent and within the window. pending = a monitor attested. paid = settlement confirmed. expired = window closed unpaid. Private submissions are excluded."],
      ["approvals, settlementPaused, payout","Highest approval count on a single claim ID, pause flag, and either null or an object with token, amount and transactionHash. The payout token is mock TestUSDT."]
    ].map(([k,v])=><div key={k}><dt><code>{k}</code></dt><dd>{v}</dd></div>)}</dl>
    <h3>Errors and retries</h3>
    <p>Application errors include <code>code</code> and <code>error</code>. Check HTTP status before parsing. Infrastructure errors may return plain text. Each function allows up to 60 requests per minute per IP and domain.</p>
    <dl className="dc-glossary">{[["400 / 405","Fix the lookup format or use GET."],["404","No finalized match. Check the purchase hash and retry after finality."],["409","Multiple matches. Use the specific coverage ID."],["429","Rate limited. Wait at least a minute."],["503","Stale index, unavailable network or evidence mismatch. Treat the status as unknown and retry later."]].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    <h3>Partner register &amp; live badge</h3>
    <Code title="Public GET endpoints">{base+"partners\n"+base+"partners?token="+contracts.partner+"\n"+base+"partners?format=badge&token="+contracts.partner}</Code>
    <p>The list returns <code>entries</code>. A token query returns <code>entry</code> or <code>null</code>. Each published entry contains name, symbol, website, token, chain, rating, status and verified time. The badge returns SVG or 404 if unpublished. The pilot can operate without a public badge.</p>
    <p>For your project, check the exact token on chain 97 and require approved status with a green or blue rating. Treat yellow, red, missing or unavailable verification as a stop. Check the router separately. <a href="#verify">Open the public register →</a></p>
  </>;
}

const usage=`import { formatUnits } from "ethers";
import { quote, approveExact, buy, verifyCoverage } from "./safefi-pilot.mjs";

// Example HTML below. Wire each step to a separate user action.
const el = id => document.getElementById(id);
const partner = "${contracts.partner}"; // Replace with your approved chain 97 token.
let shown, hash;
async function run(action) {
  const buttons = document.querySelectorAll("#pilot button");
  buttons.forEach(b => b.disabled = true);
  try { el("result").textContent = await action(); }
  catch (err) { el("result").textContent = err.message; }
  finally { buttons.forEach(b => b.disabled = false); }
}
el("quote").onclick = () => run(async () => {
  shown = undefined;
  shown = await quote(window.ethereum, "10", partner);
  const units = n => formatUnits(n, 6);
  return [
    "Recipient " + shown.owner,
    "Gross TestUSDC " + units(shown.gross),
    "Premium TestUSDC " + units(shown.premium),
    "Expected tokens " + formatUnits(shown.expected, shown.decimals),
    "Minimum tokens " + formatUnits(shown.minimum, shown.decimals),
    "Allowance TestUSDC " + units(shown.allowance)
  ].join("\\n");
});
el("approve").onclick = () => run(async () => {
  if (!shown) throw Error("Get a quote first");
  await approveExact(window.ethereum, shown);
  return "Approval mined. Review the purchase before buying.";
});
el("buy").onclick = () => run(async () => {
  if (!shown || hash) throw Error("Check the quote and previous transaction");
  const r = await buy(window.ethereum, shown, tx => {
    hash = tx;
    el("hash").textContent = tx;
  });
  return "Mined receipt " + r.coverageId;
});
el("verify").onclick = () => run(async () => {
  if (!hash) throw Error("No submitted purchase");
  const r = await verifyCoverage(hash, partner);
  return r.coverageId + " · " + r.status;
});`;
const html=`<section id="pilot">
  <button type="button" id="quote">Quote 10 TestUSDC</button>
  <button type="button" id="approve">Approve exact amount</button>
  <button type="button" id="buy">Buy with SafeFi Protection</button>
  <button type="button" id="verify">Verify receipt</button>
  <p id="hash"></p>
  <pre id="result" aria-live="polite"></pre>
</section>
<script type="module" src="/main.js"></script>`;
function Examples(){
  return <>
    <Heading title="Integration examples">Use the downloadable adapter in an existing browser project with an ES module bundler such as Vite. The default example uses the demo token. For a live testnet integration, pass your approved contract to both quote and verifyCoverage. Importing the adapter sends no requests.</Heading>
    <Kit/>
    <Code title="Terminal · in your app">{'npm install ethers@6.17.0'}</Code>
    <h3>1. Add a test checkout</h3>
    <p>Save the downloaded <code>safefi-pilot.mjs</code> beside <code>main.js</code>. Use the <a href="#developers/testnet">testnet guide</a> to obtain gas and TestUSDC first. Use a fresh test wallet with zero router allowance.</p>
    <Code title="index.html · inside the body">{html}</Code>
    <h3>2. Connect the actions</h3>
    <p>Each step needs a separate click. Review the displayed amounts before approving. If the allowance already equals the gross amount, skip approval. Resolve any other nonzero allowance in the wallet first.</p>
    <Code title="main.js · ethers v6">{usage}</Code>
    <details><summary>Inspect the full adapter source</summary><Code title="safefi-pilot.mjs">{adapter}</Code></details>
    <h3>3. Verify before updating your interface</h3>
    <p>Save the submitted hash, including across reloads in your own app. A mined receipt can take time to finalize. If the API returns 404, wait and retry verification. If a transaction reverts or a user cancels, show the failure and request a new quote. Never trigger automatic purchases.</p>
    <Code title="Read-only · verify an existing receipt">{'import { verifyCoverage } from "./safefi-pilot.mjs";\nconst r = await verifyCoverage("'+samples[0][1]+'");\nconsole.log(r.coverageId, r.status, r.payout);'}</Code>
    <p className="dc-note">This sample uses the connected account as both buyer and recipient. Only use disposable BSC Testnet tokens. No mainnet transactions, unlimited allowances or private keys are needed.</p>
  </>;
}
function Contracts(){
  return <>
    <Heading title="Contracts & events">BSC Testnet · chain ID 97. Each address links to BscScan. The kit includes the ABI subset used by the integration.</Heading>
    <Kit/>
    <div>{Object.entries(contracts).map(([k,value])=><Reference key={k} label={assetLabels[k]} value={value}/>)}</div>
    <h3>Router call</h3>
    <Code title="Solidity signature">{interfaces.router[0]}</Code>
    <p>Pass the supported token, intended recipient, gross TestUSDC base units, minimum output in partner base units and deadline in Unix seconds. The site uses 20 minutes and a 2% mock output tolerance. Approve the router as spender. Approval or a direct transfer alone creates no receipt.</p>
    <p>Read <code>paused()</code>, <code>integrations(token)</code>, <code>getPath(token)</code> and <code>coverageRegistry()</code>. The kit checks the chain, rate, token pair, router and registry. Each partner has a separate exchange with verified code, token pair and precision. The demo uses the original mock DEX. The pilot charges floor(gross × 1,000 / 1,000,000) base units. A zero premium reverts.</p>
    <h3>Event sequence</h3>
    <p>Filter by chain and emitting contract before decoding topics. The registry event precedes the router event within the same transaction. Count the coverage ID only once. Check confirmations and handle replaced or removed logs.</p>
    <Code title="Registry → router → settlement">{[interfaces.registry[0],interfaces.router.at(-1),...interfaces.settlement.slice(2)].join("\n\n")}</Code>
    <p>Read <code>receipts(id)</code> and <code>usedCoverage(id)</code> at the same finalized block. The current settlement includes prior payouts. For a historical payment use <code>payout.settlement</code> to find its original events. Keep votes from each contract separate.</p>
    <p>Two distinct monitor wallets must attest the same terms. The contract rejects both buyer and recipient wallets. It cannot detect multiple wallets controlled by one person. A 30-day window and 100 TestUSDT per-receipt maximum apply.</p>
    <p className="dc-note">A badge describes the partner review. A coverage receipt describes a routed purchase. Neither guarantees approval, safety or insurance. Monitor approvals are manual.</p>
  </>;
}

export default function DeveloperCentre({section="start",lookup}){
  return <div className="sf-dev dc-centre">
    <div className="dc-top"><div><div className="dc-kicker">SafeFi / Partner resources</div>
      <h1>Developer Integration Centre</h1></div><span className="dc-tag">BSC Testnet · 97</span></div>
    <div className="dc-layout">
      <nav aria-label="Developer sections">
        {Object.entries(sections).map(([id,label],i)=><a key={id} href={href(id)} aria-current={id===section?"page":undefined}><span>0{i+1}</span>{label}</a>)}
        <a className="dc-dashboard" href="#partner/dashboard">Partner dashboard ↗</a>
      </nav>
      <div className="dc-body">
        {section==="start"&&<Start/>}
        {section==="testnet"&&<Testnet/>}
        {section==="api"&&<Api/>}
        {section==="examples"&&<Examples/>}
        {section==="contracts"&&<Contracts/>}
        {section==="embeds"&&<EmbedBuilder key={lookup} initial={lookup} Code={Code}/>}
        {section==="verify"&&<><CoverageLookup initial={lookup}/><p>Integrating this check? <a href="#developers/api">Read the API reference →</a></p></>}
      </div>
    </div>
  </div>;
}
