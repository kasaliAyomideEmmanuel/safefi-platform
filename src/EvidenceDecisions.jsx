import {useEffect,useRef,useState} from "react";
import {decisionTargets,verdicts} from "./evidence-decisions.mjs";
import "./EvidenceDecisions.css";

const timestamp=iso=>new Date(iso).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"medium"});
const wallet=address=>address.slice(0,8)+"…"+address.slice(-6);
const empty={reason:"",verdict:""};

export default function EvidenceDecisions({detail,api,fileRequest,draft,disabled,saving,setSaving,onSaved}){
  const {summary,decisions=[],attachments=[]}=detail;
  const targets=decisionTargets({...detail,attachments});
  const [selected,select]=useState(""),[drafts,setDrafts]=useState({});
  const [message,setMessage]=useState(""),[error,setError]=useState("");
  const heading=useRef(null),pending=useRef(false),mounted=useRef(false);
  const item=targets.find(t=>t.id===selected)||targets[0];
  const latest=new Map(decisions.map(d=>[d.target,d]));
  const current=latest.get(item?.id);
  const {verdict,reason}=drafts[item?.id]||empty;
  const busy=disabled||saving;
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;draft.current=false;};},[]);
  useEffect(()=>{draft.current=Object.values(drafts).some(d=>d.verdict||d.reason.trim());},[drafts]);
  function choose(id){
    select(id);setMessage("");setError("");
  }
  useEffect(()=>{
    const file=fileRequest&&targets[fileRequest.number-1];
    if(!file?.file)return;
    choose(file.id);
    heading.current?.focus({preventScroll:true});
    heading.current?.scrollIntoView({block:"start"});
  },[fileRequest]);
  if(!item)return null;
  function edit(change){
    setMessage("");setError("");
    setDrafts(old=>({...old,[item.id]:{...empty,...old[item.id],...change}}));
  }
  const unchanged=current?.verdict===verdict&&current.reason===reason.trim();
  const canSave=!busy&&verdict&&reason.trim().length>=10&&!unchanged;
  async function save(){
    if(!canSave||pending.current)return;
    pending.current=true;setSaving(true);setMessage("");setError("");
    try{
      const result=await api({action:"decideEvidence",coverageId:summary.coverageId,
        revision:summary.revision,version:decisions.length,target:item.id,reason:reason.trim(),verdict});
      if(!mounted.current)return;
      onSaved(result.decisions);
      setDrafts(old=>({...old,[item.id]:empty}));
      setMessage("Decision saved to the private audit history. Claim status unchanged.");
    }catch(e){
      if(mounted.current)setError(e.status===409?"The record changed or this decision already exists. Check the latest history before saving again.":e.message||"Could not save this decision.");
    }finally{pending.current=false;setSaving(false);}
  }
  async function refresh(){
    if(pending.current)return;
    pending.current=true;setSaving(true);
    try{
      const result=await api({action:"detail",coverageId:summary.coverageId});
      if(!mounted.current)return;
      if(result.summary.revision!==summary.revision){
        setError("The report itself changed. Refresh the review queue and check the new evidence.");return;
      }
      onSaved(result.decisions);setError("");
      setMessage("History refreshed. Review the latest entry before saving.");
    }catch{if(mounted.current)setError("Could not refresh the history. Reopen the report.");}
    finally{pending.current=false;setSaving(false);}
  }
  return <section className="ed-panel" aria-labelledby="ed-title">
    <div className="ad-row">
      <h3 ref={heading} tabIndex={-1} id="ed-title">Evidence decision</h3>
      <small>{latest.size} of {targets.length} assessed</small>
    </div>
    <p>Guardian only. Each decision applies to one item. It does not change the risk score, notify the claimant or authorize payment.</p>
    <label>Evidence to assess
      <select disabled={saving} value={item.id} onChange={e=>choose(e.target.value)}>
        {targets.map(t=><option key={t.id} value={t.id}>{t.label} · {verdicts[latest.get(t.id)?.verdict]||"Unassessed"}</option>)}
      </select>
    </label>
    <div className="ed-current">
      <div className="ad-row"><span>{item.source?"Follow-up":"Original claim"} · <bdi>{item.label}</bdi></span>
        <strong className={"ed-tag ed-"+(current?.verdict||"none")}>{verdicts[current?.verdict]||"Unassessed"}</strong>
      </div>
      {item.url&&<a href={item.url} target="_blank" rel="noopener noreferrer nofollow">{item.url} ↗</a>}
      {current&&<><p className="ad-note" dir="auto">{current.reason}</p>
        <small>{wallet(current.actor)} · <time dateTime={current.at}>{timestamp(current.at)}</time></small></>}
    </div>
    <fieldset disabled={busy}>
      <legend>{current?"Record a reassessment":"Choose a decision"}</legend>
      <div className="ed-options">{Object.entries(verdicts).map(([value,label])=>
        <label key={value} className={"ed-"+value}>
          <input type="radio" name="evidence-verdict" value={value} checked={verdict===value}
            onChange={()=>edit({verdict:value})}/>{label}
        </label>)}</div>
    </fieldset>
    <label>Private reason
      <textarea required minLength={10} maxLength={800} rows={3} disabled={busy} value={reason}
        onChange={e=>edit({reason:e.target.value})} aria-describedby="ed-guidance"
        placeholder={verdict==="duplicate"?"Which claim and file match? Describe the details you verified.":"Describe what you checked and why it supports this decision."}/>
    </label>
    <div className="ad-row"><small id="ed-guidance">At least 10 characters. Omit secrets and personal details.</small><small>{reason.length}/800</small></div>
    {unchanged&&<small>This exact decision and reason are already recorded.</small>}
    {error&&<div className="ad-error" role="alert">{error} <button type="button" disabled={busy} onClick={refresh}>Refresh history</button></div>}
    {message&&<p className="ad-green" role="status">{message}</p>}
    <button type="button" className="ad-primary" disabled={!canSave} onClick={save}>{saving?"Saving…":"Save evidence decision"}</button>
    <details className="ed-audit">
      <summary>Evidence audit history ({decisions.length})</summary>
      {!decisions.length?<p>No decisions recorded for this claim.</p>:<ol className="ad-history">
        {[...decisions].reverse().map(d=><li key={d.sequence}>
          <small>#{d.sequence} · <bdi>{targets.find(t=>t.id===d.target)?.label||"Prior attachment"}</bdi></small>
          <b>{verdicts[d.previous]||"Unassessed"} → {verdicts[d.verdict]}</b>
          <p className="ad-note" dir="auto">{d.reason}</p>
          <small>Guardian <a href={"https://testnet.bscscan.com/address/"+d.actor} target="_blank" rel="noreferrer" title={d.actor}>{wallet(d.actor)}</a>
            {" · "}<time dateTime={d.at} title={d.at}>{timestamp(d.at)}</time></small>
        </li>)}
      </ol>}
    </details>
  </section>;
}
