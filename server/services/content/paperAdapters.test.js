import assert from 'node:assert/strict';
import test from 'node:test';
import {contentKey,parseContentKey,readingActions} from './contracts.js';
import {createOpenalexAdapter,mapOpenalex} from './openalex.js';
const observedAt='2026-11-01T09:00:00Z',now=()=>Date.parse(observedAt);
// Explicit synthetic protocol fixtures, never production catalog entries.
const work={id:'https://openalex.org/W12345',type:'review',title:'Synthetic OpenAlex fixture',language:'en',doi:'https://doi.org/10.5555/fixture',
  is_retracted:true,authorships:[{author:{display_name:'Fixture Author'}}],open_access:{is_oa:true},
  locations:[{landing_page_url:'https://doi.org/10.5555/fixture',is_oa:false,license:'publisher-only'},
    {landing_page_url:'https://repository.example/item/1',pdf_url:'https://repository.example/item/1.pdf',is_oa:true,license:null,version:'submittedVersion'}]};
const budget={rate_limit:{daily_budget_usd:1,daily_remaining_usd:.9,prepaid_balance_usd:0,prepaid_remaining_usd:0,endpoint_costs_usd:{search:.001}}};
const json=value=>new Response(JSON.stringify(value));

test('paper identities preserve source IDs and arXiv legacy/version identities',()=>{
  for(const [source,id] of [['doaj','a'.repeat(32)],['openalex','W12345'],['arxiv','2601.12345v2'],['arxiv','hep-th/9701001v1']]){
    assert.deepEqual(parseContentKey(contentKey(source,id)),{sourceId:source,recordId:id});
  }
  assert.notEqual(contentKey('arxiv','2601.12345v2'),contentKey('arxiv','2601.12345v3'));
  for(const key of ['fcd:v1:doaj:../escape','fcd:v1:openalex:W0','fcd:v1:arxiv:2601.12345v0'])assert.equal(parseContentKey(key),null);
});
test('OpenAlex needs individual OA locations, preserves unknown licence and excludes datasets',()=>{
  const item=mapOpenalex(work,observedAt);
  const actions=readingActions(item,{now:now()});assert.equal(actions.length,1);assert.match(actions[0].url,/repository.example/);
  assert.equal(item.locations[1].license,undefined);assert.deepEqual(item.flags,['source_reports_retracted']);
  assert.equal(item.locations[1].version,'submittedVersion');assert.equal(mapOpenalex({...work,type:'dataset'},observedAt),null);
  assert.equal(readingActions(mapOpenalex({...work,locations:[{landing_page_url:'https://repository.example/1'}]},observedAt),{now:now()}).length,0);
  assert.equal(readingActions(mapOpenalex({...work,open_access:{is_oa:false}},observedAt),{now:now()}).length,0);
});
test('OpenAlex verifies free allowance before search and never exposes its key in mapped metadata',async()=>{
  const urls=[];const adapter=createOpenalexAdapter({now,apiKey:'synthetic-secret',fetchImpl:async url=>{urls.push(new URL(url));
    return json(new URL(url).pathname==='/rate-limit'?budget:{results:[work],meta:{next_cursor:'next'}});}});
  const page=await adapter.search({query:'malaria',limit:1});assert.equal(urls[0].pathname,'/rate-limit');
  assert.equal(urls[1].searchParams.get('filter'),'is_oa:true');assert.equal(urls[1].searchParams.get('search'),'malaria');
  assert.equal(page.nextSourceCursor,'next');assert.equal(JSON.stringify(page).includes('synthetic-secret'),false);
});
test('changed prices, paid balance, exhausted free quota and invalid budget prevent OpenAlex dispatch',async()=>{
  for(const change of [{prepaid_balance_usd:1},{prepaid_remaining_usd:1},{daily_budget_usd:2},{daily_remaining_usd:0},{endpoint_costs_usd:{search:.002}}]){
    let calls=0;const adapter=createOpenalexAdapter({apiKey:'synthetic',fetchImpl:async()=>{calls++;return json({rate_limit:{...budget.rate_limit,...change}});}});
    await assert.rejects(adapter.search({query:'x',limit:1}),e=>['unavailable','quota_exhausted'].includes(e.sourceStatus));assert.equal(calls,1);
  }
});
test('adapters distinguish throttles and invalid/oversized responses from empty results',async()=>{
  for(const make of [createOpenalexAdapter]){
    const throttled=make({apiKey:'synthetic',fetchImpl:async()=>new Response('',{status:429,headers:{'retry-after':'23'}})});
    await assert.rejects(throttled.search({query:'x',limit:1}),e=>e.sourceStatus==='throttled'&&e.retryAfterSeconds===23);
    const oversized=make({apiKey:'synthetic',fetchImpl:async()=>new Response('{}',{headers:{'content-length':String(3*1024*1024)}})});
    await assert.rejects(oversized.search({query:'x',limit:1}),e=>e.sourceStatus==='unavailable');
    const invalid=make({apiKey:'synthetic',fetchImpl:async()=>new Response('invalid')});
    await assert.rejects(invalid.search({query:'x',limit:1}),e=>e.sourceStatus==='unavailable');
  }
});
