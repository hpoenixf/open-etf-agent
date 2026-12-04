import test from 'node:test';import assert from 'node:assert/strict';
import {identifyOffexchangeFund,compareOffexchangeFunds,normalizeFundCatalog} from '../src/offexchange-fund-dd.mjs';
const terms=(fees,hasPurchase=true)=>({managementBps:50,custodyBps:10,benchmark:'CSI300',currency:'CNY',dividendPolicy:'reinvest',purchase:hasPurchase?{open:true,minimumCny:100,maximumCny:null}:null,
 purchaseFeeTiers:[{min:0,max:null,channel:'all',bps:fees.buy}],redemptionFeeTiers:[{min:0,max:null,channel:'all',bps:fees.sell}]});
const rev=(start,termsValue,end=null)=>({effectiveFrom:start,effectiveTo:end,source:{ref:'https://public.example.invalid/fund-fees',publishedOn:start,sha256:'a'.repeat(64),locator:'fee table #2'},terms:termsValue});
const cls=(shareClassId,code,revisions)=>({fundId:'fund-one',shareClassId,code,name:'Synthetic CSI 300',managerId:'manager-a',revisions});
const catalog={schemaVersion:'offexchange-fund-dd@1',classes:[cls('A','000001',[
 rev('2025-01-01',terms({buy:150,sell:50}),'2026-01-01'),rev('2026-01-01',terms({buy:100,sell:20}))]),
 cls('C','000002',[rev('2025-01-01',terms({buy:0,sell:80}))])]};
const scenario=(asOf='2026-12-04')=>({left:{code:'000001'},right:{code:'000002'},asOf,amountCny:10000,holdingDays:30});
test('same fund A and C share classes never borrow fee schedule',()=>{
 const r=compareOffexchangeFunds(catalog,scenario());assert.equal(r.status,'comparable');assert.equal(r.left.terms.subscriptionBps,100);
 assert.equal(r.right.terms.subscriptionBps,0);assert.equal(r.left.identity.shareClassId,'A');assert.equal(r.right.identity.shareClassId,'C');
});
test('fee revisions are selected strictly by effective date and can be recomputed',()=>{
 const before=compareOffexchangeFunds(catalog,scenario('2025-12-31')),after=compareOffexchangeFunds(catalog,scenario('2026-01-01'));
 assert.equal(before.left.terms.subscriptionBps,150);assert.equal(after.left.terms.subscriptionBps,100);assert.ok(after.left.estimated.totalCny<before.left.estimated.totalCny);
});
test('ambiguous same-name and undisclosed purchase restrictions never give ranking',()=>{
 const ambiguous={...catalog,classes:[...catalog.classes,{...catalog.classes[1],fundId:'fund-other',shareClassId:'X',code:'999999'}]};
 assert.equal(identifyOffexchangeFund(ambiguous,{name:'Synthetic CSI 300'}).status,'ambiguous');
 assert.equal(compareOffexchangeFunds(ambiguous,{...scenario(),left:{name:'Synthetic CSI 300'}}).ranking,null);
 const missing={...catalog,classes:[catalog.classes[0],cls('C','000002',[rev('2025-01-01',terms({buy:0,sell:80},false))])]};
 const r=compareOffexchangeFunds(missing,scenario());assert.equal(r.status,'indeterminate');assert.equal(r.ranking,null);
 assert.throws(()=>normalizeFundCatalog({...catalog,classes:[...catalog.classes,catalog.classes[0]]}),{code:'FUND_DD_CLASS_DUPLICATE'});
});

test('does not backfill a newly published fee disclosure into an earlier as-of comparison',()=>{
 const later=structuredClone(catalog);later.classes[0].revisions[1].source.publishedOn='2026-02-01';
 const before=compareOffexchangeFunds(later,scenario('2026-01-10'));
 assert.equal(before.ranking,null);assert.equal(before.left.reason,'disclosure-not-yet-public');
 assert.equal(compareOffexchangeFunds(later,scenario('2026-02-01')).status,'comparable');
});
