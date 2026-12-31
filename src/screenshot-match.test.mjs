import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { screenshot, similarScreenshots } from "./screenshot-match.mjs";

// Deterministic synthetic receipt UI. Keep its chrome fixed for negative controls.
export function receiptSVG(seed=1){
  let state=seed;
  function random(){state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296;}
  const hex=n=>Array.from({length:n},()=>Math.floor(random()*16).toString(16)).join("");
  const lines=["Transaction","From","To","Block","Amount","Fee","Reference","Token","Balance","Time"];
  const fields=lines.map((label,i)=>{
    const value=i===3?String(Math.round(random()*1e7)):i===4||i===5||i===8?(random()*100).toFixed(6)+" TEST":hex(13);
    return '<path d="M32 '+(210+i*68)+'h440" stroke="#2e4059"/><text x="32" y="'+(253+i*68)+'">'+label+'</text><text fill="#a6f0eb" x="239" y="'+(253+i*68)+'">'+value+'</text>';
  }).join("");
  return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="504" height="918"><rect width="504" height="918" fill="#101927"/><g fill="#eef2fa" font-family="sans-serif" font-size="22"><text x="32" y="56" font-size="28">Transaction details</text><circle cx="65" cy="137" r="28" fill="#1cee96"/><text x="114" y="145" font-size="30">'+(random()*50).toFixed(3)+' TestUSDT</text>'+fields+'</g></svg>');
}
const original=await sharp(receiptSVG()).png().toBuffer();
const feature=await screenshot(original,"png");
test("visual checks identify resizes, re-encoding, edits and off-centre crops",async()=>{
  assert.ok(feature);
  const variants=[
    ["resized",sharp(original).resize(290),"png"],
    ["compressed",sharp(original).resize(350).jpeg({quality:65}),"jpg"],
    ["off-centre crop",sharp(original).extract({left:51,top:114,width:440,height:762}),"png"],
    ["vertical crop",sharp(original).extract({left:0,top:184,width:504,height:668}),"png"],
    ["side crop",sharp(original).extract({left:97,top:0,width:400,height:918}),"png"],
    ["cropped and resized",sharp(original).extract({left:40,top:141,width:422,height:670}).resize(320).webp(),"webp"],
    ["annotated",sharp(original).composite([{input:Buffer.from('<svg width="200" height="60"><rect x="2" y="2" width="192" height="52" fill="none" stroke="#ffbd55" stroke-width="4"/></svg>'),left:220,top:282}]),"png"],
    ["lightened",sharp(original).linear(1.03,12),"png"],
    ["tight JPEG crop",sharp(original).extract({left:35,top:195,width:464,height:638}).resize(334).jpeg({quality:80}),"jpg"],
    ["shifted JPEG crop",sharp(original).extract({left:34,top:178,width:438,height:694}).resize(315).jpeg({quality:80}),"jpg"]
  ];
  const missed=[];
  for(const [label,image,type] of variants){
    const f=await screenshot(await image.toBuffer(),type);
    if(!similarScreenshots(feature,f)||!similarScreenshots(f,feature))missed.push(label);
  }
  assert.deepEqual(missed,[]);
});
test("ignore other receipts with the same layout and low-detail or tiny inputs",async()=>{
  for(const seed of [2,3,42,203,505]){
    const bytes=await sharp(receiptSVG(seed)).png().toBuffer();
    assert.equal(similarScreenshots(feature,await screenshot(bytes,"png")),false,"different transfer "+seed);
  }
  assert.equal(await screenshot(await sharp(original).resize(40).png().toBuffer(),"png"),null);
  assert.equal(await screenshot(await sharp({create:{width:480,height:1024,channels:3,background:"#a4b5c6"}}).png().toBuffer(),"png"),null);
  assert.equal(await screenshot(original,"jpg"),null);
  assert.equal(similarScreenshots(null,feature),false);
});
