// Carbon-claims gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported carbon 18,352 B ok65 — exact paste
// never arrived HAL-side, selective landing, not verbatim).
// Environmental claims need a measured basis, scope, period and
// methodology; offsets are reported separately and never silently
// netted; "carbon neutral"/"net zero"/"green" absolutes require
// verified, current, retired-credit evidence. Estimates must be
// labelled estimates. Pure; publishes nothing.
const ABSOLUTES=["carbon neutral","net zero","climate neutral","green","eco friendly","zero emissions"];
function rec(v){return v!==null&&typeof v==="object"&&!Array.isArray(v);}
function get(o,k){try{return{ok:true,v:o?.[k]};}catch{return{ok:false};}}
function date(v){return typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v));}
function num(v){return typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=1e12;}
export function assessCarbonClaim(input){
  const deny=(reason)=>Object.freeze({publishable:false,reason,publish_authorized:false});
  if(!rec(input))return deny("junk_input");
  const allowed=new Set(["claim_text","basis","scopes","period_start","period_end","as_of","methodology","gross_kg_co2e","offsets_kg_co2e","offsets_retired","verified","labelled_estimate"]);
  for(const k of Object.keys(input))if(!allowed.has(k))return deny("unknown_field");
  const g={};for(const k of allowed){const r=get(input,k);if(!r.ok)return deny("throwing_getter");g[k]=r.v;}
  if(typeof g.claim_text!=="string"||g.claim_text.length<3||g.claim_text.length>280)return deny("junk_claim");
  if(!["measured","estimated"].includes(g.basis))return deny("basis_unknown");
  if(g.basis==="estimated"&&g.labelled_estimate!==true)return deny("estimate_unlabelled");
  if(!Array.isArray(g.scopes)||g.scopes.length===0||g.scopes.some(s=>![1,2,3].includes(s))||new Set(g.scopes).size!==g.scopes.length)return deny("scopes_missing");
  if(!date(g.period_start)||!date(g.period_end)||!date(g.as_of)||g.period_start>g.period_end||g.period_end>g.as_of)return deny("period_invalid");
  if(typeof g.methodology!=="string"||!/^[a-z][a-z0-9_-]{2,63}$/.test(g.methodology))return deny("methodology_missing");
  if(!num(g.gross_kg_co2e)||!num(g.offsets_kg_co2e))return deny("figures_invalid");
  if(g.offsets_kg_co2e>0&&g.offsets_retired!==true)return deny("offsets_not_retired");
  const text=g.claim_text.toLowerCase();
  const absolute=ABSOLUTES.some(a=>text.includes(a));
  if(absolute){
    if(g.basis!=="measured"||g.verified!==true)return deny("absolute_unverified");
    if(g.offsets_kg_co2e<g.gross_kg_co2e)return deny("absolute_not_covered");
    const ageDays=(Date.parse(g.as_of)-Date.parse(g.period_end))/86400000;
    if(ageDays>365)return deny("absolute_stale");
  }
  return Object.freeze({publishable:true,reason:"claim_substantiated",net_kg_co2e:Math.max(0,g.gross_kg_co2e-g.offsets_kg_co2e),offsets_reported_separately:true,publish_authorized:false});
}
