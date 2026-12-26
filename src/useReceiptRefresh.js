import { useEffect } from "react";
import { isHexString } from "ethers";
import { contracts } from "./safefi-pilot.mjs";

// Follow an already verified receipt by coverage ID. Never submit typed IDs
// in the background or replace the answer for a different purchase.
export function useReceiptRefresh(receipt,setResult){
  const id=receipt?.coverageId;
  const follow=receipt?.status==="open"||receipt?.status==="pending";
  useEffect(()=>{
    if(!follow||!isHexString(id,32))return;
    let live=true,active;
    const poll=async()=>{
      if(!live||active||document.hidden)return;
      active=new AbortController();
      const timer=setTimeout(()=>active.abort(),26000);
      try{
        const response=await fetch("/.netlify/functions/coverage?lookup="+id,
          {cache:"no-store",credentials:"omit",signal:active.signal});
        if(!response.ok)throw Error();
        const next=await response.json();
        if(next.version!==1||next.chainId!==97||next.registry!==contracts.registry||next.settlement!==contracts.settlement||
          next.coverageId!==id||next.transactionHash!==receipt.transactionHash||next.partnerToken!==receipt.partnerToken||
          next.recipient!==receipt.recipient||!Number.isSafeInteger(next.finalizedBlock)||next.finalizedBlock<receipt.finalizedBlock||
          !["open","pending","expired","paid"].includes(next.status)||(next.status==="paid")!==!!next.payout||
          (next.payout&&(next.approvals!==2||next.payout.token!==contracts.payout||!isHexString(next.payout.transactionHash,32))))throw Error();
        if(live)setResult(old=>old.receipt===receipt?{receipt:next}:old);
      }catch{
        if(live)setResult(old=>old.receipt===receipt?{...old,stale:true}:old);
      }finally{clearTimeout(timer);active=null;}
    };
    const interval=setInterval(poll,30000);
    document.addEventListener("visibilitychange",poll);
    return ()=>{live=false;active?.abort();clearInterval(interval);document.removeEventListener("visibilitychange",poll);};
  },[receipt,follow,id,setResult]);
}
