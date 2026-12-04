export const FUND_DD_VERSION='offexchange-fund-dd@1';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(x);
const label=x=>typeof x==='string'&&x.trim()!==''&&x.length<=300;
const date=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\d$/.test(x)&&new Date(x).toISOString().slice(0,10)===x;
const bps=x=>Number.isSafeInteger(x)&&x>=0&&x<=10000;
const finite=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;

function tiers(input,type){
 if(!Array.isArray(input)||!input.length||input.length>32)fail('FUND_DD_TIER_REQUIRED');
 const out=input.map(t=>{
  if(!obj(t)||!finite(t.min)||t.max!==null&&!finite(t.max)||t.max!==null&&t.max<=t.min||!bps(t.bps)||
    !['all','direct','bank','broker'].includes(t.channel??'all'))fail('FUND_DD_TIER_INVALID');
  return {min:t.min,max:t.max,channel:t.channel??'all',bps:t.bps};
 });
 for(const channel of ['all','direct','bank','broker']){
  const rows=out.filter(t=>t.channel===channel).sort((a,b)=>a.min-b.min);
  for(let i=1;i<rows.length;i++)if(rows[i-1].max===null||rows[i].min<rows[i-1].max)fail('FUND_DD_TIER_OVERLAP');
 }
 if(type==='days'&&out.some(t=>!Number.isInteger(t.min)||t.max!==null&&!Number.isInteger(t.max)))fail('FUND_DD_DAY_TIER');
 return out;
}
function revision(x){
 if(!obj(x)||!date(x.effectiveFrom)||x.effectiveTo!==null&&x.effectiveTo!==undefined&&!date(x.effectiveTo)||
   x.effectiveTo&&x.effectiveFrom>=x.effectiveTo||!obj(x.source)||!label(x.source.ref)||!date(x.source.publishedOn)||
   !/^[a-f0-9]{64}$/.test(x.source.sha256)||!label(x.source.locator)||
   !obj(x.terms)||!bps(x.terms.managementBps)||!bps(x.terms.custodyBps)||!label(x.terms.benchmark)||
   !/^[A-Z]{3}$/.test(x.terms.currency)||!['cash','reinvest','optional'].includes(x.terms.dividendPolicy))fail('FUND_DD_REVISION_INVALID');
 const c=x.terms.purchase;
 if(c!==null&&(!obj(c)||typeof c.open!=='boolean'||!finite(c.minimumCny)||c.maximumCny!==null&&!finite(c.maximumCny)||c.maximumCny!==null&&c.maximumCny<c.minimumCny))fail('FUND_DD_RESTRICTION_INVALID');
 return {effectiveFrom:x.effectiveFrom,effectiveTo:x.effectiveTo??null,source:{...x.source},terms:{managementBps:x.terms.managementBps,custodyBps:x.terms.custodyBps,benchmark:x.terms.benchmark,currency:x.terms.currency,
  dividendPolicy:x.terms.dividendPolicy,purchase:c?{...c}:null,
  purchaseFeeTiers:x.terms.purchaseFeeTiers?tiers(x.terms.purchaseFeeTiers,'amount'):null,
  redemptionFeeTiers:x.terms.redemptionFeeTiers?tiers(x.terms.redemptionFeeTiers,'days'):null}};
}
export function normalizeFundCatalog(input){
 if(!obj(input)||input.schemaVersion!==FUND_DD_VERSION||!Array.isArray(input.classes)||!input.classes.length||input.classes.length>1000)fail('FUND_DD_CATALOG_INVALID');
 const classes=[],unique=new Set();
 for(const x of input.classes){
  if(!obj(x)||!id(x.fundId)||!id(x.shareClassId)||!id(x.code)||!label(x.name)||!id(x.managerId)||
    !Array.isArray(x.revisions)||!x.revisions.length||x.revisions.length>100)fail('FUND_DD_CLASS_INVALID');
  const key=x.fundId+'::'+x.shareClassId;if(unique.has(key))fail('FUND_DD_CLASS_DUPLICATE');unique.add(key);
  const revisions=x.revisions.map(revision).sort((a,b)=>a.effectiveFrom.localeCompare(b.effectiveFrom));
  for(let i=1;i<revisions.length;i++)if(revisions[i-1].effectiveTo===null||revisions[i].effectiveFrom<revisions[i-1].effectiveTo)fail('FUND_DD_REVISION_OVERLAP');
  classes.push({fundId:x.fundId,shareClassId:x.shareClassId,code:x.code,name:x.name,managerId:x.managerId,revisions});
 }
 return {schemaVersion:FUND_DD_VERSION,classes};
}
export function identifyOffexchangeFund(raw,{code,name,fundId,shareClassId}={}){
 const catalog=normalizeFundCatalog(raw);
 if(![code,name,fundId,shareClassId].some(Boolean))fail('FUND_DD_QUERY_REQUIRED');
 const matches=catalog.classes.filter(x=>(!code||x.code===code)&&(!name||x.name===name)&&(!fundId||x.fundId===fundId)&&(!shareClassId||x.shareClassId===shareClassId));
 return {status:matches.length===1?'identified':matches.length?'ambiguous':'not-found',matches:matches.map(({fundId,shareClassId,code,name,managerId})=>({fundId,shareClassId,code,name,managerId}))};
}
function activeRevision(c,day){return c.revisions.find(x=>x.effectiveFrom<=day&&(x.effectiveTo===null||day<x.effectiveTo));}
function pickTier(rows,value,channel){
 if(!rows)return null;
 const eligible=rows.filter(t=>t.min<=value&&(t.max===null||value<t.max)&&(t.channel===channel||t.channel==='all'));
 const specific=eligible.filter(t=>t.channel===channel);
 const matching=specific.length?specific:eligible.filter(t=>t.channel==='all');
 return matching.length===1?matching[0]:null;
}
function estimatedCost(c,asOf,amountCny,holdingDays,channel){
 const r=activeRevision(c,asOf);if(!r)return {status:'missing',reason:'no-effective-disclosure',identity:{fundId:c.fundId,shareClassId:c.shareClassId}};
 // Historical as-of comparisons may not consult a disclosure not yet published.
 if(r.source.publishedOn>asOf)return {status:'missing',reason:'disclosure-not-yet-public',identity:{fundId:c.fundId,shareClassId:c.shareClassId}};
 const t=r.terms,p=t.purchase;
 if(!p)return {status:'missing',reason:'purchase-constraints-undisclosed',identity:{fundId:c.fundId,shareClassId:c.shareClassId}};
 if(!p.open||amountCny<p.minimumCny||p.maximumCny!==null&&amountCny>p.maximumCny)return {status:'restricted',reason:'purchase-unavailable',identity:{fundId:c.fundId,shareClassId:c.shareClassId}};
 if(t.currency!=='CNY')return {status:'incomparable',reason:'currency-conversion-not-supported',identity:{fundId:c.fundId,shareClassId:c.shareClassId}};
 const buy=pickTier(t.purchaseFeeTiers,amountCny,channel),redeem=pickTier(t.redemptionFeeTiers,holdingDays,channel);
 if(!buy||!redeem)return {status:'missing',reason:'required-fee-tier-not-disclosed',identity:{fundId:c.fundId,shareClassId:c.shareClassId}};
 // Illustrative zero-return, gross-inclusive subscription fee; no NAV prediction.
 const subscription=amountCny*buy.bps/(10000+buy.bps),net=amountCny-subscription;
 const redemption=net*redeem.bps/10000,annual=net*(t.managementBps+t.custodyBps)/10000*(holdingDays/365);
 return {status:'ok',identity:{fundId:c.fundId,shareClassId:c.shareClassId,code:c.code,name:c.name},asOf,source:r.source,
  terms:{benchmark:t.benchmark,currency:t.currency,dividendPolicy:t.dividendPolicy,managementBps:t.managementBps,custodyBps:t.custodyBps,
   subscriptionBps:buy.bps,redemptionBps:redeem.bps,purchase:p},
  estimated:{subscriptionCny:subscription,redemptionCny:redemption,ongoingCny:annual,totalCny:subscription+redemption+annual},
  caveat:'Illustration assumes zero market return, unchanged disclosed rules, 365-day annual accrual, no conversion, taxes or trading execution.'};
}
export function compareOffexchangeFunds(raw,{left,right,asOf,amountCny,holdingDays,channel='all'}={}){
 const catalog=normalizeFundCatalog(raw);
 if(!date(asOf)||!Number.isSafeInteger(holdingDays)||holdingDays<0||holdingDays>36500||!finite(amountCny)||amountCny<=0||!['all','direct','bank','broker'].includes(channel)||!obj(left)||!obj(right))fail('FUND_DD_SCENARIO_INVALID');
 const idOf=selector=>identifyOffexchangeFund(catalog,selector);
 const a=idOf(left),b=idOf(right);
 if(a.status!=='identified'||b.status!=='identified')return {status:'indeterminate',reason:'ambiguous-or-missing-fund-identity',left:a,right:b,ranking:null};
 const find=x=>catalog.classes.find(c=>c.fundId===x.fundId&&c.shareClassId===x.shareClassId);
 const l=estimatedCost(find(a.matches[0]),asOf,amountCny,holdingDays,channel),r=estimatedCost(find(b.matches[0]),asOf,amountCny,holdingDays,channel);
 if(l.status!=='ok'||r.status!=='ok')return {status:'indeterminate',reason:'missing-fees-or-purchase-constraints',left:l,right:r,ranking:null};
 if(l.terms.benchmark!==r.terms.benchmark||l.terms.currency!==r.terms.currency)return {status:'not-equivalent',reason:'different-benchmark-or-currency',left:l,right:r,ranking:null};
 return {status:'comparable',asOf,amountCny,holdingDays,channel,left:l,right:r,
  ranking:l.estimated.totalCny===r.estimated.totalCny?'tie':l.estimated.totalCny<r.estimated.totalCny?'left':'right',
  deltaCny:l.estimated.totalCny-r.estimated.totalCny,
  caveat:'Cost-only hypothetical comparison, not a return forecast or a recommendation to trade.'};
}
