import { useEffect, useId, useRef, useState } from "react";
import { checkFile, checkNames, describeFile, encodeFile, EvidenceError, extension, formats, manifest, maxFiles } from "./evidence.mjs";
import "./ClaimEvidence.css";

const sizeText=n=>n<1000?n+" B":n<1000000?Math.ceil(n/1000)+" KB":(n/1000000).toFixed(2)+" MB";
const label=file=>extension(file.name).toUpperCase();
const accept=formats.map(k=>"."+k).join(",");

export function useEvidence(){
  const [items,setItems]=useState([]),[reading,setReading]=useState(false),[error,setError]=useState("");
  const serial=useRef(0);
  function reset(){
    ++serial.current;
    setItems([]);setReading(false);setError("");
  }
  async function add(list){
    if(!list.length||reading)return;
    const ticket=++serial.current;
    setReading(true);setError("");
    try{
      const files=Array.from(list);
      checkNames([...items.map(x=>x.meta),...files]);
      const more=await Promise.all(files.map(async file=>{
        const bytes=new Uint8Array(await file.arrayBuffer());
        return {meta:describeFile(file.name,bytes),content:encodeFile(bytes)};
      }));
      const next=[...items,...more];
      manifest(next.map(f=>f.meta));
      if(ticket===serial.current)setItems(next);
    }catch(e){
      if(ticket===serial.current)setError(e instanceof EvidenceError?e.message:"Could not read that file. Choose a local copy and try again.");
    }finally{if(ticket===serial.current)setReading(false);}
  }
  function remove(i){setItems(old=>old.filter((_,n)=>n!==i));setError("");}
  const files=items.map(f=>f.meta);
  return {files,reading,error,add,remove,reset,dismiss:()=>setError(""),
    metadata:files.length?{files}:{},payload:files.length?{uploads:items.map(f=>f.content)}:{}};
}

function FileRow({file,info,children}){
  return <li>
    <span className="ev-kind">{label(file)}</span>
    <span className="ev-details"><b dir="auto">{file.name}</b><small>{sizeText(file.size)}{info&&" · "+info}</small></span>
    {children}
  </li>;
}

export function EvidencePicker({state,disabled=false,review=false}){
  const id=useId(),input=useRef(null),[hover,setHover]=useState(false);
  const {files,reading,error,add,remove}=state;
  const full=files.length===maxFiles, locked=disabled||reading||full;
  if(review&&!files.length)return null;
  return <section className="ev-box" aria-labelledby={id}>
    <div className="ev-head"><strong id={id}>Private evidence{!review&&<small>Optional</small>}</strong>
      <small aria-live="polite">{files.length} of {maxFiles} · {sizeText(files.reduce((sum,f)=>sum+f.size,0))} of 3 MB</small>
    </div>
    {!review&&<>
      <p className="ev-hint">Attach screenshots, transaction records or supporting documents. Only you and the SafeFi guardian can access files here.</p>
      {!full&&<div className={"ev-drop"+(hover?" ev-over":"")}
        onDragOver={e=>{e.preventDefault();if(!locked)setHover(true);}}
        onDragLeave={()=>setHover(false)}
        onDrop={e=>{e.preventDefault();setHover(false);if(!locked)add(e.dataTransfer.files);}}>
        <input hidden ref={input} type="file" multiple accept={accept} aria-label="Select evidence files" disabled={locked}
          onChange={e=>{const list=Array.from(e.target.files);e.target.value="";add(list);}}/>
        <button type="button" disabled={locked} className="ev-pick" onClick={()=>input.current?.click()}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.9" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>
          {reading?"Checking files…":files.length?"Add more files":"Choose files"}
        </button>
        <small>or drop files here</small>
      </div>}
      <small>PNG, JPG, WebP, PDF, CSV, TXT or JSON · 3 MB combined</small>
    </>}
    {!!files.length&&<ul>{files.map((file,i)=><FileRow key={file.hash} file={file}>
      {!review&&<button className="ev-action" type="button" disabled={disabled||reading} aria-label={"Remove "+file.name} onClick={()=>remove(i)}>Remove</button>}
    </FileRow>)}</ul>}
    {error&&<div role="alert">No new files added. {error} <button type="button" className="ev-action" onClick={state.dismiss}>Dismiss</button></div>}
    {!!files.length&&<small className="ev-ready" role="status">{review?"These files will be included in your signed report.":"Ready to send with your submission. Remove any private details first."}</small>}
  </section>;
}

export function EvidenceDownloads({files,api,coverageId,guardian=false}){
  const [loading,setLoading]=useState(""),[error,setError]=useState("");
  const active=useRef(false);
  useEffect(()=>{active.current=true;return ()=>{active.current=false;};},[]);
  if(!files?.length)return null;
  async function download(file){
    if(loading)return;
    setLoading(file.hash);setError("");
    try{
      const {source,index,hash}=file;
      const {content}=await api({action:guardian?"guardianFile":"claimantFile",coverageId,source,index,hash});
      if(!active.current)return;
      const bytes=checkFile(file,content);
      // Always save, never render untrusted documents in the application origin.
      // Keep exports out of spreadsheet apps by default without changing the bytes.
      const url=URL.createObjectURL(new Blob([bytes],{type:"application/octet-stream"}));
      const a=document.createElement("a");
      const ext=extension(file.name);
      a.download="SafeFi-"+coverageId.slice(2,10)+"-"+source+"-"+(index+1)+"."+ext+(ext==="csv"?".txt":"");
      a.href=url;
      document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch{if(active.current)setError("Download unavailable. Refresh the case or sign in again.");}
    finally{if(active.current)setLoading("");}
  }
  return <section className="ev-box" aria-label="Submitted evidence">
    <div className="ev-head"><strong>Private evidence</strong><small>{files.length} {files.length===1?"file":"files"}</small></div>
    <ul>{files.map(file=><FileRow key={file.hash} file={file} info={file.source?"Follow-up · "+new Date(file.at).toLocaleDateString():"Original claim"}>
      <button className="ev-action" type="button" disabled={!!loading} onClick={()=>download(file)} aria-label={"Download "+file.name}>
        {loading===file.hash?"Checking…":"Download"}
      </button>
    </FileRow>)}</ul>
    <small>Files are unverified. Scan downloads before opening. CSV files download as .csv.txt so they open as text.</small>
    {error&&<div role="alert">{error}</div>}
  </section>;
}
