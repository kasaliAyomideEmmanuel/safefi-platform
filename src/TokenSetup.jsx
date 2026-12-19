import { useEffect,useState } from "react";
import { formatUnits,keccak256 } from "ethers";
import { setupState,sendSetup } from "./integration.mjs";
import { contracts,teamRegistry } from "./safefi-pilot.mjs";
import { guardian } from "./admin-policy.mjs";
import exchangeSource from "./SafeFiTestExchange.sol?raw";

const steps={
  register:["Register team","SafeFi","Register the applicant wallet with the digests of the checked identity file and the agreed Team Accountability Declaration."],
  sign:["Sign declaration","Partner","Compare the exact document supplied by SafeFi with the registered digest. Sign only after reading and accepting it."],
  verify:["Confirm KYC","SafeFi","Confirm the identity review off-chain first. This transaction records your confirmation and activates the signed declaration."],
  deploy:["Deploy test exchange","SafeFi","Deploy a dedicated exchange for this token. Save its address before continuing. If already deployed, paste the address below."],
  stage:["Link disabled exchange","SafeFi","Link the verified exchange without opening purchases. The partner can then supply test inventory."],
  fund:["Supply test tokens","Partner","Transfer disposable project tokens from the applicant wallet into the dedicated test exchange."],
  activate:["Enable checkout","SafeFi","Enable the funded route on the purchase router. Existing widgets will pick up the change automatically."],
  ready:["Checkout active","Live","Your widget can now quote purchases and send visitors to SafeFi."],
  paused:["Router paused","Paused","Wait for SafeFi to resume the router."],
  blocked:["Team status inactive","Paused","Contact SafeFi to review the team registration."]
};
const scan="https://testnet.bscscan.com/";
const order=Object.keys(steps).slice(0,7);
function DocumentHash({label,update}){
  const [error,set]=useState("");
  return <label>{label}<input type="file" onChange={async e=>{
    const input=e.target,file=input.files?.[0];set("");update("");if(!file)return;
    try{if(!file.size||file.size>25000000)throw Error();const bytes=await file.arrayBuffer();
      if(input.isConnected&&input.files[0]===file)update(keccak256(new Uint8Array(bytes)));}
    catch{if(input.files[0]===file)set("Select a readable file up to 25 MB.");}
  }}/>{error&&<small>{error}</small>}</label>;
}
export default function TokenSetup({data,admin=false,getProvider}){
  const [model,set]=useState(null),[rev,reload]=useState(0),[error,fail]=useState(""),[busy,lock]=useState(false);
  const [values,change]=useState({}),[hash,save]=useState(""),[candidate,select]=useState(""),[top,add]=useState(false);
  const {token,wallet,symbol}=data;
  const refresh=()=>{change({});add(false);reload(x=>x+1);};
  const edit=(k,v)=>change(s=>({...s,[k]:v,confirmed:false}));
  useEffect(()=>{
    let alive=true;set(null);fail("");
    setupState(data).then(v=>{if(alive)set(v);}).catch(e=>{if(alive)fail(e.message);});
    return ()=>{alive=false;};
  },[token,rev]);
  const {step,record,route,exchange,decimals}=model||{};
  const action=step==="deploy"&&candidate?"stage":top?"fund":step;
  const [name,role,description]=steps[action]||[];
  const mine=role===(admin?"SafeFi":"Partner");
  const target=action==="stage"?candidate:route?.dex;
  async function submit(){
    if(busy||!mine||!values.confirmed)return;
    lock(true);fail("");save("");
    try{
      const result=await sendSetup(action,data,{...values,dex:target,decimals},getProvider(),save);
      if(action==="deploy")select(result.contractAddress);
      refresh();
    }catch(e){fail(e.code===4001?"Wallet request cancelled.":e.shortMessage||e.message||"Check the transaction before retrying.");}
    finally{lock(false);change(s=>({...s,confirmed:false}));}
  }
  return <section className="ad-panel pd-route sf-setup">
    <div className="ad-row"><div><div className="ad-kicker">BSC Testnet · 97</div><h2>Enable token checkout</h2></div>
      <button type="button" onClick={refresh} disabled={busy}>Refresh setup</button></div>
    <p>{symbol} · <a href={scan+"address/"+token} target="_blank" rel="noreferrer">{token} ↗</a></p>
    {!model&&!error&&<p role="status">Checking the team registration and test exchange…</p>}
    {model&&<>
      <div className="tk-steps">{order.map((key,i)=><span key={key} data-done={step==="ready"||i<order.indexOf(action)} aria-current={key===action?"step":undefined}>{i+1}. {steps[key][0]}</span>)}</div>
      <div className="ad-row"><h3>{name}</h3><span className="ad-badge">{role}</span></div>
      <p>{description}</p>
      <p>0.10% premium · 1 {symbol} per net TestUSDC · {decimals} decimals · Block {route.block}</p>
      {exchange&&<p>Exchange <a href={scan+"address/"+route.dex} target="_blank" rel="noreferrer">{route.dex} ↗</a><br/>
        Available inventory · {formatUnits(exchange.liquidity,decimals)} {symbol}</p>}
      {["deploy","stage","fund","activate"].includes(action)&&<p className="ad-warn">Testnet only. Anyone can mint TestUSDC and buy this inventory. Transfers into the exchange have no withdrawal option. Use only disposable test tokens with no real value.</p>}
      {admin&&step==="deploy"&&<>
        <details><summary>Review test exchange source</summary><pre>{exchangeSource}</pre></details>
        <label>Deployed exchange address, if available<input placeholder="0x…" value={candidate} disabled={busy} onChange={e=>{select(e.target.value.trim());change({});}}/></label>
      </>}
      {["sign","verify"].includes(step)&&<p>Registered declaration digest <code>{record.tadContentHash}</code></p>}
      {mine&&<fieldset disabled={busy}>
        {["register","sign"].includes(action)&&<>
          <small>Files stay in this browser. Only their Keccak-256 digests are sent to the public testnet. Use test documents without personal details.</small>
          {action==="register"&&<><DocumentHash label="Identity evidence" update={v=>edit("identity",v)}/><code>{values.identity}</code></>}
          <DocumentHash label="Team Accountability Declaration" update={v=>edit("declaration",v)}/><code>{values.declaration}</code>
          {action==="sign"&&values.declaration&&<p>{values.declaration===record.tadContentHash?"Document matches.":"Digest mismatch. Do not sign."}</p>}
        </>}
        {action==="fund"&&<label>Amount in {symbol}<input value={values.amount||""} inputMode="decimal" onChange={e=>edit("amount",e.target.value.trim())}/></label>}
        <small>Wallet {admin?guardian:wallet}<br/>Destination {["sign","register","verify"].includes(action)?teamRegistry:action==="deploy"?"New testnet contract":action==="fund"?target:contracts.router}</small>
        <label className="pm-check"><input type="checkbox" checked={!!values.confirmed} onChange={e=>change({...values,confirmed:e.target.checked})}/>
          {action==="sign"?"I have read and accept the matching declaration.":action==="verify"?"I independently verified this applicant’s identity and the signed declaration.":action==="register"?"I verified the applicant wallet and both document digests.":"I reviewed this testnet action and the contract addresses."}</label>
        <button type="button" className="ad-primary" disabled={!values.confirmed||busy||
          (action==="sign"&&values.declaration!==record.tadContentHash)||(action==="register"&&(!values.identity||!values.declaration))||(action==="fund"&&!values.amount)}
          onClick={submit}>{busy?"Waiting for wallet or confirmation…":name+" in wallet"}</button>
      </fieldset>}
      {!admin&&["ready","activate"].includes(step)&&<button type="button" disabled={busy} onClick={()=>{add(!top);change({});}}>{top?"Cancel top-up":"Add test inventory"}</button>}
      {step==="ready"&&<div className="ad-inline"><a href={"#buy/"+token+"/10"} target="_blank" rel="noreferrer">Try checkout ↗</a><a href={"#developers/embeds/"+token} target="_blank" rel="noreferrer">Copy widget code ↗</a></div>}
    </>}
    {hash&&<a href={scan+"tx/"+hash} rel="noreferrer" target="_blank">Check transaction on BscScan ↗</a>}
    {error&&<p role="alert" className="ad-warn">{error}</p>}
  </section>;
}
