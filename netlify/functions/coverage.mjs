import { getStore } from "@netlify/blobs";
import { handleCoverage } from "../../src/coverage-service.mjs";
import { logEndpoint, rpcClient } from "../../src/claim-index.mjs";

export const config={rateLimit:{action:"rate_limit",aggregateBy:["ip","domain"],windowSize:60,windowLimit:60}};
export default async function coverage(request){
  return handleCoverage(request,{
    load:()=>getStore({name:"safefi-pilot-history",consistency:"strong"}).get("bsc-97-v1",{type:"json"}),
    rpc:rpcClient(process.env.SAFEFI_TESTNET_LOG_RPC||logEndpoint,AbortSignal.timeout(20000))
  });
}
