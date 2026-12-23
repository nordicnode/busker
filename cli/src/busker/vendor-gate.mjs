// Vendor/subprocessor gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported vendor 15,637 B sha256 e498c454…
// ok51 — exact paste never arrived HAL-side, selective landing,
// not verbatim). A vendor touching user data needs a signed DPA,
// security review, disclosed subprocessors, retention/deletion,
// breach-notice commitment, no-training term and a current review
// date. Ad partners never receive code/prompts. Pure; onboards,
// approves and sends nothing.
const ROLES=new Set(["processor","subprocessor","ad_partner","infrastructure"]);
function rec(v){return v!==null&&typeof v==="object"&&!Array.isArray(v);}
function get(o,k){try{return{ok:true,v:o?.[k]};}catch{return{ok:false};}}
function slug(v){return typeof v==="string"&&/^[a-z][a-z0-9_-]{1,63}$/.test(v);}
function date(v){return typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v));}
export function assessVendor(input){
  const deny=(reason)=>Object.freeze({approved:false,reason,approve_authorized:false,onboard_authorized:false});
  if(!rec(input))return deny("junk_input");
  const allowed=new Set(["vendor","role","data_categories","dpa_signed","security_reviewed","subprocessors_disclosed","retention_days","deletion_on_exit","breach_notice_hours","no_training","receives_code_or_prompts","review_date","as_of","exit_plan"]);
  for(const k of Object.keys(input))if(!allowed.has(k))return deny("unknown_field");
  const g={};for(const k of allowed){const r=get(input,k);if(!r.ok)return deny("throwing_getter");g[k]=r.v;}
  if(!slug(g.vendor)||!ROLES.has(g.role)||!date(g.as_of))return deny("junk_input");
  if(g.role==="ad_partner"&&g.receives_code_or_prompts===true)return deny("ad_partner_code_prompts_forbidden");
  if(!Array.isArray(g.data_categories)||g.data_categories.length>16||g.data_categories.some(c=>!slug(c)))return deny("categories_invalid");
  const touches=g.data_categories.length>0;
  if(touches&&g.dpa_signed!==true)return deny("dpa_missing");
  if(g.security_reviewed!==true)return deny("security_review_missing");
  if(touches&&g.subprocessors_disclosed!==true)return deny("subprocessors_undisclosed");
  if(touches&&(!Number.isSafeInteger(g.retention_days)||g.retention_days<0||g.retention_days>3650))return deny("retention_unknown");
  if(touches&&g.deletion_on_exit!==true)return deny("deletion_on_exit_missing");
  if(touches&&(!Number.isSafeInteger(g.breach_notice_hours)||g.breach_notice_hours<1||g.breach_notice_hours>72))return deny("breach_notice_missing");
  if(touches&&g.no_training!==true)return deny("training_not_excluded");
  if(!date(g.review_date)||g.review_date<g.as_of)return deny("review_stale");
  if(g.exit_plan!==true)return deny("exit_plan_missing");
  return Object.freeze({approved:true,reason:"vendor_gate_passed",approve_authorized:false,onboard_authorized:false});
}
