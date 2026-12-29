// These rules run before a wallet prompt and again on the server.
// Names are labels only. They never become storage paths or HTTP headers.
import { sha256 } from "ethers";

export const formats=["png","jpg","jpeg","webp","pdf","csv","txt","json"];
export const maxFiles=3, maxBytes=3_000_000, maxEnvelope=4_020_000;
export const extension=name=>name.split(".").pop().toLowerCase();
export class EvidenceError extends Error {}
function requireThat(ok,reason){if(!ok)throw new EvidenceError(reason);}

export function checkNames(items){
  requireThat(Array.isArray(items)&&items.length<=maxFiles,"Choose up to three files at a time.");
  let total=0;
  for(const item of items){
    const {name,size}=item??{};
    requireThat(typeof name==="string" && name.length<=120 && name===name.trim() &&
      !/(?:private[ _-]?key|seed[ _-]?phrase|recovery[ _-]?phrase|password|mnemonic)/i.test(name) &&
      !/^[. ]|[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(name) &&
      name.includes(".") && formats.includes(extension(name)),"Use a short filename and choose PNG, JPG, WebP, PDF, CSV, TXT or JSON.");
    requireThat(Number.isSafeInteger(size)&&size>0,"Empty files cannot be attached.");
    total+=size;
  }
  requireThat(total<=maxBytes,"Keep the combined file size at or below 3 MB.");
}

// Explicit ordering preserves the wallet statement when a report is read back.
export function manifest(items){
  checkNames(items);
  const seen=new Set();
  return items.map(item=>{
    const {name,size,hash}=item;
    requireThat(Object.keys(item).length===3&&typeof hash==="string"&&/^0x[a-f0-9]{64}$/.test(hash),"Invalid evidence details.");
    requireThat(!seen.has(hash),"The same file is already attached.");
    seen.add(hash);
    return {name,size,hash};
  });
}

function checkContent(name,bytes){
  const kind=extension(name),size=bytes.length;
  const bad="The file does not match its extension or is damaged. Export a fresh copy.";
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const has=(offset,...values)=>values.every((v,i)=>v===bytes[offset+i]);
  if(kind==="png"){
    requireThat(size>44&&has(0,137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82)&&
      view.getUint32(16)>0&&view.getUint32(20)>0&&view.getUint32(16)*view.getUint32(20)<=50_000_000&&
      has(size-12,0,0,0,0,73,69,78,68,174,66,96,130),bad);
  }else if(kind==="jpg"||kind==="jpeg"){
    requireThat(size>20&&has(0,255,216,255)&&has(size-2,255,217)&&bytes.includes(218),bad);
  }else if(kind==="webp"){
    requireThat(size>=24&&has(0,82,73,70,70)&&view.getUint32(4,true)===size-8&&
      has(8,87,69,66,80,86,80,56)&&[32,76,88].includes(bytes[15]),bad);
  }else if(kind==="pdf"){
    const pdf=new TextDecoder("latin1").decode(bytes);
    requireThat(/^%PDF-\d\.\d/.test(pdf)&&/%%EOF\s*$/.test(pdf)&&pdf.includes("endobj"),bad);
    const names=pdf.replace(/#([0-9a-f]{2})/gi,(_,n)=>String.fromCharCode(parseInt(n,16)));
    requireThat(!/\/(?:JS|JavaScript|OpenAction|AA|Launch|EmbeddedFiles?|RichMedia|XFA|Encrypt|SubmitForm|ImportData)\b/i.test(names),
      "Export a plain PDF without scripts, forms, embedded files or password protection.");
  }else{
    let text;
    try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{throw new EvidenceError("Save text files as UTF-8.");}
    requireThat(text.trim()&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|<\s*(?:!doctype|html|script|svg|iframe)\b/i.test(text),bad);
    requireThat(!/(?:private[ _-]?key|seed[ _-]?phrase|recovery[ _-]?phrase|password|mnemonic)["']?\s*[:=]/i.test(text),
      "Remove wallet secrets and passwords before attaching a record.");
    if(kind==="json"){
      try{const obj=JSON.parse(text);requireThat(obj&&typeof obj==="object",bad);}
      catch{throw new EvidenceError("Choose a valid JSON object or list.");}
    }
    if(kind==="csv")requireThat(/[,;\t]/.test(text),"Export a CSV with delimited columns.");
  }
}

export function describeFile(name,bytes){
  checkNames([{name,size:bytes.byteLength}]);
  checkContent(name,bytes);
  return {name,size:bytes.byteLength,hash:sha256(bytes)};
}

export function encodeFile(bytes){
  let binary="";
  for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(binary);
}
export function checkFile(meta,encoded){
  const bad="The attached file has changed. Remove it and choose the correct file again.";
  requireThat(typeof encoded==="string"&&encoded.length===Math.ceil(meta.size/3)*4,bad);
  let bytes;
  try{bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));}catch{throw new EvidenceError(bad);}
  requireThat(bytes.length===meta.size&&sha256(bytes)===meta.hash&&encodeFile(bytes)===encoded,bad);
  checkContent(meta.name,bytes);
  return bytes;
}
