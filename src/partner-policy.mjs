import { getAddress, id, isAddress, ZeroAddress } from "ethers";

export const partnerStages={submitted:"Submitted",review:"In review",rejected:"Rejected",approved:"Approved",suspended:"Suspended"};
export const ratings={green:"Normal",blue:"Enhanced monitoring",yellow:"Restricted",red:"Suspended"};
export const factors={
  liquidity:"Liquidity depth, stability and locks",
  market:"Volume quality, market cap and concentration",
  contract:"Contract security, upgrades and audits",
  controls:"Owner permissions, treasury and key controls",
  transparency:"Ownership, disclosures and representation",
  incidents:"Incidents, abnormal signals and remediation"
};
export const findings={unknown:"Missing evidence",clear:"Checked · normal",watch:"Monitor",limit:"Restrict",critical:"Critical"};
export const partnerFields={
  name:["Project name",2,65],symbol:["Token symbol",1,14],website:["Official website",9,210],
  email:["Contact email",6,160],entity:["Legal entity or project structure",2,150],
  control:["Ownership and control",8,460],treasury:["Treasury arrangements",8,460],
  liquidity:["Liquidity and lock evidence",8,460],audit:["Security audits and incident history",8,460],
  permissions:["Contract permissions and upgrades",8,460],plan:["Proposed purchase integration",8,600]
};
export const policyVersion="BSC-97-partners-v1";
export const policyText="I represent this project and consent to review of these details. If approved, the project name, symbol, website, testnet contract, rating and status will be public. Integration requires separate technical checks.";
export class PartnerError extends Error {
  constructor(message,status=400){super(message);this.status=status;}
}
export function assertPartner(ok,message,status){if(!ok) throw new PartnerError(message,status);}
export function checkedText(raw,label,min=1,max=600){
  const value=typeof raw==="string"?raw.trim():"";
  assertPartner(value.length>=min && value.length<=max && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value) &&
    !/\b(?:0x)?[a-f0-9]{64}\b|(?:seed phrase|private key|password)\s*(?:is|[:=])/i.test(value),
    label+" must be "+min+"–"+max+" characters on one line. Leave out secrets.");
  return value;
}
export function application(input,now) {
  assertPartner(input && input.chain===97 && input.policy===policyVersion && input.accepted===true,"Confirm the BSC Testnet application terms.");
  assertPartner(Number.isSafeInteger(input.issued) && input.issued>=now-600 && input.issued<=now+60,"Application expired. Review and sign again.");
  assertPartner(isAddress(input.wallet) && getAddress(input.wallet)!==ZeroAddress,"Connect your applicant wallet.");
  assertPartner(isAddress(input.token) && getAddress(input.token)!==ZeroAddress,"Use a valid BSC Testnet token address.");
  const data={wallet:getAddress(input.wallet),token:getAddress(input.token),chain:97,policy:policyVersion,accepted:true,issued:input.issued};
  for(const [field,[label,min,max]] of Object.entries(partnerFields))
    data[field]=checkedText(input[field],label,min,max);
  assertPartner(/^[A-Za-z0-9.-]+$/.test(data.symbol),"Use letters, numbers, dots or hyphens in the symbol.");
  assertPartner(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email),"Enter a valid contact email.");
  let site;
  try{site=new URL(data.website);}catch{ /* validated below */ }
  assertPartner(site?.protocol==="https:" && site.hostname.includes(".") && !site.username && !site.password &&
    !site.port && !site.search && !site.hash && !/^[\d.]+$/.test(site.hostname) && !/[\\\s]/.test(data.website) && site.href.length<=210,
    "Use a public HTTPS website without credentials, query or fragment.");
  data.website=site.href;
  return data;
}
export const partnerId=data=>id([policyVersion,data.token.toLowerCase(),data.wallet.toLowerCase()].join("/")).slice(2);
export const partnerRef=key=>"SF-P-"+key.slice(0,16).toUpperCase();
export function partnerMessage(data,origin){
  return ["SafeFi | Partner application",origin,"BSC Testnet (97)","Project: "+data.name+" ("+data.symbol+")",
    "Token: "+data.token,"Applicant: "+data.wallet,"Website: "+data.website,policyText,
    "Application hash: "+id(JSON.stringify(data)),"Issued: "+new Date(data.issued*1000).toISOString(),
    "Valid for 10 minutes. No transaction, token approval or payment."].join("\n");
}
export function riskOf(checks) {
  const values=Object.keys(factors).map(k=>checks?.[k]);
  if(values.some(v=>!Object.hasOwn(findings,v))) return null;
  if(values.includes("critical")) return "red";
  if(values.includes("unknown")||values.includes("limit")) return "yellow";
  return values.includes("watch")?"blue":"green";
}
export const canIssue=r=>r?.status==="approved" && ["green","blue"].includes(r.rating);
export const badgePath=token=>"#verify/"+token;
