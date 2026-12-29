import { getDeployStore, getStore } from "@netlify/blobs";
import { handleAdmin } from "../../src/admin-service.mjs";
import { isProduction } from "../../src/claim-request.mjs";
import { lookupReceipt } from "../../src/claim-intake.mjs";
import { zohoSender } from "../../src/claim-email.mjs";

export const config={rateLimit:{action:"rate_limit",aggregateBy:["ip","domain"],windowSize:60,windowLimit:60}};

export default async function dashboard(request,context) {
  const site=new URL(request.url);
  const published=isProduction(site.hostname) && context.deploy?.context==="production" && context.deploy?.published===true;
  const preview=/^deploy-preview-\d+--safefi-platform\.netlify\.app$/.test(site.hostname) && context.deploy?.context==="deploy-preview";
  if(!published && !preview) return Response.json({error:"Use the published SafeFi site."},{status:403,headers:{"Cache-Control":"no-store"}});
  const store=name=>(published?getStore:getDeployStore)({name,consistency:"strong"});
  return handleAdmin(request,{
    origin:site.origin,
    reports:store("safefi-testnet-reports"),
    evidence:store("safefi-testnet-evidence"),
    reviews:store("safefi-testnet-reviews"),
    applications:store("safefi-partner-applications"),
    partners:store("safefi-partner-decisions"),
    sessions:store("safefi-review-sessions"),
    contacts:store("safefi-claim-email"),
    sendMail:published?zohoSender(process.env.SAFEFI_ZEPTOMAIL_TOKEN):null,
    lookup:async(id,now)=>{
      const history=getStore({name:"safefi-pilot-history",consistency:"strong"});
      const saved=await history.get("bsc-97-v1",{type:"json"});
      return lookupReceipt(saved,id,now);
    }
  });
}
