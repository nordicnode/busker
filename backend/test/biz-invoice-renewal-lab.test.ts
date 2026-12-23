// Core cases from peer suites: invoice22 renewal20 lab39.
import {test} from "node:test";import assert from "node:assert/strict";
import {SponsorInvoice,InvoiceBook,InvoiceError} from "../src/sponsor-invoice.ts";
import {RenewalBook} from "../src/sponsor-renewal.ts";
import {ConsentBook,ShareQueue,scrubText,scrubRecord,labPoolCents,aggregateReport,ConsentError} from "../src/lab-consent.ts";
const inv=()=>new SponsorInvoice("inv-001","sponsor-a",5000,10,7);
const paid=()=>{const i=inv();i.issue(0,5);i.pay(1,5000);return i};
test("invoice flat, transitions, receipt idempotent",()=>{
 assert.throws(()=>new SponsorInvoice("inv-001","sponsor-a",5000,10,7,"cpm"),InvoiceError);
 assert.throws(()=>new SponsorInvoice("inv-001","a@b.example",5000,10),InvoiceError);
 const i=inv();assert.equal(i.status,"draft");i.issue(0,5);assert.equal(i.refresh(6),"overdue");
 assert.equal(i.pay(6,5000).receipt_id,"rcpt-inv-001");assert.equal(i.refresh(10),"amortising");
 assert.equal(i.refresh(17),"earned");assert.equal(i.issue_receipt(),i.issue_receipt());
 assert.throws(()=>paid().pay(2,5000),InvoiceError)});
test("invoice amortise/reserve/spendable/refund/chargeback",()=>{
 assert.deepEqual(inv().schedule(),[715,715,714,714,714,714,714]);
 const i=paid();assert.equal(i.earned_cents(13),2144);assert.equal(i.spendable_cents(13),1144);
 assert.equal(i.spendable_cents(17),4000);assert.equal(i.spendable_cents(10000),4000);
 assert.equal(paid().refund_unearned(13),2856);
 const b=new InvoiceBook();b.add(paid());assert.throws(()=>b.spend_pool(13,1145),InvoiceError);
 assert.equal(b.spend_pool(13,1144),0);
 const c=paid();c.chargeback(18,5000);assert.equal(c.status,"charged_back");assert.equal(c.debt_cents,0)});
test("renewal exact/max1/early/late/cancel/aggregate",()=>{
 const b=new RenewalBook();assert.equal(b.start("slot-a",0,"pay-1",5000),true);
 assert.equal(b.start("slot-b",1,"pay-2",5000),false);
 assert.equal(b.renew("slot-a",5,"pay-2",5000),"renewed");assert.equal(b.terms.get("slot-a")!.end_day,14);
 const c=new RenewalBook();c.start("slot-a",0,"p1",5000);
 assert.deepEqual(c.cancel("slot-a",2,true,"refund"),{refund_cents:3570,rollforward_days:0});
 const d=new RenewalBook();d.start("slot-a",0,"p1",5000);d.renew("slot-a",7,"p2",5000);
 d.renew("slot-a",14,"p3",5000);d.expire(21);
 assert.equal(d.aggregate(21).retention_bps,6666);assert.equal(d.aggregate(21).received_cents,15000);
 assert.equal(new RenewalBook().aggregate(0).retention_bps,null)});
test("lab default off, labs only, revoke/kill/scrub/pool",()=>{
 const book=new ConsentBook();
 assert.deepEqual(book.can_share("repo-a","session_traces","lab",10),[false,"default_off_no_consent"]);
 book.grant("repo-a",["session_traces","outcomes"],10);
 assert.equal(book.can_share("repo-a","session_traces","sponsor",10)[0],false);
 assert.equal(book.can_share("repo-b","session_traces","lab",10)[0],false);
 assert.equal(book.can_share("repo-a","outcomes","lab",100)[0],false);
 const q=new ShareQueue(book);q.enqueue("repo-a","session_traces",{trace:"in /home/mikey/x"},20);
 book.revoke("repo-a",21);assert.deepEqual(q.drain(21),[[],1]);
 assert.equal(book.deletion_requests.length,1);
 const[clean]=scrubText("mail a@b.example key sk-abcdefgh1234 ip 192.168.1.20 API_TOKEN=xyz123");
 for(const leak of["a@b.example","sk-abcdefgh1234","192.168.1.20","xyz123"])assert.ok(!clean.includes(leak));
 assert.throws(()=>scrubRecord({api_key:"y"}),ConsentError);
 assert.equal(labPoolCents(0,0,0,100,500),0);assert.equal(labPoolCents(null,5000),0);
 assert.equal(labPoolCents(5000,0),4000);assert.equal(labPoolCents(100000,0,0,2,500),3000);
 assert.equal(aggregateReport(book,30).sponsors_receive_data,false)});
