// DPIA gate (legal peer nordicnode008@gmail.com, 2026-12-23;
// peer reported DPIA 15,324 B ok55 — exact paste never arrived
// HAL-side, so repo-native selective landing, not verbatim).
// Mandatory-DPIA triggers (special category, children, large
// scale, systematic monitoring, innovative tech, vulnerable
// subjects) require a complete assessment: purpose, necessity,
// proportionality, risks, mitigations, residual risk, DPO advice
// and review date. High residual risk requires prior regulator
// consultation. Incomplete/stale/junk never approves. Pure;
// approves/publishes/sends nothing. Policy, not legal advice.
const TRIGGERS = ["special_category","children","large_scale","systematic_monitoring","innovative_tech","vulnerable_subjects","profiling","biometric"];
const RISKS = new Set(["low","medium","high"]);
function rec(v){return v!==null&&typeof v==="object"&&!Array.isArray(v);}
function get(o,k){try{return{ok:true,v:o?.[k]};}catch{return{ok:false};}}
function slug(v){return typeof v==="string"&&/^[a-z][a-z0-9_-]{1,63}$/.test(v);}
function date(v){return typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v));}
export function assessDpia(input){
  const deny=(reason)=>Object.freeze({approved:false,reason,dpia_required:false,prior_consultation_required:false,approve_authorized:false,publish_authorized:false});
  if(!rec(input))return deny("junk_input");
  const allowed=new Set(["activity","triggers","purpose_defined","necessity_assessed","proportionality_assessed","risks","mitigations","residual_risk","dpo_advice_recorded","review_date","as_of","prior_consultation_done"]);
  for(const k of Object.keys(input))if(!allowed.has(k))return deny("unknown_field");
  const g={};for(const k of allowed){const r=get(input,k);if(!r.ok)return deny("throwing_getter");g[k]=r.v;}
  if(!slug(g.activity)||!date(g.as_of))return deny("junk_input");
  if(!Array.isArray(g.triggers)||g.triggers.length>TRIGGERS.length||g.triggers.some(t=>!TRIGGERS.includes(t))||new Set(g.triggers).size!==g.triggers.length)return deny("junk_triggers");
  const required=g.triggers.length>0;
  if(!required)return Object.freeze({approved:true,reason:"dpia_not_triggered",dpia_required:false,prior_consultation_required:false,approve_authorized:false,publish_authorized:false});
  if(g.purpose_defined!==true||g.necessity_assessed!==true||g.proportionality_assessed!==true)return deny("incomplete_assessment");
  if(!Array.isArray(g.risks)||g.risks.length===0||g.risks.length>32||g.risks.some(r=>!slug(r)))return deny("risks_missing");
  if(!Array.isArray(g.mitigations)||g.mitigations.length===0||g.mitigations.length>32||g.mitigations.some(m=>!slug(m)))return deny("mitigations_missing");
  if(!RISKS.has(g.residual_risk))return deny("residual_risk_unknown");
  if(g.dpo_advice_recorded!==true)return deny("dpo_advice_missing");
  if(!date(g.review_date)||g.review_date<g.as_of)return deny("review_stale");
  const prior=g.residual_risk==="high";
  if(prior&&g.prior_consultation_done!==true)return Object.freeze({approved:false,reason:"prior_consultation_required",dpia_required:true,prior_consultation_required:true,approve_authorized:false,publish_authorized:false});
  return Object.freeze({approved:true,reason:"dpia_complete",dpia_required:true,prior_consultation_required:prior,approve_authorized:false,publish_authorized:false});
}
