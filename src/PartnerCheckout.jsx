import { useEffect, useState, useRef } from "react";
import { formatUnits, Interface } from "ethers";
import { contracts, quote, approveExact, buy, calculateQuote } from "./safefi-pilot.mjs";
import { embedStatus } from "./embed-policy.mjs";
import { assertAccount, walletRPC, waitForTestnet } from "./integration.mjs";

const show=(v,d=6)=>formatUnits(v,d).replace(/\.0$/,"");
const scan="https://testnet.bscscan.com/";
const payment=new Interface(["function mint(address,uint256)","function approve(address,uint256) returns(bool)",
  "function balanceOf(address) view returns(uint256)","function allowance(address,address) view returns(uint256)"]);
function checkOffer(status,input){
  if(!status?.dex||status.reason)return {};
  try{
    const offer=calculateQuote(input,status.bps,status.decimals);
    if(offer.expected>status.liquidity)return {problem:"Amount exceeds available test inventory."};
    return {offer};
  }catch{return {problem:"Use a positive TestUSDC amount with up to 6 decimals and enough for at least one output unit."};}
}

export default function PartnerCheckout({token,initialAmount,wallet,getProvider,connect,notify}){
  const [input,change]=useState(initialAmount),[model,set]=useState({}),[revision,reload]=useState(0);
  const [busy,lock]=useState(false),[error,fail]=useState(""),[tx,submitted]=useState(""),[purchase,done]=useState(null);
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{
    let current=true,running=false;
    async function refresh(){
      if(!current||running)return;
      running=true;
      try{
        const state=await embedStatus({type:"protection",token});
        if(wallet&&state.dex){
          try{
            const rpc=walletRPC(getProvider());
            await assertAccount(rpc,wallet);
            const read=async(fn,args)=>BigInt(await rpc("eth_call",[{to:contracts.payment,data:payment.encodeFunctionData(fn,args)},"latest"]));
            [state.balance,state.allowance]=await Promise.all([read("balanceOf",[wallet]),read("allowance",[wallet,contracts.router])]);
          }catch{state.walletError="Select the connected wallet on BSC Testnet and refresh.";}
        }
        if(current)set(state);
      }catch{if(current)set({reason:"Cannot verify this token. Check the listing and retry."});}
      finally{running=false;}
    }
    set({});refresh();
    const interval=setInterval(refresh,30000);
    return ()=>{current=false;clearInterval(interval);};
  },[token,wallet,revision]);
  const {offer,problem}=checkOffer(model,input);
  const funded=offer&&model.balance>=offer.gross,exact=offer&&model.allowance===offer.gross;
  const refresh=()=>reload(n=>n+1);
  async function act(action){
    if(busy||!wallet||!model.dex)return;
    lock(true);fail("");submitted("");
    try{
      const provider=getProvider(),rpc=walletRPC(provider);
      await assertAccount(rpc,wallet);
      if(action==="mint"||action==="reset"){
        const data=action==="mint"?payment.encodeFunctionData("mint",[wallet,100000000n]):payment.encodeFunctionData("approve",[contracts.router,0n]);
        const request={from:wallet,to:contracts.payment,data};
        await rpc("eth_call",[request,"latest"]);
        await assertAccount(rpc,wallet);
        if(!alive.current)throw Error("Checkout changed.");
        const hash=await rpc("eth_sendTransaction",[request]);
        submitted(hash);await waitForTestnet(rpc,hash);
      }else{
        const current=await quote(provider,input,token);
        if(!alive.current||!offer||current.owner.toLowerCase()!==wallet.toLowerCase()||
          current.partner!==token||current.dex!==model.dex||current.decimals!==model.decimals||
          ["gross","premium","minimum","expected"].some(k=>offer[k]!==current[k]))throw Error("Quote changed. Review the refreshed amounts.");
        if(action==="approve")await approveExact(provider,current,submitted);
        else done(await buy(provider,current,submitted));
      }
      notify("Testnet transaction confirmed.");
    }catch(e){fail(e.code===4001||e.code==="ACTION_REJECTED"?"Cancelled in wallet.":e.shortMessage||e.message||"Unable to confirm. Check BscScan first.");}
    finally{lock(false);refresh();}
  }
  return <section className="sf-review pd tk-checkout">
    <header><div className="ad-kicker">BSC Testnet · Partner checkout</div><h1>Buy with SafeFi Protection</h1></header>
    <article className="ad-panel pd-route">
      <div className="ad-row"><h2>{model.symbol||"Partner token"}</h2><button disabled={busy} onClick={refresh}>Refresh</button></div>
      <a href={"#verify/"+token}>{token} ↗</a>
      {model.domain&&<p>{model.domain} · {model.label}</p>}
      <p className="ad-warn">Test tokens only. The exchange simulates a purchase at a fixed rate. No real value, insurance or guaranteed payout.</p>
      {!model.dex?<p role="status">{model.reason||"Checking the partner register and purchase route…"}</p>:<>
        <label>Amount in TestUSDC<input inputMode="decimal" value={input} disabled={busy} maxLength={16} onChange={e=>{fail("");change(e.target.value);}}/></label>
        {problem&&<p role="alert">{problem}</p>}
        {offer&&<dl className="pm-data">
          <div><dt>Premium · 0.10%</dt><dd>{show(offer.premium)} TestUSDC</dd></div>
          <div><dt>Net payment</dt><dd>{show(offer.gross-offer.premium)} TestUSDC</dd></div>
          <div><dt>Expected output</dt><dd>{show(offer.expected,model.decimals)} {model.symbol}</dd></div>
          <div><dt>Minimum output</dt><dd>{show(offer.minimum,model.decimals)} {model.symbol}</dd></div>
          <div><dt>Available inventory</dt><dd>{show(model.liquidity,model.decimals)} {model.symbol}</dd></div>
          <div><dt>Spender</dt><dd><a href={scan+"address/"+contracts.router} rel="noreferrer" target="_blank">{contracts.router}</a></dd></div>
        </dl>}
        {!wallet?<button className="ad-primary" onClick={connect}>Connect testnet wallet</button>:model.walletError?<p>{model.walletError}</p>:<>
          <p>Recipient <code>{wallet}</code><br/>Balance {show(model.balance)} TestUSDC · Allowance {show(model.allowance)} TestUSDC</p>
          <div className="ad-inline">
            <button disabled={busy} onClick={()=>act("mint")}>Get 100 test tokens</button>
            {model.allowance>0n&&!exact?<button disabled={busy} onClick={()=>act("reset")}>Reset allowance to zero</button>:
              <button disabled={busy||!funded||exact} onClick={()=>act("approve")}>Approve exact amount</button>}
            <button className="ad-primary" disabled={busy||!funded||!exact} onClick={()=>act("buy")}>Buy with SafeFi Protection</button>
          </div>
          {offer&&!funded&&<p>Get more test tokens or reduce the amount.</p>}
        </>}
      </>}
      {busy&&<p role="status">Confirm in your wallet and wait for the transaction.</p>}
      {error&&<p role="alert" className="ad-warn">{error}</p>}
      {tx&&<a href={scan+"tx/"+tx} target="_blank" rel="noreferrer">View transaction ↗</a>}
      {purchase&&<p>Purchase confirmed. After finality, <a href={"#developers/verify/"+purchase.coverageId}>verify the receipt</a> or <a href={"#claims/"+purchase.transactionHash}>track the purchase</a>.</p>}
    </article>
  </section>;
}
