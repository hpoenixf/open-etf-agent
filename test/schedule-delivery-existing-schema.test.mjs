import test from 'node:test';
import assert from 'node:assert/strict';
import {createDeliveryStore} from '../src/schedule-delivery/postgres.mjs';

function fixture() {
  const sql=[];
  return {sql,pool:{async connect(){return {async query(q,args){sql.push([q,args]);return {rows:[]};},release(){}};}}};
}
test('existing schema migration never creates a namespace and only touches prefixed tables',async()=>{
  const {pool,sql}=fixture();
  const prefix='sd_0123456789abcdef12345678_';
  const config={pool,namespace:'etf_schedule',existingSchemaTablePrefix:prefix};
  const store=createDeliveryStore(config);
  await store.initialize(); await store.list('test-project');
  assert.ok(!sql.some(([statement])=>statement.includes('CREATE SCHEMA')));
  const all=sql.map(([q])=>q).join('\n');
  for(const table of ['schema_version','tasks','revisions','actions','occurrences','deliveries','events','audit']){
    assert.ok(all.includes('"etf_schedule"."'+prefix+table+'"'));
    assert.ok(!all.includes('"etf_schedule"."'+table+'"'));
  }
  const legacy=fixture();
  await createDeliveryStore({pool:legacy.pool}).initialize();
  assert.ok(legacy.sql.some(([q])=>q==='CREATE SCHEMA IF NOT EXISTS "schedule_delivery"'));
  assert.match(legacy.sql.map(([q])=>q).join('\n'),/"schedule_delivery"\."tasks"/);
  assert.throws(()=>createDeliveryStore({...config,existingSchemaTablePrefix:'malformed'}),/DATABASE_CONFIG/);
});
