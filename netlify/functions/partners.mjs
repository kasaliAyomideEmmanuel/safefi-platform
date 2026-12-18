import { getDeployStore, getStore } from "@netlify/blobs";
import { isProduction } from "../../src/claim-request.mjs";
import { handlePartners } from "../../src/partner-service.mjs";

export const config={rateLimit:{action:"rate_limit",aggregateBy:["ip","domain"],windowSize:60,windowLimit:60}};
export default async function partners(request,context) {
  const site=new URL(request.url);
  const published=isProduction(site.hostname) && context.deploy?.context==="production" && context.deploy?.published===true;
  const preview=/^deploy-preview-\d+--safefi-platform\.netlify\.app$/.test(site.hostname) && context.deploy?.context==="deploy-preview";
  if(!published && !preview) return Response.json({error:"Use the published SafeFi site."},{status:403,headers:{"Cache-Control":"no-store"}});
  const store=name=>(published?getStore:getDeployStore)({name,consistency:"strong"});
  return handlePartners(request,{
    origin:site.origin,applications:store("safefi-partner-applications"),partners:store("safefi-partner-decisions")
  });
}
