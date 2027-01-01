import {extension} from "./evidence.mjs";
import {evidenceList, readEvidence} from "./evidence-store.mjs";
import {openScreenshot, screenshot, similarScreenshots} from "./screenshot-match.mjs";

const isImage=file=>["jpg","jpeg","webp","png"].includes(extension(file.name));
// Ordinals in the ordered private evidence list, including follow-up uploads.
// The queue never needs a file name, raw hash, storage key or preview.
export function imagePositions(record){
  return evidenceList(record).flatMap((file,i)=>isImage(file)?[i]:[]);
}

// Only called after guardian authentication. All references are resolved from
// verified reports, never from a client-supplied path, signature or file.
async function resolveImages(items,load){
  const seen=new Set(),records=new Map(),inputs=[];
  for(const item of items){
    if(!Array.isArray(item)||item.length!==3)return null;
    const [id,index,revision]=item;
    if(typeof id!=="string"||!/^0x[a-f0-9]{64}$/.test(id)||!Number.isSafeInteger(index)||
      index<0||index>=12||!Number.isSafeInteger(revision)||seen.has(id+index))return null;
    seen.add(id+index);
    if(!records.has(id))records.set(id,await load(id));
    const record=records.get(id);
    if(!record||record.summary.coverageId!==id||record.summary.revision!==revision)return null;
    const file=evidenceList(record)[index];
    if(!file||!isImage(file))return null;
    inputs.push({id,record,file,index});
  }
  return inputs;
}

async function verifiedBytes(store,{record,file}){
  const verified=await readEvidence(store,record,file);
  return verified?Buffer.from(verified.content,"base64"):null;
}

export async function compareEvidence({items,split},env,load){
  if(!Array.isArray(items)||items.length<2||items.length>8||
    !Number.isSafeInteger(split)||split<0||split>=items.length)return null;
  const inputs=await resolveImages(items,load);
  if(!inputs)return null;
  // Bound work and discard the decoded data at the end of the request.
  const results=[],skipped=[],matches=[];
  for(const [i,input] of inputs.entries()){
    let image=null;
    try{
      const bytes=await verifiedBytes(env.evidence,input);
      if(bytes)image=await screenshot(bytes,extension(input.file.name));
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

// Only a guardian's explicit preview request returns pixels. Revalidate the
// pair and render new static images without original metadata or file links.
export async function previewPair({items},env,load){
  if(!Array.isArray(items)||items.length!==2)return null;
  const inputs=await resolveImages(items,load);
  if(!inputs||inputs[0].id===inputs[1].id)return null;
  const exact=inputs[0].file.hash===inputs[1].file.hash;
  const buffers=[],features=[];
  for(const input of inputs){
    const bytes=await verifiedBytes(env.evidence,input);
    if(!bytes)throw Error("Evidence unavailable");
    buffers.push(bytes);
    if(!exact)features.push(await screenshot(bytes,extension(input.file.name)));
  }
  if(!exact&&!similarScreenshots(...features))return null;
  const previews=[];
  for(const [i,{id,index,file}] of inputs.entries()){
    const source=await openScreenshot(buffers[i],extension(file.name));
    if(!source)return null;
    // Two base64 previews must fit in one buffered function response.
    const render=(size,quality)=>source.clone().resize(size,size,{fit:"inside",withoutEnlargement:true})
      .webp({quality,effort:2}).toBuffer();
    let image=await render(2048,92);
    if(image.length>1_700_000)image=await render(1280,82);
    if(image.length>1_700_000)throw Error("Preview too large");
    previews.push({id,index,name:file.name,followUp:file.source!==0,image:image.toString("base64")});
  }
  return {previews};
}
