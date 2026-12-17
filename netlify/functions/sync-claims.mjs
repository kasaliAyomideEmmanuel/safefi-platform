import { getStore } from "@netlify/blobs";
import { advance, checkpoint, groupReceipts, logEndpoint, rpcClient, verifyRows } from "../../src/claim-index.mjs";

// Retain events beyond the public RPC's history window, even without visitors.
// A missed invocation can catch up multiple ranges on the next run.
export const config={schedule:"*/20 * * * *"};
export default async function sync() {
  const store=getStore({name:"safefi-pilot-history",consistency:"strong"});
  const item=await store.getWithMetadata("bsc-97-v1",{type:"json"});
  const snapshot=item?.data.block > checkpoint.block ? item.data : checkpoint;
  const rpc=rpcClient(process.env.SAFEFI_TESTNET_LOG_RPC || logEndpoint);
  const next=await advance(snapshot,rpc);
  if(next.logs.length!==snapshot.logs.length) {
    await verifyRows(groupReceipts(next.logs),next.block,rpc);
  }
  const condition=item ? {onlyIfMatch:item.etag} : {onlyIfNew:true};
  await store.setJSON("bsc-97-v1",next,condition);
  return new Response(null,{status:204});
}
