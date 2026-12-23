// Lab opt-in consent (BIZ nordicnode0010@gmail.com). Selective TS port
// of exact paste busker-lab-opt-in-consent-20261223-v1.py (10,441 B,
// sha256 c746b0aa…) + tests (5,599 B, e201a7b4…, 39 passed). Inert,
// NOT wired, data programme not launch: default OFF per-repo/scope,
// labs NEVER sponsors/advertisers, scrub+forbidden-key reject, revoke
// immediate+drops queue+deletion request, pool received-only fail $0.
export class ConsentError extends Error {}
export const SCOPES=["session_traces","tool_calls","outcomes"] as const;
export const CURRENT_TERMS_VERSION=1,CONSENT_TTL_DAYS=90,POOL_MULTIPLIER=3;
const ID=/^[a-z0-9][a-z0-9-]{2,63}$/;
const FORBIDDEN=new Set(["password","passwd","secret","api_key","apikey","token","access_token",
 "refresh_token","private_key","credential","credentials","authorization","cookie","session_cookie",
 "email","phone","full_name","address","ssn"]);
const SCRUB:[string,RegExp][]=[
 ["url_credentials",/(:\/\/)[^/@\s:]+:[^/@\s]+@/g],
 ["email",/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
 ["bearer",/bearer\s+[A-Za-z0-9._-]{8,}/gi],
 ["api_key",/\b(?:sk|pk|ghp|gho|xox[baprs])[-_][A-Za-z0-9_-]{8,}/g],
 ["aws_key",/\bAKIA[0-9A-Z]{16}\b/g],
 ["home_path",/(?:\/home|\/Users)\/[^/\s'"]+/g],
 ["windows_path",/[A-Za-z]:\\Users\\[^\\\s'"]+/g],
 ["ipv4",/\b(?:\d{1,3}\.){3}\d{1,3}\b/g],
 ["long_hex",/\b[0-9a-fA-F]{32,}\b/g],
 ["env_assignment",/\b[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|AUTH)[A-Z0-9_]*\s*=\s*\S+/gi]];
export function scrubText(text:string):[string,Record<string,number>]{
 if(typeof text!=="string")throw new ConsentError("text only");
 let clean=text;const counts:Record<string,number>={};
 for(const[name,re]of SCRUB){let n=0;
  clean=clean.replace(re,(...a:string[])=>{n++;return name==="url_credentials"?`${a[1]}[REDACTED]@`:`[REDACTED:${name}]`});
  if(n)counts[name]=n}return[clean,counts]}
export function scrubRecord(rec:Record<string,unknown>):[Record<string,string>,Record<string,number>]{
 if(!rec||typeof rec!=="object"||!Object.keys(rec).length)throw new ConsentError("non-empty record");
 if(Object.keys(rec).some(k=>FORBIDDEN.has(k.toLowerCase())))throw new ConsentError("forbidden keys");
 const clean:Record<string,string>={},total:Record<string,number>={};
 for(const[k,v]of Object.entries(rec)){if(typeof v!=="string")throw new ConsentError("text values");
  const[c,n]=scrubText(v);clean[k]=c;for(const[x,y]of Object.entries(n))total[x]=(total[x]??0)+y}
 return[clean,total]}
export interface ConsentRecord{repo_ref:string;scopes:Set<string>;granted_day:number;
 terms_version:number;revoked_day:number|null}
const active=(r:ConsentRecord,s:string,d:number,tv=CURRENT_TERMS_VERSION)=>
 SCOPES.includes(s as typeof SCOPES[number])&&r.scopes.has(s)&&
 !(r.revoked_day!==null&&d>=r.revoked_day)&&r.terms_version===tv&&
 d>=r.granted_day&&d-r.granted_day<CONSENT_TTL_DAYS;
export class ConsentBook{
 records=new Map<string,ConsentRecord>();kill_switch=false;
 deletion_requests:{repo_ref:string;revoked_day:number;scopes:string[]}[]=[];
 grant(repo:string,scopes:string[],d:number,tv=CURRENT_TERMS_VERSION){
  if(!ID.test(repo))throw new ConsentError("opaque slug");
  const s=new Set(scopes);
  if(!s.size||![...s].every(x=>SCOPES.includes(x as typeof SCOPES[number])))throw new ConsentError("scopes");
  if(tv!==CURRENT_TERMS_VERSION)throw new ConsentError("stale terms");
  const r={repo_ref:repo,scopes:s,granted_day:d,terms_version:tv,revoked_day:null};
  this.records.set(repo,r);return r}
 revoke(repo:string,d:number){const r=this.records.get(repo);
  if(!r||r.revoked_day!==null)return new Set<string>();
  r.revoked_day=d;this.deletion_requests.push({repo_ref:repo,revoked_day:d,scopes:[...r.scopes].sort()});
  return r.scopes}
 can_share(repo:string,scope:string,recipient:string,d:number,tv=CURRENT_TERMS_VERSION):[boolean,string]{
  if(recipient!=="lab")return[false,"recipient_not_lab"];
  if(this.kill_switch)return[false,"kill_switch"];
  const r=this.records.get(repo);if(!r)return[false,"default_off_no_consent"];
  if(r.revoked_day!==null&&d>=r.revoked_day)return[false,"revoked"];
  if(r.terms_version!==tv)return[false,"terms_version_mismatch_reconsent"];
  if(!r.scopes.has(scope))return[false,"scope_not_consented"];
  if(!active(r,scope,d,tv))return[false,"expired_or_not_yet_granted"];
  return[true,"consented_lab"]}
}
export class ShareQueue{
 queued:[string,string,Record<string,string>][]=[];
 book:ConsentBook;constructor(book:ConsentBook){this.book=book}
 enqueue(repo:string,scope:string,rec:Record<string,unknown>,d:number){
  const[ok,reason]=this.book.can_share(repo,scope,"lab",d);
  if(!ok)throw new ConsentError(`not eligible: ${reason}`);
  const[clean,counts]=scrubRecord(rec);this.queued.push([repo,scope,clean]);return[clean,counts] as const}
 drain(d:number){const send:Record<string,string>[]=[];let dropped=0;
  for(const[repo,scope,clean]of this.queued)
   if(this.book.can_share(repo,scope,"lab",d)[0])send.push(clean);else dropped++;
  this.queued=[];return[send,dropped] as const}
}
const checkCents=(n:string,v:number)=>{if(!Number.isInteger(v)||v<0)throw new ConsentError(`${n} cents`)};
export function labPoolCents(cash:number|null,credits:number|null,spent=0,users=0,base=0){
 if(cash===null||credits===null)return 0;
 checkCents("cash",cash);checkCents("credits",credits);checkCents("spent",spent);checkCents("base",base);
 if(!Number.isInteger(users)||users<0)throw new ConsentError("users");
 const received=cash+credits,reserve=Math.ceil(received*20/100);
 const avail=Math.max(0,received-reserve-spent);
 return users===0||base===0?avail:Math.min(avail,users*base*POOL_MULTIPLIER)}
export function aggregateReport(book:ConsentBook,d:number){
 const recs=[...book.records.values()];
 return{repos_with_consent_record:recs.length,
  repos_active:recs.filter(r=>[...r.scopes].some(s=>active(r,s,d))).length,
  repos_revoked:recs.filter(r=>r.revoked_day!==null).length,
  deletion_requests:book.deletion_requests.length,kill_switch:book.kill_switch,
  recipient_classes_allowed:["lab"],sponsors_receive_data:false}}
