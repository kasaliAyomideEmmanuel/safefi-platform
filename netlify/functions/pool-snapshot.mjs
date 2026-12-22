import { getStore } from "@netlify/blobs";
import { poolCheckpoint } from "../../src/pool-accounting.mjs";

export default async function snapshot(request) {
  if (request.method !== "GET") return new Response(null,{status:405});
  const store = getStore({name:"safefi-pilot-history",consistency:"strong"});
  const saved = await store.get("pool-97-v1",{type:"json"});
  return Response.json(saved?.block > poolCheckpoint.block ? saved : poolCheckpoint,{
    headers:{"Cache-Control":"public, max-age=60","Netlify-CDN-Cache-Control":"public, s-maxage=60"},
  });
}
