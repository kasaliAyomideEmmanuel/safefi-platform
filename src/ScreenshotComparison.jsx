import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./ScreenshotComparison.css";

const levels=[1,1.5,2,3,4];
const short=s=>s.slice(0,8)+"…"+s.slice(-6);

function position(el){
  return ["Width","Height"].map((axis,i)=>{
    const range=el["scroll"+axis]-el["client"+axis];
    return range>0?(i?el.scrollTop:el.scrollLeft)/range:0.5;
  });
}
function moveTo(el,[x,y]){
  const left=x*(el.scrollWidth-el.clientWidth),top=y*(el.scrollHeight-el.clientHeight);
  if(Math.abs(left-el.scrollLeft)>0.6)el.scrollLeft=left;
  if(Math.abs(top-el.scrollTop)>0.6)el.scrollTop=top;
}

export default function ScreenshotComparison({api,current,related,pair,exact,onClose,onAssess}){
  const dialog=useRef(null),panes=useRef([]),drag=useRef(null);
  const [files,setFiles]=useState(null),[error,setError]=useState(""),[attempt,setAttempt]=useState(0);
  const [zoom,setZoom]=useState(0),[linked,setLinked]=useState(true);
  const [stack,setStack]=useState(false),[details,setDetails]=useState(false);
  const saved=useRef(null);
  // Freeze the two signed revisions on open. Parent removes the viewer if
  // either changes. Ordinary tracker ticks must not fetch the previews again.
  const [items]=useState(()=>[[current.coverageId,pair.own-1,current.revision],
    [related.coverageId,pair.theirs-1,related.revision]]);
  const request=useRef(api);
  useLayoutEffect(()=>{
    const box=dialog.current;
    box.showModal();
    return ()=>box.close();
  },[]);
  useEffect(()=>{
    let live=true;
    async function load(){
      try{
        const {previews}=await request.current({action:"previewPair",items});
        if(!Array.isArray(previews)||previews.length!==2||previews.some((file,i)=>
          file?.id!==items[i][0]||file.index!==items[i][1]||typeof file.name!=="string"||
          !file.image||typeof file.image!=="string"))throw Error();
        if(live)setFiles(previews);
      }catch(e){
        if(live)setError(e.status===409?"These files may have changed. Close this view and refresh the queue.":
          "Could not verify both previews. Try again or refresh the review queue.");
      }
    }
    // Skip the discarded first mount during a development StrictMode check.
    Promise.resolve().then(()=>{if(live)load();});
    return ()=>{live=false;};
  },[items,attempt]);
  useLayoutEffect(()=>{
    if(!files||!saved.current)return;
    panes.current.forEach((el,i)=>moveTo(el,saved.current[i]));
    saved.current=null;
  },[zoom,stack,details,files]);
  const resize=fn=>{saved.current=panes.current.map(position);fn();};
  function sync(i){
    if(linked&&zoom)moveTo(panes.current[1-i],position(panes.current[i]));
  }
  function start(e){
    if(!zoom||e.pointerType==="touch"||e.button!==0)return;
    const el=e.currentTarget;
    el.setPointerCapture(e.pointerId);
    drag.current={id:e.pointerId,x:e.clientX+el.scrollLeft,y:e.clientY+el.scrollTop};
  }
  function move(e){
    const d=drag.current;
    if(!d||d.id!==e.pointerId||!e.currentTarget.hasPointerCapture(e.pointerId))return;
    e.currentTarget.scrollLeft=d.x-e.clientX;
    e.currentTarget.scrollTop=d.y-e.clientY;
  }
  const ready=files&&!error;
  return <dialog className="sc-dialog" ref={dialog} aria-labelledby="sc-title"
    onCancel={e=>{e.preventDefault();onClose();}}>
    <div className="sc-header">
      <div><div className="sc-kicker">Private review · {exact?"Identical files":"Visual match"}</div>
        <h2 id="sc-title">Compare screenshots</h2></div>
      <button type="button" onClick={onClose} aria-label="Close comparison">Close <span aria-hidden="true">×</span></button>
    </div>
    {!ready?<div className="sc-message">
      {error?<><p role="alert">{error}</p><button type="button" onClick={()=>{
        setFiles(null);setZoom(0);setError("");setAttempt(x=>x+1);
      }}>Retry previews</button></>:<p role="status">Verifying both screenshots…</p>}
    </div>:<>
      <div className="sc-tools">
        <div role="group" aria-label="Zoom both screenshots" className="sc-zoom">
          <button type="button" disabled={!zoom} aria-label="Zoom out" onClick={()=>resize(()=>setZoom(zoom-1))}>−</button>
          <output aria-label="Zoom relative to fit">{Math.round(levels[zoom]*100)}%</output>
          <button type="button" disabled={zoom===levels.length-1} aria-label="Zoom in" onClick={()=>resize(()=>setZoom(zoom+1))}>+</button>
          <button type="button" disabled={!zoom} onClick={()=>resize(()=>setZoom(0))}>Fit</button>
        </div>
        <button type="button" aria-pressed={linked} onClick={()=>{
          if(!linked)moveTo(panes.current[1],position(panes.current[0]));
          setLinked(!linked);
        }}>Link scrolling {linked?"✓":""}</button>
        <button type="button" aria-pressed={stack} onClick={()=>resize(()=>setStack(!stack))}>Stack</button>
        <button type="button" aria-expanded={details} onClick={()=>resize(()=>setDetails(!details))}>Claim details {details?"−":"+"}</button>
      </div>
      <div className={"sc-pair"+(stack?" sc-stack":"")}>
        {[current,related].map((row,i)=>{
          const file=files[i],label=i?"Related claim":"Current claim";
          return <section className="sc-card" key={row.coverageId} aria-label={label}>
            <div className="sc-info">
              <div><b>{label}</b><code>{row.reference}</code></div>
              <small title={file.name}>File {file.index+1} · {file.followUp?"Follow-up":"Original claim"} · <bdi>{file.name}</bdi></small>
              {details&&<div className="sc-meta">
                <span>Attachment <bdi>{file.name}</bdi></span>
                <span>Reported loss <strong>{row.loss} TestUSDC</strong></span>
                <span>Recipient <code>{row.recipient}</code></span>
                <span>Purchase <code>{row.purchaseHash}</code></span>
              </div>}
            </div>
            <div className={"sc-pane"+(zoom?" sc-pan":"")} tabIndex={0} role="region"
              aria-label={label+" screenshot, "+row.reference} ref={el=>{panes.current[i]=el;}}
              onScroll={()=>sync(i)} onPointerDown={start} onPointerMove={move}
              onLostPointerCapture={()=>{drag.current=null;}}>
              <img src={"data:image/webp;base64,"+file.image} alt={label+" file "+(file.index+1)+" for "+row.reference}
                draggable={false} style={{width:levels[zoom]*100+"%",height:levels[zoom]*100+"%"}}
                onError={()=>setError("A preview could not be displayed. Retry both files.")}/>
            </div>
            <div className="sc-foot"><span>{row.loss} TestUSDC</span><code title={row.recipient}>{short(row.recipient)}</code></div>
          </section>;
        })}
      </div>
      <div className="sc-actions">
        <p className="sc-hint">{zoom?"Drag, scroll or use arrow keys to inspect details.":"Zoom in to inspect amounts and addresses."} A match alone does not prove fraud.</p>
        <button type="button" onClick={onAssess}>Assess current file {pair.own} →</button>
      </div>
    </>}
  </dialog>;
}
