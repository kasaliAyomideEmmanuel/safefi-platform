import { getStore, getDeployStore } from "@netlify/blobs";
import { handleReport, lookupReceipt } from "../../src/claim-intake.mjs";
import { isProduction } from "../../src/claim-request.mjs";

export const config={rateLimit:{action:"rate_limit",aggregateBy:["ip","domain"],windowSize:60,windowLimit:12}};

export default async function submit(request,context) {
  const site=new URL(request.url);
  const published=isProduction(site.hostname) && context.deploy?.context==="production" && context.deploy?.published===true;
  const preview=/^deploy-preview-\d+--safefi-platform\.netlify\.app$/.test(site.hostname) && context.deploy?.context==="deploy-preview";
  if(!published && !preview) return Response.json({error:"Use the published SafeFi site."},{status:403});
  const name="safefi-testnet-reports";
  const store=published ? getStore({name,consistency:"strong"}) : getDeployStore({name,consistency:"strong"});
  return handleReport(request,{
    origin:site.origin,store,
    evidence:(published?getStore:getDeployStore)({name:"safefi-testnet-evidence",consistency:"strong"}),
    lookup:async(id,now)=>{
      const history=getStore({name:"safefi-pilot-history",consistency:"strong"});
      const saved=await history.get("bsc-97-v1",{type:"json"});
      return lookupReceipt(saved,id,now);
    },
  });
}
