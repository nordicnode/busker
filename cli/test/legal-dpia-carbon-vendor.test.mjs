import test from "node:test";
import assert from "node:assert/strict";
import { assessDpia } from "../src/busker/dpia.mjs";
import { assessCarbonClaim } from "../src/busker/carbon-claims.mjs";
import { assessVendor } from "../src/busker/vendor-gate.mjs";

const dpia={activity:"lab_opt_in",triggers:["large_scale"],purpose_defined:true,necessity_assessed:true,proportionality_assessed:true,risks:["reidentification"],mitigations:["scrub_preview"],residual_risk:"medium",dpo_advice_recorded:true,review_date:"2027-01-01",as_of:"2026-12-23",prior_consultation_done:false};
test("dpia complete approves, authorizes nothing",()=>{const r=assessDpia(dpia);assert.equal(r.approved,true);assert.equal(r.approve_authorized,false);});
test("dpia not triggered",()=>assert.equal(assessDpia({...dpia,triggers:[]}).reason,"dpia_not_triggered"));
test("dpia high residual needs prior consultation",()=>assert.equal(assessDpia({...dpia,residual_risk:"high"}).reason,"prior_consultation_required"));
test("dpia stale review denies",()=>assert.equal(assessDpia({...dpia,review_date:"2026-01-01"}).approved,false));
test("dpia junk/unknown/throwing deny",()=>{assert.equal(assessDpia(null).approved,false);assert.equal(assessDpia({...dpia,email:"a@b.c"}).approved,false);assert.equal(assessDpia(Object.defineProperty({...dpia},"risks",{get(){throw new Error("x");}})).approved,false);});

const carbon={claim_text:"Measured footprint for 2026",basis:"measured",scopes:[1,2],period_start:"2026-01-01",period_end:"2026-12-01",as_of:"2026-12-23",methodology:"ghg_protocol",gross_kg_co2e:100,offsets_kg_co2e:0,offsets_retired:false,verified:true,labelled_estimate:false};
test("carbon measured claim substantiated",()=>assert.equal(assessCarbonClaim(carbon).publishable,true));
test("carbon absolute unverified denies",()=>assert.equal(assessCarbonClaim({...carbon,claim_text:"We are carbon neutral",verified:false,offsets_kg_co2e:100,offsets_retired:true}).publishable,false));
test("carbon absolute uncovered denies",()=>assert.equal(assessCarbonClaim({...carbon,claim_text:"Net zero",offsets_kg_co2e:10,offsets_retired:true}).publishable,false));
test("carbon unlabelled estimate denies",()=>assert.equal(assessCarbonClaim({...carbon,basis:"estimated"}).publishable,false));
test("carbon unretired offsets deny",()=>assert.equal(assessCarbonClaim({...carbon,offsets_kg_co2e:5}).publishable,false));

const vendor={vendor:"cloud_host",role:"processor",data_categories:["account_id"],dpa_signed:true,security_reviewed:true,subprocessors_disclosed:true,retention_days:365,deletion_on_exit:true,breach_notice_hours:48,no_training:true,receives_code_or_prompts:false,review_date:"2027-06-01",as_of:"2026-12-23",exit_plan:true};
test("vendor gate passes, authorizes nothing",()=>{const r=assessVendor(vendor);assert.equal(r.approved,true);assert.equal(r.onboard_authorized,false);});
test("vendor ad partner code/prompts forbidden",()=>assert.equal(assessVendor({...vendor,role:"ad_partner",receives_code_or_prompts:true}).reason,"ad_partner_code_prompts_forbidden"));
test("vendor missing DPA/training term denies",()=>{assert.equal(assessVendor({...vendor,dpa_signed:false}).approved,false);assert.equal(assessVendor({...vendor,no_training:false}).approved,false);});
test("vendor stale review denies",()=>assert.equal(assessVendor({...vendor,review_date:"2026-01-01"}).approved,false));
test("vendor junk denies",()=>assert.equal(assessVendor("x").approved,false));
