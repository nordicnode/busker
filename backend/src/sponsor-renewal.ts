// Sponsor renewal/churn (BIZ nordicnode0010@gmail.com). Selective TS
// port of exact paste busker-sponsor-renewal-churn-20261223-v1.py
// (9,978 B, sha256 bdc19c0f…) + tests (6,984 B, 87c7852f…, 20 OK).
// Inert: $50/week flat exact received only, max1 active, manual renewal,
// late=reactivation+churn, cancel refund/roll-forward, aggregate only.
export const PRICE_CENTS=5000,TERM_DAYS=7,MAX_ACTIVE_SPONSORS=1;
const DAILY=[715,715,714,714,714,714,714],SLOT=/^[a-z0-9][a-z0-9_-]{0,31}$/;
const validDay=(d:number)=>Number.isInteger(d)&&d>=0;
export interface Term{slot:string;start_day:number;end_day:number;weeks_paid:number;
 cancel_at_end:boolean;state:string;earned_cents:number}
export class RenewalBook{
 terms=new Map<string,Term>(); payments=new Set<string>(); rollforward_days=new Map<string,number>();
 renewals=0;reactivations=0;churn_voluntary=0;churn_nonpayment=0;refunds_cents=0;received_cents=0;
 completed_weeks:number[]=[];
 #pay(id:string,c:number){if(!id||this.payments.has(id)||c!==PRICE_CENTS)return false;
  this.payments.add(id);this.received_cents+=c;return true}
 #active(d:number){return [...this.terms.values()].filter(t=>t.state==="active"&&t.start_day<=d&&d<t.end_day).length}
 #churn(t:Term,kind:string){t.state=kind;this.completed_weeks.push(t.weeks_paid);
  if(kind==="churn_voluntary")this.churn_voluntary++;else this.churn_nonpayment++}
 start(slot:string,d:number,pay:string,c:number){if(!validDay(d)||!SLOT.test(slot))return false;
  const old=this.terms.get(slot);if(old?.state==="active"&&d<old.end_day)return false;
  if(this.#active(d)>=MAX_ACTIVE_SPONSORS||!this.#pay(pay,c))return false;
  const credit=this.rollforward_days.get(slot)??0;this.rollforward_days.delete(slot);
  this.terms.set(slot,{slot,start_day:d,end_day:d+TERM_DAYS+credit,weeks_paid:1,
   cancel_at_end:false,state:"active",earned_cents:0});return true}
 renew(slot:string,d:number,pay:string,c:number):string|null{const t=this.terms.get(slot);
  if(!t||!validDay(d)||d<t.start_day||t.state==="churn_voluntary")return null;
  const late=t.state==="churn_nonpayment"||d>t.end_day;
  if(late&&this.#active(d)>=MAX_ACTIVE_SPONSORS)return null;
  if(!this.#pay(pay,c))return null;
  if(!late){t.end_day+=TERM_DAYS;t.weeks_paid++;t.cancel_at_end=false;this.renewals++;return "renewed"}
  if(t.state==="active")this.#churn(t,"churn_nonpayment");
  const credit=this.rollforward_days.get(slot)??0;this.rollforward_days.delete(slot);
  this.terms.set(slot,{slot,start_day:d,end_day:d+TERM_DAYS+credit,weeks_paid:1,
   cancel_at_end:false,state:"active",earned_cents:0});this.reactivations++;return "reactivated"}
 cancel(slot:string,d:number,immediate=false,remedy="refund"){
  const t=this.terms.get(slot);if(!t||!validDay(d)||t.state!=="active")return null;
  if(!immediate){t.cancel_at_end=true;return{refund_cents:0,rollforward_days:0}}
  if(remedy!=="refund"&&remedy!=="roll_forward")return null;
  const delivered=Math.min(Math.max(d-t.start_day,0),TERM_DAYS);
  const earned=DAILY.slice(0,delivered).reduce((a,b)=>a+b,0);
  t.earned_cents=earned;const undelivered=TERM_DAYS-delivered;
  const refund=remedy==="refund"?PRICE_CENTS-earned:0;
  if(remedy==="roll_forward")this.rollforward_days.set(slot,undelivered);
  this.refunds_cents+=refund;this.#churn(t,"churn_voluntary");
  return{refund_cents:refund,rollforward_days:remedy==="roll_forward"?undelivered:0}}
 expire(d:number){const out:string[]=[];for(const t of this.terms.values())
   if(t.state==="active"&&d>=t.end_day){this.#churn(t,t.cancel_at_end?"churn_voluntary":"churn_nonpayment");out.push(t.slot)}
  return out}
 serving_allowed(slot:string,d:number){const t=this.terms.get(slot);
  return !!t&&t.state==="active"&&t.start_day<=d&&d<t.end_day}
 earned_cents(slot:string,d:number){const t=this.terms.get(slot);if(!t)return 0;
  if(t.earned_cents)return t.earned_cents;
  const delivered=Math.min(Math.max(d-t.start_day,0),TERM_DAYS*t.weeks_paid);
  let e=0;for(let i=0;i<delivered;i++)e+=DAILY[i%TERM_DAYS]??0;return Math.min(e,PRICE_CENTS*t.weeks_paid)}
 clawback_reserve_cents(d:number){let e=0;for(const s of this.terms.keys())e+=this.earned_cents(s,d);
  return Math.ceil(e*20/100)}
 aggregate(d:number){const decided=this.renewals+this.churn_voluntary+this.churn_nonpayment;
  const cohort:Record<string,number>={};for(let w=1;w<=10;w++)cohort[`W${w}`]=0;
  for(const w of this.completed_weeks)if(w>=1&&w<=10)cohort[`W${w}`]=(cohort[`W${w}`]??0)+1;
  return{active:this.#active(d),renewals:this.renewals,reactivations:this.reactivations,
   churn_voluntary:this.churn_voluntary,churn_nonpayment:this.churn_nonpayment,
   retention_bps:decided===0?null:Math.floor(this.renewals*10000/decided),
   cohort_W1_W10:cohort,received_cents:this.received_cents,refunds_cents:this.refunds_cents}}
}
