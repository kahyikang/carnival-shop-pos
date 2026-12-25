import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createLocalDatabase,callLocalRpc} from '../../scripts/local-database.mjs';

test('the shared Gacha configuration validates Admin changes and consumes quotas once', {timeout:60000},async t=>{
  const db=await createLocalDatabase({seed:true,gachaCheckoutCounts:false});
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

  const capped={...draft,p_id:crypto.randomUUID(),p_version:pool.version,
    p_items:[{product_id:badge.product_id,remaining:3,daily_limit:1}]};
  await assert.rejects(db.rpc('pos_admin_save_gacha_pool',{...capped,
    p_items:[{...capped.p_items[0],daily_limit:0}]}),/Daily limits must be whole numbers/);
  const cappedSave=await db.rpc('pos_admin_save_gacha_pool',capped);
  // A 020 client omits the field when saving. The existing cap still applies.
  await db.rpc('pos_admin_save_gacha_pool',{...draft,p_id:crypto.randomUUID(),p_version:cappedSave.version,
    p_items:[{product_id:badge.product_id,remaining:3}]});
  let dayPool=await db.rpc('pos_gacha_pool',auth);
  assert.equal(dayPool.play_odds.badge,undefined);
  assert.deepEqual(dayPool.items,[]);
  const drawAttempts=()=>Promise.all([
    callLocalRpc(cashier,'pos_gacha_draw',{...auth,p_id:crypto.randomUUID()}),
    callLocalRpc(other,'pos_gacha_draw',{...otherAuth,p_id:crypto.randomUUID()})
  ]);
  assert.deepEqual((await drawAttempts()).map(draw=>draw.status),['unavailable','unavailable']);
  await db.owner.query("update pos_private.gacha_draws set drawn_at=clock_timestamp()-interval '1 day' where id=$1",[winner.id]);
  const reopened=await drawAttempts();
  assert.deepEqual(reopened.map(draw=>draw.status).sort(),['awarded','unavailable']);
  const reopenedWinner=reopened.find(draw=>draw.status==='awarded');
  assert.deepEqual(await db.rpc('pos_gacha_draw',{...auth,p_id:reopenedWinner.id}),reopenedWinner);
  const adminPool=await db.rpc('pos_admin_gacha_pool',admin);
  const currentBadge=adminPool.items.find(item=>item.product_id===badge.product_id);
  assert.deepEqual([currentBadge.remaining,currentBadge.daily_limit,currentBadge.awarded_today],[2,1,1]);

  await db.owner.query("update pos_private.gacha_draws set drawn_at='2030-12-23 15:59:59+00' where id=$1",[reopenedWinner.id]);
  const snapshotAt=async time=>(await db.owner.query('select pos_private.gacha_snapshot(false,$1) as pool',[time])).rows[0].pool;
  assert.deepEqual((await snapshotAt('2030-12-23 15:59:59.999+00')).items,[]);
  assert.equal((await snapshotAt('2030-12-23 16:00:00+00')).items[0].available,1);
  assert.equal((await snapshotAt('2030-12-23 16:00:00+00')).items[0].remaining,2);

  const scarf=adminPool.items.find(item=>item.code==='DEMO-S01');
  await db.owner.query('update pos_private.gacha_draws set drawn_at=clock_timestamp() where id=$1',[reopenedWinner.id]);
  await db.rpc('pos_admin_save_gacha_pool',{...capped,p_id:crypto.randomUUID(),p_version:adminPool.version,
    p_odds:{...p_odds,badge:9999,scarf:1},p_items:[{...capped.p_items[0],remaining:2},{product_id:scarf.product_id,remaining:2}]});
  dayPool=await db.rpc('pos_gacha_pool',auth);
  assert.equal(dayPool.play_odds.badge,undefined);
  assert.equal(dayPool.play_odds.scarf,1);
  assert.equal((await db.rpc('pos_gacha_draw',{...auth,p_id:crypto.randomUUID()})).award.code,scarf.code);

  const migration=await readFile(new URL('../../db/migrations/022_gacha_checkout_counts.sql',import.meta.url),'utf8');
  await db.owner.query(migration);
  await db.owner.query(migration);
  const beforePreview=await db.rpc('pos_admin_gacha_pool',admin);
  assert.equal(beforePreview.checkout_counts,true);
  assert.equal(beforePreview.items.find(item=>item.code===badge.code).awarded_today,0);
  assert.deepEqual((await drawAttempts()).map(draw=>draw.status),['awarded','awarded']);
  assert.deepEqual(await db.rpc('pos_admin_gacha_pool',admin),beforePreview);

  const makeSale=authentication=>({...authentication,p_id:crypto.randomUUID(),p_day:1,
    p_cashier:'Fictional Gacha cashier',p_payment:'Cash',p_promotion:'gacha',
    p_items:[{code:badge.code,qty:1,product_id:badge.product_id}],p_expected_total:500});
  const saleRequests=[makeSale(auth),makeSale(otherAuth)];
  const checkouts=await Promise.allSettled([
    callLocalRpc(cashier,'pos_checkout',saleRequests[0]),callLocalRpc(other,'pos_checkout',saleRequests[1])
  ]);
  const winnerIndex=checkouts.findIndex(result=>result.status==='fulfilled');
  assert.notEqual(winnerIndex,-1);
  assert.match(checkouts[1-winnerIndex].reason.message,/Gacha daily limit reached/);
  const winningSale=checkouts[winnerIndex].value;
  const cashierConnection=winnerIndex===0?cashier:other;
  assert.deepEqual(await callLocalRpc(cashierConnection,'pos_checkout',saleRequests[winnerIndex]),winningSale);
  const afterCheckout=await db.rpc('pos_admin_gacha_pool',admin);
  const checkedOut=afterCheckout.items.find(item=>item.code===badge.code);
  assert.deepEqual([checkedOut.awarded_today,checkedOut.remaining,checkedOut.stock],[1,1,badge.stock-1]);
  assert.equal(afterCheckout.play_odds.badge,undefined);
  await db.owner.query("update pos_private.sales set created_at='2030-12-23 15:59:59+00' where id=$1",[winningSale.id]);
  assert.equal((await snapshotAt('2030-12-23 15:59:59.999+00')).play_odds.badge,undefined);
  assert.equal((await snapshotAt('2030-12-23 16:00:00+00')).play_odds.badge,9999);
  await db.owner.query('update pos_private.sales set created_at=clock_timestamp() where id=$1',[winningSale.id]);
  await db.rpc('pos_cancel',{...auth,p_admin:db.credentials.adminPin,p_id:winningSale.id,p_reason:'Fictional cancellation'});
  const cancelled=await db.rpc('pos_admin_gacha_pool',admin);
  assert.equal(cancelled.items.find(item=>item.code===badge.code).awarded_today,0);

  await db.owner.query(await readFile(new URL('../../db/migrations/023_gacha_ten_roll_rounds.sql',import.meta.url),'utf8'));
  const round=()=>({...auth,p_id:crypto.randomUUID()});
  assert.equal((await db.rpc('pos_gacha_draw_round',round())).status,'unavailable');
  await db.rpc('pos_admin_save_gacha_pool',{...capped,p_id:crypto.randomUUID(),p_version:cancelled.version,
    p_odds:{...p_odds,badge:9999,scarf:1},
    p_items:[{product_id:badge.product_id,remaining:3,daily_limit:1},{product_id:scarf.product_id,remaining:9}]});
  const configured=await db.rpc('pos_admin_gacha_pool',admin);
  assert.equal((await db.rpc('pos_gacha_pool',auth)).ten_roll_rounds,true);
  const pendingRound=round();
  const result=await db.rpc('pos_gacha_draw_round',pendingRound);
  assert.equal(result.status,'awarded');
  assert.deepEqual(result.awards.map(item=>item.code).sort(),[badge.code,...Array(9).fill(scarf.code)].sort());
  assert.deepEqual(await db.rpc('pos_gacha_draw_round',pendingRound),result);
  assert.deepEqual(await db.rpc('pos_admin_gacha_pool',admin),configured);
  const roundSale={...makeSale(auth),p_expected_total:5000,
    p_items:[{code:badge.code,qty:1,product_id:badge.product_id},{code:scarf.code,qty:9,product_id:scarf.product_id}]};
  assert.equal((await db.rpc('pos_checkout',roundSale)).total_cents,5000);
  assert.equal((await db.rpc('pos_gacha_draw_round',round())).status,'unavailable');
});
