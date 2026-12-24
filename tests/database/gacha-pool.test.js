import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalDatabase,callLocalRpc} from '../../scripts/local-database.mjs';

test('the shared Gacha configuration validates Admin changes and consumes quotas once', {timeout:60000},async t=>{
  const db=await createLocalDatabase({seed:true});
  t.after(db.close);
  const cashier=await db.connect({anon:true}),other=await db.connect({anon:true});
  const shop=async client=>({p_token:(await callLocalRpc(client,'pos_login',{p_pin:db.credentials.shopPin})).token});
  const auth=await shop(cashier),otherAuth=await shop(other);
  const admin={...auth,p_admin_token:(await db.rpc('pos_admin_login',{...auth,p_admin:db.credentials.adminPin,p_label:'Fictional supervisor'})).token};
  const initial=await db.rpc('pos_admin_gacha_pool',admin);
  assert.equal(initial.odds,null);
  assert.ok(!initial.items.some(item=>item.code==='TEST-HELD'));
  const badge=initial.items.find(item=>item.code==='DEMO-B01');
  const p_odds={grand:0,set:0,scarf:0,badge:10000,tattoo:0,wristband:0,bag:0};
  const draft={...admin,p_id:crypto.randomUUID(),p_version:initial.version,p_odds,
    p_items:[{product_id:badge.product_id,remaining:1}],p_reason:'Fictional opening quota'};
  await assert.rejects(db.rpc('pos_admin_save_gacha_pool',{...draft,p_admin_token:''}),/Administrator access expired/);
  await assert.rejects(db.rpc('pos_admin_save_gacha_pool',{...draft,p_odds:{...p_odds,badge:9999}}),/total 100%/);
  await assert.rejects(db.rpc('pos_admin_save_gacha_pool',{...draft,p_items:[]}),/needs at least one item/);
  await assert.rejects(db.rpc('pos_admin_save_gacha_pool',{...draft,p_items:[{product_id:badge.product_id,remaining:badge.stock+1}]}),/current active/);
  const saved=await db.rpc('pos_admin_save_gacha_pool',draft);
  assert.deepEqual(await db.rpc('pos_admin_save_gacha_pool',draft),saved);
  await assert.rejects(db.rpc('pos_admin_save_gacha_pool',{...draft,p_id:crypto.randomUUID()}),/pool has changed/);
  const drawA={...auth,p_id:crypto.randomUUID()},drawB={...otherAuth,p_id:crypto.randomUUID()};
  const draws=await Promise.all([callLocalRpc(cashier,'pos_gacha_draw',drawA),callLocalRpc(other,'pos_gacha_draw',drawB)]);
  assert.deepEqual(draws.map(draw=>draw.status).sort(),['awarded','unavailable']);
  const winner=draws.find(draw=>draw.status==='awarded');
  assert.equal(winner.award.code,badge.code);
  assert.deepEqual(await callLocalRpc(other,'pos_gacha_draw',{...otherAuth,p_id:winner.id}),winner);
  const pool=await db.rpc('pos_gacha_pool',auth);
  assert.equal(pool.version,saved.version+1);
  assert.deepEqual(pool.items,[]);
  const product=(await db.rpc('pos_admin_products',admin)).products.find(item=>item.code===badge.code);
  assert.equal(product.stock,badge.stock);
  assert.equal(product.opening_stock,badge.stock);
  assert.deepEqual((await db.owner.query('select admin_label,reason from pos_private.gacha_pool_changes')).rows,
    [{admin_label:'Fictional supervisor',reason:'Fictional opening quota'}]);
});
