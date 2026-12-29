import { formatUnits, getAddress, id, isHexString, parseUnits } from "ethers";
import { pilot } from "./claim-index.mjs";
import { manifest } from "./evidence.mjs";

export const windowSeconds = 30*86400;
export const types = ["Token transfer failed", "Unexpected token amount", "Trading or liquidity issue", "Suspected contract incident", "Other incident"];
export const same = (a,b) => !!a && !!b && a.toLowerCase()===b.toLowerCase();
export const storageKey = row => "safefi:report:97:"+row.id;
export function savedReport(row) {
  try {
    const value=JSON.parse(localStorage.getItem(storageKey(row)));
    return value?.reference===reference(row.id) && Number.isFinite(Date.parse(value.receivedAt)) ? value : null;
  } catch { return null; }
}
export const reference = coverageId => "SF97-"+coverageId.slice(2,18).toUpperCase();
export const isProduction = host => ["safefi.net","www.safefi.net","safefi-platform.netlify.app"].includes(host);

export class ReportError extends Error {
  constructor(message, status=400) { super(message); this.status=status; }
}
function check(pass, message) { if(!pass) throw new ReportError(message); }

export function unavailable(row,now) {
  if (!row) return "Choose a protected purchase first.";
  if (row.payout) return "This receipt has already paid out.";
  if (now>row.purchase.time+windowSeconds) return "The 30-day testnet window has closed.";
  if (row.claims.length) return "A monitor has already approved a claim for this receipt. Follow it in Claims.";
  return "";
}

function evidenceLink(raw) {
  if (!raw) return "";
  let url;
  try { url=new URL(raw); } catch { /* handled below */ }
  check(url && raw.length<=512 && url.protocol==="https:" && !url.username && !url.password &&
    !url.search && !url.hash && !url.port && url.hostname.includes(".") && !/^[\d.]+$/.test(url.hostname) &&
    !/[\s\\]/.test(raw), "Use a public HTTPS link without passwords, query parameters or fragments.");
  return url.href;
}

// This fixed field order is part of the signed report format. Never pass an
// arbitrary object from the request to storage, a wallet, or the public index.
export function normalize(input,now) {
  check(input && typeof input==="object" && !Array.isArray(input),"Missing report.");
  const {coverageId,purchaseHash,recipient,category,incidentTime,loss,description,evidence,signedAt,agreed}=input;
  const attached=Object.hasOwn(input,"files");
  check(Object.keys(input).length===(attached?11:10) && agreed===true,"Confirm the testnet terms before submitting.");
  const files=attached?manifest(input.files):[];
  check(!attached||files.length>0,"Choose a file or remove the empty attachment list.");
  check(isHexString(coverageId,32) && isHexString(purchaseHash,32) && isHexString(recipient,20),"Invalid purchase details.");
  check(types.includes(category),"Select an incident type.");
  check(Number.isSafeInteger(incidentTime) && incidentTime>0 && incidentTime<=now,"Choose an incident time that has already passed.");
  check(typeof loss==="string" && /^(?:0|[1-9]\d{0,17})(?:\.\d{1,6})?$/.test(loss) && parseUnits(loss,6)>0n,
    "Enter a positive loss in TestUSDC with up to six decimal places.");
  check(typeof description==="string" && description.trim().length>=30 && description.length<=1600,
    "Describe the incident in 30 to 1,600 characters.");
  check(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(description) &&
    !/\b(?:0x)?[a-f0-9]{64}\b|(?:seed phrase|private key|recovery phrase|password)\s*(?:is|[:=])/i.test(description),
    "Remove secrets and long hexadecimal values. Use a public explorer link for transaction evidence.");
  check(typeof evidence==="string","Check the evidence link.");
  check(Number.isSafeInteger(signedAt) && signedAt>=now-600 && signedAt<=now+60,"The signature has expired or your clock is incorrect. Check the time and sign again.");
  return {coverageId:coverageId.toLowerCase(),purchaseHash:purchaseHash.toLowerCase(),recipient:getAddress(recipient.toLowerCase()),
    category,incidentTime,loss:formatUnits(parseUnits(loss,6),6),description:description.trim().replace(/\r\n?/g,"\n"),
    evidence:evidenceLink(evidence.trim()),signedAt,agreed:true,...(attached?{files}:{})};
}

export function validateReceipt(report,row,now) {
  check(row && row.id===report.coverageId && row.purchase.hash===report.purchaseHash,"Purchase and coverage ID do not match.");
  check(same(row.recipient,report.recipient),"Use the recipient wallet recorded on the purchase.");
  const issue=unavailable(row,now);
  if (issue) throw new ReportError(issue,409);
  check(report.incidentTime>=row.purchase.time && report.incidentTime<=row.purchase.time+windowSeconds,
    "The incident must fall within 30 days after this purchase.");
  check(parseUnits(report.loss,6)<=row.gross-row.premium,"The reported loss exceeds the net purchase amount.");
}

export function statement(report,origin,settlement=pilot.usdtClaimSettlement) {
  return [
    "SafeFi | Submit a BSC Testnet incident report",
    "Site: "+origin,
    "Network: BSC Testnet (97)",
    "Settlement: "+settlement,
    "Recipient: "+report.recipient,
    "Coverage: "+report.coverageId,
    "Purchase: "+report.purchaseHash,
    "Incident: "+report.category+" at "+new Date(report.incidentTime*1000).toISOString(),
    "Estimated loss: "+report.loss+" TestUSDC",
    ...(report.files?["Private attachments: "+report.files.length+" (included in the report hash)"]:[]),
    "Report hash: "+id(JSON.stringify(report)),
    "Issued: "+new Date(report.signedAt*1000).toISOString(),
    "Valid for 10 minutes. This message requests a manual review only. It cannot authorize a transfer or a payout.",
  ].join("\n");
}
