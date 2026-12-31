import {extension} from "./evidence.mjs";
import {evidenceList, readEvidence} from "./evidence-store.mjs";
import {screenshot, similarScreenshots} from "./screenshot-match.mjs";

const isImage=file=>["jpg","jpeg","webp","png"].includes(extension(file.name));
// Ordinals in the ordered private evidence list, including follow-up uploads.
// The queue never needs a file name, raw hash, storage key or preview.
export function imagePositions(record){
  return evidenceList(record).flatMap((file,i)=>isImage(file)?[i]:[]);
}

// Only called after guardian authentication. All references are resolved from
// verified reports, never from a client-supplied path, signature or file.
export async function compareEvidence({items,split},env,load){
  if(!Array.isArray(items)||items.length<2||items.length>8||
    !Number.isSafeInteger(split)||split<0||split>=items.length)return null;
  const seen=new Set(),records=new Map(),inputs=[];
  for(const item of items){
    if(!Array.isArray(item)||item.length!==3)return null;
    const [id,index,revision]=item;
    if(typeof id!=="string"||!/^0x[a-f0-9]{64}$/.test(id)||!Number.isSafeInteger(index)||
      index<0||index>=12||!Number.isSafeInteger(revision)||seen.has(id+index))return null;
    seen.add(id+index);
    if(!records.has(id))records.set(id,await load(id));
    const record=records.get(id);
    if(!record||record.summary.revision!==revision)return null;
    const file=evidenceList(record)[index];
    if(!file||!isImage(file))return null;
    inputs.push({id,record,file});
  }
  // Bound work and discard the decoded data at the end of the request.
  const results=[],skipped=[],matches=[];
  for(const [i,{record,file}] of inputs.entries()){
    let image=null;
    try{
      const verified=await readEvidence(env.evidence,record,file);
      if(verified)image=await screenshot(Buffer.from(verified.content,"base64"),extension(file.name));
    }catch{ /* Unreadable evidence must not break other checks or reveal storage details. */ }
    if(!image)skipped.push(i);
    results.push(image);
  }
  for(let i=0;i<(split||inputs.length);i++){
    for(let j=split||i+1;j<inputs.length;j++){
      const a=inputs[i],b=inputs[j];
      if(a.id===b.id||a.file.hash===b.file.hash)continue;
      if(similarScreenshots(results[i],results[j]))matches.push([i,j]);
    }
  }
  return {matches,skipped};
}
