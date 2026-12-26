import { getStore } from "@netlify/blobs";
import { dispatchAlerts, zohoSender } from "../../src/claim-email.mjs";
import { readCase } from "../../src/admin-service.mjs";
import { lookupReceipt } from "../../src/claim-intake.mjs";

// Scheduled functions run on published deploys. Also exclude manual preview runs.
export const config={schedule:"*/2 * * * *"};
export default async function alerts(request,context){
  if(context.deploy?.context!=="production"||context.deploy.published!==true)return;
  const sendMail=zohoSender(process.env.SAFEFI_ZEPTOMAIL_TOKEN);
  if(!sendMail)return;
  const store=name=>getStore({name,consistency:"strong"});
  const database={reports:store("safefi-testnet-reports"),reviews:store("safefi-testnet-reviews")};
  try{
    await dispatchAlerts({contacts:store("safefi-claim-email"),sendMail,now:Math.floor(Date.now()/1000),
      read:key=>readCase(key,database,true),
      lookup:async(ids,now)=>{
        const saved=await store("safefi-pilot-history").get("bsc-97-v1",{type:"json"});
        return lookupReceipt(saved,ids,now);
      }});
  }catch{
    // Never log contact data, provider responses or signed claim material.
    throw Error("Unable to finish the claim email check. Unsent updates will be checked again.");
  }
  return new Response(null,{status:204});
}
