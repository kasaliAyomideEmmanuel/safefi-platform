export const verdicts={
  legitimate:"Legitimate",
  suspicious:"Suspicious",
  duplicate:"Confirmed duplicate"
};

// Match the same original/follow-up numbering as evidenceList. The guardian
// sends only an identifier. Labels and locations come from the verified case.
export function decisionTargets({report,history,attachments}){
  const list=attachments.map((file,i)=>({
    id:"file/"+file.source+"/"+file.index+"/"+file.hash,
    label:"File "+(i+1)+" · "+file.name,source:file.source,file
  }));
  if(report.evidence)list.push({id:"link/0",label:"Original evidence link",source:0,url:report.evidence});
  history.forEach((h,i)=>{
    if(h.kind==="response"&&h.link)list.push({
      id:"link/"+(i+1),label:"Follow-up link · Review entry "+(i+1),source:i+1,url:h.link
    });
  });
  return list;
}
