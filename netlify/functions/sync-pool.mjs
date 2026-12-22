import { getStore } from "@netlify/blobs";
import { rpcClient, logEndpoint } from "../../src/claim-index.mjs";
import { poolCheckpoint, readPool } from "../../src/pool-accounting.mjs";

// Preserve new pool inflows before the RPC's log history expires.
export const config = { schedule: "*/20 * * * *" };
export default async function sync() {
  const store = getStore({name:"safefi-pilot-history",consistency:"strong"});
  const item = await store.getWithMetadata("pool-97-v1",{type:"json"});
  const start = item?.data.block > poolCheckpoint.block ? item.data : poolCheckpoint;
  const rpc = rpcClient(process.env.SAFEFI_TESTNET_LOG_RPC || logEndpoint);
  const {snapshot,historyError} = await readPool(rpc,start);
  if (historyError) throw historyError;
  if (snapshot && snapshot.block > start.block) {
    await store.setJSON("pool-97-v1",snapshot,item ? {onlyIfMatch:item.etag} : {onlyIfNew:true});
  }
  return new Response(null,{status:204});
}
