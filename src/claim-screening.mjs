// Private guardian triage only. Inputs come from the complete signed-report
// queue. Scores never determine eligibility or enter the settlement packet.
const day=86400000;

function add(index,key,row){
  let list=index.get(key);
  if(!list)index.set(key,list=[]);
  list.push(row);
}

function cluster(list){
  // A report is part of a burst only if a single 24-hour interval contains
  // that report and at least two others. Include both early and late cases.
  list.sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
  let start=0;
  const result=new Map();
  for(let end=0;end<list.length;end++){
    while(Date.parse(list[end].receivedAt)-Date.parse(list[start].receivedAt)>day)start++;
    if(end-start<2)continue;
    // Each new consecutive triple covers every item in at least one qualifying interval.
    const group=list.slice(end-2,end+1);
    for(const row of group)if(!result.has(row.coverageId))result.set(row.coverageId,group);
  }
  return result;
}

export function assessClaims(rows,visual=new Map()){
  const byId=new Map(rows.map(r=>[r.coverageId,r]));
  const files=new Map(),purchases=new Map(),links=new Map(),incidents=new Map(),wallets=new Map();
  const results=new Map(),bursts=new Map();
  const valid=t=>typeof t==="string" && /^[0-9a-f]{64}$/.test(t);
  for(const r of byId.values()){
    const s=r.screen;
    if(!s||!valid(s.incident)||!valid(s.purchase)||!Array.isArray(s.files)||!s.files.every(valid)||
      !Array.isArray(s.transactions)||!s.transactions.every(valid)||!Number.isFinite(Date.parse(r.receivedAt)))return results;
    add(wallets,r.recipient.toLowerCase(),r);
    add(purchases,s.purchase,r);
    add(incidents,s.incident,r);
    for(const f of new Set(s.files))add(files,f,r);
    for(const t of new Set(s.transactions))if(t!==s.purchase)add(links,t,r);
  }
  for(const list of wallets.values())for(const [id,group] of cluster(list))bursts.set(id,group);
  for(const row of byId.values()){
    const {coverageId:id,screen:s}=row;
    const flags=[];
    const flag=(kind,points,groups)=>{
      // Limit related links, not comparisons. Score each rule at most once.
      const related=new Set();
      outer: for(const group of groups)for(const r of group||[]){
        if(r.coverageId!==id)related.add(r.coverageId);
        if(related.size===3)break outer;
      }
      if(related.size)flags.push({kind,points,related:[...related]});
    };
    flag("purchase",70,[purchases.get(s.purchase)]);
    flag("file",45,s.files.map(f=>files.get(f)));
    const duplicate=flags.find(f=>f.kind==="file");
    if(duplicate){
      // A shared PDF or CSV still raises a flag, but only matching image
      // attachments may open in the screenshot viewer.
      duplicate.pairs=duplicate.related.flatMap(other=>{
        const target=byId.get(other).screen;
        const pairs=[];
        for(const i of s.images||[]){
          const j=target.images?.find(n=>s.files[i]&&s.files[i]===target.files[n]);
          if(j!==undefined)pairs.push({id:other,own:i+1,theirs:j+1});
        }
        return pairs;
      });
    }
    // Exact and visual reuse together carry at most 45 points. Show both
    // reasons when different attachments trigger them, without stacking.
    const pairs=visual.get(id)?.filter(p=>p.id!==id&&byId.has(p.id)).slice(0,3);
    if(pairs?.length)flags.push({kind:"visual",points:flags.some(f=>f.kind==="file")?0:30,
      related:pairs.map(p=>p.id),pairs});
    flag("transaction",30,s.transactions.filter(t=>t!==s.purchase).flatMap(t=>[purchases.get(t),links.get(t)]));
    flag("incident",25,[incidents.get(s.incident)]);
    flag("burst",20,[bursts.get(id)]);
    const score=Math.min(100,flags.reduce((sum,f)=>sum+f.points,0));
    results.set(id,{score,level:score>=60?"High":score>0?"Review":"Routine",flags});
  }
  return results;
}
