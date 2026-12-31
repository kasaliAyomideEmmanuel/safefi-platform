// Use a single guardian session and the entire queue, including closed reports.
// File numbers are stable because review history only appends new attachments.
export function imageQueue(rows){
  return rows.flatMap(row=>(row.screen?.images||[]).map(index=>[row.coverageId,index,row.revision]));
}

function* batches(items){
  if(items.length<=8){yield [items,0];return;}
  // A block of four fits alongside any other block in one bounded call.
  for(let i=0;i<items.length;i+=4){
    const a=items.slice(i,i+4);
    if(a.length>1)yield [a,0];
    for(let j=i+4;j<items.length;j+=4)yield [[...a,...items.slice(j,j+4)],a.length];
  }
}

export async function scanImages(items,api,signal,progress=()=>{}){
  const pairs=new Map(),skipped=new Set();
  function record([id,own],[other,theirs]){
    const list=pairs.get(id)||[];
    if(list.length<3&&!list.some(p=>p.id===other))list.push({id:other,own:own+1,theirs:theirs+1});
    pairs.set(id,list);
  }
  const n=Math.ceil(items.length/4);
  const total=items.length<=8?1:n*(n+1)/2-(items.length%4===1?1:0);
  let done=0;
  for(const [group,split] of batches(items)){
    if(signal.aborted)return;
    if(group.some(item=>item[0]!==group[0][0])){
      // Leave headroom for guardian downloads and ordinary review requests.
      if(total>10&&done)await new Promise(resolve=>setTimeout(resolve,1800));
      if(signal.aborted)return;
      const data=await api({action:"compareImages",items:group,split});
      if(signal.aborted)return;
      const valid=i=>Number.isSafeInteger(i)&&i>=0&&i<group.length;
      if(!Array.isArray(data?.skipped)||!data.skipped.every(valid)||!Array.isArray(data.matches))
        throw Error("Image checks incomplete");
      for(const i of data.skipped)skipped.add(group[i]);
      for(const [i,j] of data.matches){
        if(!valid(i)||!valid(j)||group[i][0]===group[j][0]||data.skipped.includes(i)||data.skipped.includes(j))
          throw Error("Invalid image comparison");
        record(group[i],group[j]);record(group[j],group[i]);
      }
    }
    progress(++done,total);
  }
  return {pairs,skipped:skipped.size};
}
