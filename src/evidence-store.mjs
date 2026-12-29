import { randomUUID } from "node:crypto";
import { checkFile, EvidenceError, manifest } from "./evidence.mjs";

// Only the signed report or authenticated reply can reference a private bundle.
// Raw files stay out of queues, email jobs, histories and partner statistics.
export function validateBundle(files,payload){
  if(files===undefined && payload===undefined)return;
  if(!Array.isArray(files)||!files.length||!Array.isArray(payload)||files.length!==payload.length)
    throw new EvidenceError("Attach the selected files again.");
  manifest(files).forEach((meta,i)=>checkFile(meta,payload[i]));
}

// The case write is the commit point. Never delete on an ambiguous network
// failure after that write, since it may have succeeded on the server.
export async function commitBundle(env,id,payload,commit){
  if(!payload)return commit({});
  const bundle=randomUUID(), key=id+"/"+bundle;
  const saved=await env.evidence.setJSON(key,payload,{onlyIfNew:true});
  if(!saved.modified)throw Error("Storage conflict");
  const result=await commit({bundle});
  if(result.modified===false)await env.evidence.delete(key).catch(()=>{});
  return result;
}

export function evidenceList(record){
  const list=[];
  function append(files,source,at){
    if(files)manifest(files).forEach((meta,index)=>list.push({...meta,source,index,at}));
  }
  append(record.report.files,0,record.summary.receivedAt);
  record.history.forEach((entry,i)=>{
    if(entry.kind==="response")append(entry.files,i+1,entry.at);
  });
  return list;
}

// Resolve exclusively via this authorized case, never a key supplied by a user.
export async function readEvidence(store,record,body){
  const meta=evidenceList(record).find(f=>f.source===body.source&&f.index===body.index&&f.hash===body.hash);
  if(!meta)return null;
  const {bundle}=meta.source===0?record:record.history[meta.source-1];
  if(!/^[0-9a-f-]{36}$/.test(bundle))return null;
  const data=await store.get(record.summary.coverageId+"/"+bundle,{type:"json"});
  if(!Array.isArray(data))return null;
  checkFile(meta,data[meta.index]);
  return {content:data[meta.index]};
}
