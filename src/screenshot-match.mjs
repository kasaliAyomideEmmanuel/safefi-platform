// Server only. Coordinates describe the smaller view mapped onto the larger
// view. No image, pixel map or derived signature is returned to the browser.
const side=256;
const formats={png:"png",jpg:"jpeg",jpeg:"jpeg",webp:"webp"};

// Use signed local contrast so changing brightness or adding a border has
// little effect. Limit the influence of a single strong line or heading.
function features(pixels,w,h){
  const field=new Float32Array(w*h),x=new Float32Array(w),y=new Float32Array(h);
  let count=0;
  for(let j=2;j<h-2;j++)for(let i=2;i<w-2;i++){
    const k=j*w+i;
    const contrast=pixels[k]-(pixels[k-2]+pixels[k+2]+pixels[k-2*w]+pixels[k+2*w])/4;
    if(Math.abs(contrast)<5)continue;
    const f=Math.max(-50,Math.min(50,contrast));
    field[k]=f;x[i]+=Math.abs(f);y[j]+=Math.abs(f);count++;
  }
  if(count<Math.max(200,w*h*0.009))return null;
  return {pixels,field,w,h,x,y};
}

export async function openScreenshot(bytes,extension){
  if(!Object.hasOwn(formats,extension))return null;
  // Keep the native decoder optional for the rest of the dashboard. Bound
  // decompressed pixels as well as the upload limit enforced at intake.
  const {default:sharp}=await import("sharp");
  const source=sharp(bytes,{limitInputPixels:16_000_000,failOn:"warning",pages:1});
  const meta=await source.metadata();
  if(meta.format!==formats[extension] || (meta.pages||1)!==1 ||
     Math.min(meta.width,meta.height)<96 || Math.max(meta.width,meta.height)>8192)return null;
  return source.autoOrient().flatten({background:"#fff"});
}

export async function screenshot(bytes,extension){
  const source=await openScreenshot(bytes,extension);
  if(!source)return null;
  const {data,info}=await source.greyscale()
    .resize(side,side,{fit:"inside"}).raw().toBuffer({resolveWithObject:true});
  if(info.channels!==1||Math.min(info.width,info.height)<56)return null;
  return features(data,info.width,info.height);
}

// Find offsets on one axis using the distribution of detail in columns or
// rows. A crop may remove more from one edge than the other. Ranking the
// projections first avoids testing every translation against every pixel.
function align(a,b,scale){
  const n=Math.round(b.length*scale);
  const lo=Math.ceil(Math.max(-n*.09,a.length*.52-n)),hi=Math.floor(Math.min(a.length-n*.91,a.length*.48));
  if(lo>hi)return null;
  const sampled=new Float32Array(n);
  let energy=0,sum=0;
  for(let i=0;i<n;i++){
    const p=Math.max(0,Math.min((i+.5)/scale-.5,b.length-1)),k=Math.floor(p);
    const v=b[k]+(p-k)*((b[k+1]??b[k])-b[k]);
    sampled[i]=v;energy+=v*v;sum+=v;
  }
  const variance=energy-sum*sum/n;
  if(variance<1)return null;
  let best=-1,offset=lo;
  for(let start=lo;start<=hi;start++){
    let dot=0,total=0,squares=0;
    const end=Math.min(n,a.length-start);
    for(let i=Math.max(0,-start);i<end;i++){
      const v=a[start+i];dot+=v*sampled[i];total+=v;squares+=v*v;
    }
    const r=(dot-total*sum/n)/Math.sqrt(variance*Math.max(1,squares-total*total/n));
    if(r>best){best=r;offset=start;}
  }
  return {offset,score:best};
}

// Verify the registration in two dimensions. Require agreement across many
// detailed regions to avoid matching a shared logo, toolbar or blank areas.
function agrees(a,b,sx,sy,left,top){
  const sample=b.pixels;
  const warped=new Float32Array(a.w*a.h);
  const x0=Math.max(0,Math.ceil(left+.5)),y0=Math.max(0,Math.ceil(top+.5));
  const x1=Math.min(a.w,Math.floor(b.w*sx+left-.5)),y1=Math.min(a.h,Math.floor(b.h*sy+top-.5));
  for(let j=y0;j<y1;j++){
    const v=(j+.5-top)/sy-.5,y=Math.floor(v),fy=v-y;
    for(let i=x0;i<x1;i++){
      const u=(i+.5-left)/sx-.5,x=Math.floor(u),fx=u-x,k=y*b.w+x;
      warped[j*a.w+i]=(sample[k]*(1-fx)+sample[k+1]*fx)*(1-fy)+(sample[k+b.w]*(1-fx)+sample[k+b.w+1]*fx)*fy;
    }
  }
  const tiles=new Float64Array(8*8*3);
  let xy=0,xx=0,yy=0,count=0;
  for(let j=y0+2;j<y1-2;j++){
    for(let i=x0+2;i<x1-2;i++){
      const k=j*a.w+i, f=a.field[k];
      let g=warped[k]-(warped[k-2]+warped[k+2]+warped[k-2*a.w]+warped[k+2*a.w])/4;
      g=Math.abs(g)<5?0:Math.max(-50,Math.min(50,g));
      if(!f&&!g)continue;
      const t=3*(8*Math.floor((j-y0)*8/(y1-y0))+Math.floor((i-x0)*8/(x1-x0)));
      tiles[t]+=f*f;tiles[t+1]+=g*g;tiles[t+2]+=f*g;
      xx+=f*f;yy+=g*g;xy+=f*g;count++;
    }
  }
  if(count<200||!xx||!yy)return false;
  let active=0,matching=0;
  for(let t=0;t<tiles.length;t+=3){
    const energy=tiles[t]+tiles[t+1];
    if(energy<3000)continue;
    active++;
    if(2*tiles[t+2]>.67*energy)matching++;
  }
  const correlation=xy/Math.sqrt(xx*yy);
  return active>=9 && matching>=Math.ceil(active*.83) && correlation>=.81;
}

function registered(a,b){
  const candidates=[];
  // At most ~1 pixel of drift over the long side between scale samples.
  for(let step=128;step>=72;step--){
    const s=step/128;
    const y=align(a.y,b.y,s);
    if(!y||y.score<.5)continue;
    const x=align(a.x,b.x,s);
    if(x&&x.score>.5)candidates.push({s,x:x.offset,y:y.offset,score:x.score+y.score});
  }
  for(const {s,x,y} of candidates.sort((a,b)=>b.score-a.score).slice(0,2)){
    if(agrees(a,b,s,s,x,y))return true;
    // Compensate for fractional crop coordinates after downsampling.
    // Limit the wider search to likely crops with aligned projections.
    const offsets=s<.96&&candidates[0].score>1.65?[0,-.35,.35,-.7,.7,-1,1,-1.35,1.35]:[0,-.35,.35,-.7,.7];
    for(const dx of offsets)for(const dy of offsets){
      if((dx||dy)&&agrees(a,b,s,s,x+dx,y+dy))return true;
    }
  }
  return false;
}

export function similarScreenshots(a,b){
  if(!a||!b)return false;
  // Full frame also handles resizes that change aspect ratio slightly.
  if(Math.abs(a.w*b.h/(b.w*a.h)-1)<.15&&agrees(a,b,a.w/b.w,a.h/b.h,0,0))return true;
  return registered(a,b)||registered(b,a);
}
