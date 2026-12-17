import { getStore } from "@netlify/blobs";
import { checkpoint } from "../../src/claim-index.mjs";

// All saved events are public. The visitor's wallet never goes to this endpoint.
export default async function snapshot(request) {
  if (request.method !== "GET") return new Response(null,{status:405});
  const store=getStore({name:"safefi-pilot-history",consistency:"strong"});
  const saved=await store.get("bsc-97-v1",{type:"json"});
  return Response.json(saved?.block > checkpoint.block ? saved : checkpoint,{
    headers:{"Cache-Control":"public, max-age=60","Netlify-CDN-Cache-Control":"public, s-maxage=60"},
  });
}
