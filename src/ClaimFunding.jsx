import {claimBridge} from "./claim-funding.mjs";

export default function ClaimFunding({current,funding}){
  if(!funding)return <p role="status">TestUSDT replenishment could not be verified at this block. Pool balances are shown separately.</p>;
  if(funding.status==="offline"||funding.status==="disconnected")return <p>TestUSDT replenishment is disconnected. Existing payouts use the settlement contract’s own balance.</p>;
  const active=funding.status==="connected";
  const label=active?"Connected":funding.status==="empty"?"No capacity":"Paused";
  return <section aria-label="TestUSDT claim funding" style={{marginTop:14,border:"1px solid #2b455d",borderRadius:12,padding:"14px 16px",background:"#0b1928"}}>
    <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",justifyContent:"space-between"}}>
      <h3 style={{fontSize:15,color:"#eff8ff",margin:0}}>TestUSDT claim funding</h3>
      <strong style={{color:active?"#41e69e":"#f7c969"}}>{label}</strong>
    </div>
    <p style={{margin:"6px 0 12px"}}>Two monitors approve a payment to the purchase recipient. A monitor can then replenish the payout contract once for that receipt. Each TestUSDT returned locks one TestUSDC from the upgraded protection reserve.</p>
    <dl style={{margin:0,display:"grid",gap:"10px 16px",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,190px),1fr))"}}>
      {[
        ["Upgraded protection reserve",current.protection,"TestUSDC"],
        ["Reserve used for replenishment",funding.repaid,"TestUSDC"],
        ["Payout contract balance",funding.cash,"TestUSDT"],
        ["Available to replenish",funding.available,"TestUSDT"],
      ].map(([title,value,unit])=><div key={title}><dt style={{color:"#a5bcd3"}}>{title}</dt>
        <dd style={{margin:0,color:"#eff8ff",fontWeight:650,fontVariantNumeric:"tabular-nums"}}>{value} {unit}</dd></div>)}
    </dl>
    <p style={{margin:"10px 0 0"}}>The bridge holds {funding.inventory} TestUSDT for this mock exchange. TestUSDT balances are excluded from the combined TestUSDC balance. No real currency is exchanged.{" "}
      <a href={"https://testnet.bscscan.com/address/"+claimBridge} target="_blank" rel="noopener noreferrer" style={{color:"#65deff"}}>View bridge ↗</a></p>
  </section>;
}
