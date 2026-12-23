// Sponsor invoice/receipt (BIZ nordicnode0010@gmail.com). Selective TS
// port of exact paste busker_sponsor_invoice_20261223_v1.py (12,571 B,
// sha256 5d54dab9…) + tests (7,493 B, d768fbc5…, 22 OK). Inert, not
// wired: flat only, max1 overlapping term, prepay is liability earned
// per delivered day, pool only earned after 20% reserve, refunds from
// unearned only, chargeback floors 0, never debt/outreach/spend.
const ID=/^[a-z0-9][a-z0-9-]{2,63}$/;
export class InvoiceError extends Error {}
const cents=(n:string,v:number,z=false)=>{if(!Number.isInteger(v)||v<0||(v===0&&!z))throw new InvoiceError(`${n} integer cents`);return v};
const day=(n:string,v:number)=>{if(!Number.isInteger(v)||v<0)throw new InvoiceError(`${n} day`);return v};
export type InvoiceStatus="draft"|"issued"|"overdue"|"paid"|"amortising"|"earned"|"void"|"refunded"|"charged_back";
const TRANS:Record<InvoiceStatus,InvoiceStatus[]>={draft:["issued","void"],issued:["overdue","paid","void"],overdue:["paid","void"],paid:["amortising","earned","refunded","charged_back"],amortising:["earned","refunded","charged_back"],earned:["refunded","charged_back"],void:[],refunded:[],charged_back:[]};
const PAID:InvoiceStatus[]=["paid","amortising","earned"];
export interface Receipt{receipt_id:string;invoice_id:string;amount_cents:number;paid_day:number;pricing_model:"flat"}
export class SponsorInvoice{
 status:InvoiceStatus="draft"; issued_day:number|null=null; due_day:number|null=null;
 paid_day:number|null=null; refunded_cents=0; charged_back_cents=0; cancelled_day:number|null=null;
 #frozen:number|null=null; #missed=new Set<number>(); #receipt:Receipt|null=null;
 invoice_id:string;sponsor_ref:string;amount_cents:number;term_start_day:number;
 term_days:number;pricing_model:string;currency:string;clawback_hold_days:number|null;
 constructor(invoice_id:string,sponsor_ref:string,amount_cents:number,
  term_start_day:number,term_days=7,pricing_model="flat",
  currency="USD",clawback_hold_days:number|null=null){
  this.invoice_id=invoice_id;this.sponsor_ref=sponsor_ref;this.amount_cents=amount_cents;
  this.term_start_day=term_start_day;this.term_days=term_days;this.pricing_model=pricing_model;
  this.currency=currency;this.clawback_hold_days=clawback_hold_days;
  if(!ID.test(invoice_id)||!ID.test(sponsor_ref))throw new InvoiceError("opaque slug ids");
  cents("amount_cents",amount_cents);day("term_start_day",term_start_day);
  if(!Number.isInteger(term_days)||term_days<1||term_days>31)throw new InvoiceError("term_days 1..31");
  if(pricing_model!=="flat")throw new InvoiceError("flat only");
  if(currency!=="USD")throw new InvoiceError("USD only");
  if(clawback_hold_days!==null)day("clawback_hold_days",clawback_hold_days);}
 #go(s:InvoiceStatus){if(!TRANS[this.status].includes(s))throw new InvoiceError(`${this.status} -> ${s}`);this.status=s}
 get term_end_day(){return this.term_start_day+this.term_days+this.#missed.size}
 get net_received_cents(){return this.paid_day===null?0:this.amount_cents-this.refunded_cents-this.charged_back_cents}
 get debt_cents(){return 0}
 schedule(){const b=Math.floor(this.amount_cents/this.term_days),r=this.amount_cents%this.term_days;
  return Array.from({length:this.term_days},(_,i)=>b+(i<r?1:0))}
 delivered_days(d:number){day("day",d);const e=Math.min(Math.max(d-this.term_start_day,0),this.term_days+this.#missed.size);
  const missed=[...this.#missed].filter(x=>x>=this.term_start_day&&x<this.term_start_day+e).length;
  return Math.min(e-missed,this.term_days)}
 earned_cents(d:number){if(this.paid_day===null)return 0;if(this.#frozen!==null)return this.#frozen;
  return Math.min(this.schedule().slice(0,this.delivered_days(d)).reduce((a,b)=>a+b,0),Math.max(0,this.net_received_cents))}
 unearned_cents(d:number){return this.paid_day===null?0:Math.max(0,this.net_received_cents-this.earned_cents(d))}
 clawback_reserve_cents(d:number){if(this.paid_day===null||this.net_received_cents<=0)return 0;
  if(this.clawback_hold_days!==null&&d>=this.term_end_day+this.clawback_hold_days&&this.status!=="charged_back")return 0;
  return Math.ceil(this.net_received_cents*20/100)}
 spendable_cents(d:number){if(!PAID.includes(this.status)&&this.#frozen===null)return 0;
  return Math.max(0,this.earned_cents(d)-this.clawback_reserve_cents(d))}
 issue(d:number,due:number){day("day",d);day("due_day",due);if(due<d)throw new InvoiceError("due before issue");
  this.#go("issued");this.issued_day=d;this.due_day=due;return this}
 refresh(d:number){day("day",d);
  if(this.status==="issued"&&this.due_day!==null&&d>this.due_day)this.#go("overdue");
  else if(this.status==="paid"||this.status==="amortising"){
   if(this.delivered_days(d)>=this.term_days)this.#go("earned");
   else if(d>=this.term_start_day&&this.status==="paid")this.#go("amortising");}
  return this.status}
 pay(d:number,amt:number){day("day",d);cents("amount_cents",amt);
  if(amt!==this.amount_cents)throw new InvoiceError("flat total only");
  this.#go("paid");this.paid_day=d;this.refresh(d);return this.issue_receipt()}
 issue_receipt():Receipt{if(this.paid_day===null)throw new InvoiceError("no receipt before payment");
  this.#receipt??={receipt_id:`rcpt-${this.invoice_id}`,invoice_id:this.invoice_id,
   amount_cents:this.amount_cents,paid_day:this.paid_day,pricing_model:"flat"};return this.#receipt}
 void(){this.#go("void");return this}
 record_non_delivery(d:number){day("day",d);if(!PAID.includes(this.status))throw new InvoiceError("paid only");
  if(d<this.term_start_day||d>=this.term_end_day)throw new InvoiceError("outside term");
  if(this.#missed.has(d))throw new InvoiceError("duplicate");this.#missed.add(d);return this.term_end_day}
 refund_unearned(d:number,amt?:number){day("day",d);if(!PAID.includes(this.status))throw new InvoiceError("paid only");
  const un=this.unearned_cents(d),a=amt===undefined?un:cents("amount_cents",amt,true);
  if(a>un)throw new InvoiceError("exceeds unearned");
  if(a===un){this.#frozen=this.earned_cents(d);this.cancelled_day=d;this.refunded_cents+=a;this.#go("refunded")}
  else this.refunded_cents+=a;return a}
 chargeback(d:number,amt:number){day("day",d);cents("amount_cents",amt);
  if(this.paid_day===null||this.status==="void"||this.status==="charged_back")throw new InvoiceError("paid only");
  if(amt>this.net_received_cents)throw new InvoiceError("exceeds net received");
  this.#frozen=Math.min(this.earned_cents(d),this.net_received_cents-amt);
  this.charged_back_cents+=amt;
  if(this.net_received_cents===0&&PAID.includes(this.status))this.#go("charged_back");return amt}
}
export class InvoiceBook{
 invoices=new Map<string,SponsorInvoice>(); pool_spent_cents=0;
 add(inv:SponsorInvoice){if(this.invoices.has(inv.invoice_id))throw new InvoiceError("duplicate");
  for(const o of this.invoices.values()){if(["void","refunded","charged_back"].includes(o.status))continue;
   if(inv.term_start_day<o.term_end_day&&o.term_start_day<inv.term_end_day)throw new InvoiceError("max 1 overlapping")}
  this.invoices.set(inv.invoice_id,inv);return inv}
 spendable_cents(d:number){return Math.max(0,[...this.invoices.values()].reduce((a,i)=>a+i.spendable_cents(d),0)-this.pool_spent_cents)}
 spend_pool(d:number,amt:number){cents("amount_cents",amt);
  if(amt>this.spendable_cents(d))throw new InvoiceError("pool exceeds earned after reserve; fall back BYOK/$0/house");
  this.pool_spent_cents+=amt;return this.spendable_cents(d)}
}
