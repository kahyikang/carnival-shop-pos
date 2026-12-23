import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalDatabase,callLocalRpc} from '../../scripts/local-database.mjs';
import {promotionCases} from '../fixtures/promotion-cases.js';
import {readFile} from 'node:fs/promises';

test('Admin migration and server-validated merchandise operations', {timeout:60000},async t=>{
  const db=await createLocalDatabase({migrate:false});t.after(db.close);
  const {owner,credentials}=db;
  await owner.query("insert into pos_private.products(code,name,category,collection,opening_stock,stock,price_cents,cost_cents,pending) values('LEGACY','Original item','Badges','2026',10,10,600,null,false),('HELD','Pending item','Test','2026',3,3,null,null,true)");
  const cashier=await db.connect({anon:true});
  const shop=(await callLocalRpc(cashier,'pos_login',{p_pin:credentials.shopPin})).token;
  const request=(extra={})=>({p_token:shop,p_id:crypto.randomUUID(),p_day:1,p_cashier:'Fictional cashier',p_payment:'Cash',p_promotion:'none',p_items:[{code:'LEGACY',qty:1}],p_expected_total:600,...extra});
  const historic=request();await callLocalRpc(cashier,'pos_checkout',historic);
  const before=(await owner.query("select jsonb_build_object('products',(select jsonb_agg(to_jsonb(p) order by code) from pos_private.products p),'sales',(select jsonb_agg(to_jsonb(s)) from pos_private.sales s),'lines',(select jsonb_agg(to_jsonb(l)) from pos_private.sale_lines l),'movements',(select jsonb_agg(to_jsonb(m)) from pos_private.movements m),'settings',(select jsonb_agg(to_jsonb(s)) from pos_private.settings s),'sessions',(select jsonb_agg(to_jsonb(s)) from pos_private.sessions s)) as value")).rows[0].value;
  await db.applyMigration();await db.applyMigration();
  const authentication={p_token:shop};
  let token;
  const login=async(label='Fictional supervisor')=>{
    const result=await db.rpc('pos_admin_login',{...authentication,p_admin:credentials.adminPin,p_label:label});
    assert.ok(result.token);return result.token;
  };
  token=await login();
  const auth=()=>({...authentication,p_admin_token:token});
  const products=async()=> (await db.rpc('pos_admin_products',auth())).products;
  const row=async code=>(await products()).find(p=>p.code===code);
  const mutate=async(action,code,data={},extra={})=>{
    const current=action==='create'?null:await row(code);
    const result=await db.rpc('pos_admin_mutate',{...auth(),p_id:crypto.randomUUID(),p_action:action,p_code:code,p_expected_version:current?.version??null,p_data:data,p_reason:'Fictional local test',...extra});
    if(result.error)throw Error(result.error);
    return result;
  };

  await t.test('migration preserves existing inventory, sales, movements, credentials and cashier sessions',async()=>{
    const after=(await owner.query("select jsonb_build_object('products',(select jsonb_agg(to_jsonb(p)-'active'-'version'-'updated_at' order by code) from pos_private.products p),'sales',(select jsonb_agg(to_jsonb(s)) from pos_private.sales s),'lines',(select jsonb_agg(to_jsonb(l)) from pos_private.sale_lines l),'movements',(select jsonb_agg(to_jsonb(m)) from pos_private.movements m),'settings',(select jsonb_agg(to_jsonb(s)) from pos_private.settings s),'sessions',(select jsonb_agg(to_jsonb(s)) from pos_private.sessions s)) as value")).rows[0].value;
    assert.deepEqual(after,before);assert.equal((await row('LEGACY')).version,1);assert.equal((await row('HELD')).active,true);
    assert.equal((await callLocalRpc(cashier,'pos_checkout',historic)).id,historic.p_id);
  });
  await t.test('shop access alone and wrong or foreign admin access cannot mutate merchandise',async()=>{
    await assert.rejects(db.rpc('pos_admin_products',{p_token:shop,p_admin_token:''}),/Administrator access expired/);
    assert.ok((await db.rpc('pos_admin_login',{p_token:shop,p_admin:'fictional-wrong',p_label:''})).error);
    const otherShop=(await db.rpc('pos_login',{p_pin:credentials.shopPin})).token;
    await assert.rejects(db.rpc('pos_admin_products',{p_token:otherShop,p_admin_token:token}),/Administrator access expired/);
    const current=await row('LEGACY');
    await assert.rejects(db.rpc('pos_admin_mutate',{...auth(),p_admin_token:'',p_id:crypto.randomUUID(),p_action:'add_stock',p_code:'LEGACY',p_expected_version:current.version,p_data:{quantity:1},p_reason:'Unauthorized test'}),/Administrator access expired/);
    assert.equal((await row('LEGACY')).stock,current.stock);
    await assert.rejects(cashier.query('select * from pos_private.products'),/permission denied/);
    await assert.rejects(cashier.query("update pos_private.products set stock=0 where code='LEGACY'"),/permission denied/);
  });
  await t.test('create supports new category/year, nullable cost/price and unique immutable codes',async()=>{
    const created=await mutate('create','NEW',{name:'New fictional item',category:'New category',collection:'2027',stock:2});
    assert.equal(created.product.price_cents,null);assert.equal(created.product.cost_cents,null);
    assert.equal(created.product.pending,true);assert.equal(created.product.active,false);assert.equal(created.product.opening_stock,2);
    const listed=await db.rpc('pos_admin_products',auth());assert.ok(listed.categories.includes('New category'));assert.ok(listed.collections.includes('2027'));
    await assert.rejects(mutate('create','NEW',{name:'Duplicate',category:'Test',collection:'2027'}),/already exists/);
    await assert.rejects(mutate('create','new',{name:'Duplicate case',category:'Test',collection:'2027'}),/already exists/);
    await assert.rejects(mutate('edit','NEW',{code:'RENAMED'}),/Unexpected merchandise field/);
    await assert.rejects(mutate('edit','NEW',{opening_stock:99}),/Unexpected merchandise field/);
    await assert.rejects(owner.query("update pos_private.products set code='OTHER' where code='NEW'"),/immutable/);
    await assert.rejects(owner.query("update pos_private.products set opening_stock=99 where code='NEW'"),/immutable/);
  });
  await t.test('unpriced merchandise stays pending and becomes sellable only after explicit valid changes',async()=>{
    await assert.rejects(mutate('edit','NEW',{pending:false}),/Unpriced merchandise must remain pending/);
    await mutate('edit','NEW',{price_cents:600,cost_cents:null,pending:false,note:'Confirmed fictional data'});
    await mutate('set_active','NEW',{active:true});
    const result=await db.rpc('pos_checkout',request({p_items:[{code:'NEW',qty:1}]}));assert.equal(result.status,'completed');
    assert.equal((await row('NEW')).stock,1);assert.equal((await row('NEW')).opening_stock,2);
    await mutate('add_stock','HELD',{quantity:2});
    assert.equal((await row('HELD')).stock,5);assert.equal((await row('HELD')).price_cents,null);assert.equal((await row('HELD')).cost_cents,null);
    assert.equal((await row('HELD')).pending,true);assert.equal((await row('HELD')).opening_stock,3);
  });
  await t.test('Add Stock and Reduce Stock require positive units and a reason, and never change opening stock',async()=>{
    const opening=(await row('LEGACY')).opening_stock;
    for(const quantity of [0,-1,1.5,'2',null])await assert.rejects(mutate('add_stock','LEGACY',{quantity}),/Invalid stock quantity/);
    await assert.rejects(mutate('add_stock','LEGACY',{quantity:1},{p_reason:''}),/Invalid administrator request/);
    const added=await mutate('add_stock','LEGACY',{quantity:4});assert.equal(added.product.stock,13);
    const reduced=await mutate('reduce_stock','LEGACY',{quantity:2});assert.equal(reduced.product.stock,11);
    await assert.rejects(mutate('reduce_stock','LEGACY',{quantity:12}),/Insufficient stock/);
    assert.equal((await row('LEGACY')).opening_stock,opening);
  });
  await t.test('simultaneous duplicate adjustments and response recovery apply exactly once',async()=>{
    const current=await row('LEGACY'),id=crypto.randomUUID();
    const args={...auth(),p_id:id,p_action:'add_stock',p_code:'LEGACY',p_expected_version:current.version,p_data:{quantity:3},p_reason:'Fictional delivery'};
    const [a,b]=await Promise.all([db.rpc('pos_admin_mutate',args),db.rpc('pos_admin_mutate',args)]);assert.deepEqual(a,b);
    assert.equal((await row('LEGACY')).stock,current.stock+3);
    assert.deepEqual(await db.rpc('pos_admin_request',{...auth(),p_id:id}),a);
    assert.equal((await owner.query('select count(*)::int as n from pos_private.product_changes where request_id=$1',[id])).rows[0].n,1);
    await assert.rejects(db.rpc('pos_admin_mutate',{...args,p_data:{quantity:4}}),/already used/);
    assert.equal((await db.rpc('pos_admin_request',{...auth(),p_id:crypto.randomUUID()})).status,'unknown');
  });
  await t.test('concurrent administrators with different requests cannot overwrite a stale version',async()=>{
    const current=await row('LEGACY'),otherToken=await login('Other local counter');
    const args={...auth(),p_action:'add_stock',p_code:'LEGACY',p_expected_version:current.version,p_reason:'Concurrent local delivery'};
    const results=await Promise.all([db.rpc('pos_admin_mutate',{...args,p_id:crypto.randomUUID(),p_data:{quantity:1}}),
      db.rpc('pos_admin_mutate',{...args,p_admin_token:otherToken,p_id:crypto.randomUUID(),p_data:{quantity:2}})]);
    assert.equal(results.filter(r=>r.status==='applied').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
    const applied=results.find(r=>r.status==='applied');assert.equal((await row('LEGACY')).stock,applied.product.stock);
    assert.match(results.find(r=>r.status==='rejected').error,/Product changed/);
  });
  await t.test('terminal rejected requests can be reconciled and replayed without a later stock change',async()=>{
    const current=await row('NEW'),id=crypto.randomUUID();
    const args={...auth(),p_id:id,p_action:'reduce_stock',p_code:'NEW',p_expected_version:current.version,p_data:{quantity:current.stock+10},p_reason:'Rejected fictional reduction'};
    const rejected=await db.rpc('pos_admin_mutate',args);assert.equal(rejected.status,'rejected');
    assert.deepEqual(await db.rpc('pos_admin_request',{...auth(),p_id:id}),rejected);
    await mutate('add_stock','NEW',{quantity:20});
    const after=await row('NEW');assert.deepEqual(await db.rpc('pos_admin_mutate',args),rejected);
    assert.equal((await row('NEW')).stock,after.stock);
    assert.equal((await owner.query('select count(*)::int as n from pos_private.product_changes where request_id=$1',[id])).rows[0].n,0);
  });
  await t.test('cashier sales, cancellation and metadata edits invalidate stale administrator versions',async()=>{
    const current=await row('LEGACY');
    const sale=request();await callLocalRpc(cashier,'pos_checkout',sale);
    await assert.rejects(mutate('add_stock','LEGACY',{quantity:1},{p_expected_version:current.version}),/Product changed/);
    const afterSale=await row('LEGACY');
    await db.rpc('pos_cancel',{p_token:shop,p_admin:credentials.adminPin,p_id:sale.p_id,p_reason:'Fictional cancellation'});
    await assert.rejects(mutate('edit','LEGACY',{name:'Stale label'},{p_expected_version:afterSale.version}),/Product changed/);
    const first=await row('LEGACY');await mutate('edit','LEGACY',{name:'Current label'});
    await assert.rejects(mutate('edit','LEGACY',{name:'Stale overwrite'},{p_expected_version:first.version}),/Product changed/);
  });
  await t.test('deactivation blocks an older cashier session, preserves sale replay and allows restoration',async()=>{
    const sale=request();await callLocalRpc(cashier,'pos_checkout',sale);
    const before=await row('LEGACY');await mutate('set_active','LEGACY',{active:false});
    await assert.rejects(callLocalRpc(cashier,'pos_checkout',request()),/Unavailable stock/);
    assert.equal((await callLocalRpc(cashier,'pos_checkout',sale)).id,sale.p_id);
    await db.rpc('pos_cancel',{p_token:shop,p_admin:credentials.adminPin,p_id:sale.p_id,p_reason:'Fictional inactive refund'});
    assert.equal((await row('LEGACY')).stock,before.stock+1);assert.equal((await row('LEGACY')).active,false);
    await mutate('set_active','LEGACY',{active:true});
  });
  await t.test('deployed adjustment signature remains compatible, audited and safe to retry',async()=>{
    const current=await row('LEGACY');
    const args={p_token:shop,p_admin:credentials.adminPin,p_code:'LEGACY',p_stock:current.stock+2,p_price:current.price_cents,p_cost:current.cost_cents,p_pending:false,p_flash:null,p_buy5:false,p_reason:'Legacy fictional delivery',p_expected_stock:current.stock};
    assert.equal((await callLocalRpc(cashier,'pos_adjust',args)).ok,true);
    assert.equal((await callLocalRpc(cashier,'pos_adjust',args)).ok,true);
    assert.equal((await row('LEGACY')).stock,current.stock+2);
    const entries=(await db.rpc('pos_admin_history',{...auth(),p_code:'LEGACY',p_limit:100,p_offset:0})).entries;
    assert.equal(entries.filter(e=>e.reason==='Legacy fictional delivery').length,1);
    assert.ok(entries.some(e=>e.action==='sale'));assert.ok(entries.some(e=>e.action==='cancellation'));
  });
  await t.test('audit records before/after, quantity, reason, label and timestamp once',async()=>{
    const current=await row('NEW');await mutate('add_stock','NEW',{quantity:2},{p_reason:'History verification'});
    const history=await db.rpc('pos_admin_history',{...auth(),p_code:'NEW',p_limit:100,p_offset:0});
    const entry=history.entries.find(e=>e.reason==='History verification');
    assert.equal(entry.before_data.stock,current.stock);assert.equal(entry.after_data.stock,current.stock+2);
    assert.equal(entry.delta,2);assert.equal(entry.actor_label,'Fictional supervisor');assert.ok(Number.isFinite(Date.parse(entry.created_at)));
    assert.equal(history.entries.filter(e=>e.reason==='History verification').length,1);
  });
  await t.test('server enforces original promotion prices, known costs and category requirements',async()=>{
    await assert.rejects(mutate('edit','NEW',{flash_price_cents:500}),/Invalid stock, price, cost/);
    await assert.rejects(mutate('edit','NEW',{buy5_enabled:true}),/confirmed cost/);
    await mutate('edit','NEW',{cost_cents:400,flash_price_cents:500,buy5_enabled:true});
    await assert.rejects(mutate('edit','NEW',{flash_price_cents:450}),/approved plan/);
    await mutate('create','SCARF',{name:'Fictional scarf',category:'Scarves',collection:'2027',price_cents:2000,cost_cents:1200,pending:false,stock:2,active:true,flash_price_cents:1600});
    await assert.rejects(mutate('edit','SCARF',{category:'T-shirts'}),/approved plan/);
  });
  await t.test('all original checkout promotion cases produce the same results after migration',async()=>{
    for(const fixture of promotionCases){
      const items=[];
      for(const line of fixture.lines){
        if(line.flash_price_cents!=null&&(line.cost_cents==null||line.flash_price_cents<line.cost_cents||line.flash_price_cents>=line.price_cents))continue;
        const code='PARITY-'+crypto.randomUUID();
        await owner.query('insert into pos_private.products(code,name,category,collection,opening_stock,stock,price_cents,cost_cents,pending,flash_price_cents,buy5_enabled) values($1,$2,$3,$4,$5,$5,$6,$7,false,$8,$9)',[code,'Fictional promotion parity',line.category,'Local',line.qty+2,line.price_cents,line.cost_cents,line.flash_price_cents,line.buy5_enabled]);
        items.push({code,qty:line.qty});
      }
      if(items.length!==fixture.lines.length)continue;
      const subtotal=fixture.lines.reduce((sum,line)=>sum+line.price_cents*line.qty,0);
      const r=request({p_items:items,p_promotion:fixture.promotion,p_expected_total:subtotal-fixture.discount});
      if(fixture.discount===0&&!['none','gacha'].includes(fixture.promotion))await assert.rejects(db.rpc('pos_checkout',r),/Promotion not applicable/);
      else assert.equal((await db.rpc('pos_checkout',r)).total_cents,subtotal-fixture.discount,fixture.name);
    }
  });
  await t.test('verification queries execute read-only and audit/history pagination is consistent',async()=>{
    await owner.query(await readFile(new URL('../../db/migrations/001_admin_merchandise.preflight.sql',import.meta.url),'utf8'));
    const results=await owner.query(await readFile(new URL('../../db/migrations/001_admin_merchandise.verify.sql',import.meta.url),'utf8'));
    assert.equal(results.find(result=>result.rows[0]?.checkout_checks_active!==undefined).rows[0].checkout_checks_active,true);
    const first=await db.rpc('pos_admin_history',{...auth(),p_code:null,p_limit:1,p_offset:0});
    const next=await db.rpc('pos_admin_history',{...auth(),p_code:null,p_limit:1,p_offset:1});
    assert.equal(first.entries.length,1);assert.equal(next.entries.length,1);assert.equal(first.total,next.total);assert.notEqual(first.entries[0].id,next.entries[0].id);
  });
  await t.test('administrator inactivity, explicit lock and shop logout revoke access',async()=>{
    await owner.query("update pos_private.admin_sessions set expires_at=now()-interval '1 second'");
    await assert.rejects(db.rpc('pos_admin_products',auth()),/Administrator access expired/);
    token=await login();assert.ok((await db.rpc('pos_admin_keepalive',auth())).expires_at);
    await db.rpc('pos_admin_logout',auth());await assert.rejects(db.rpc('pos_admin_products',auth()),/Administrator access expired/);
    token=await login();await db.rpc('pos_logout',{p_token:shop});
    await assert.rejects(db.rpc('pos_admin_products',auth()),/Shop access expired/);
    assert.equal((await owner.query('select count(*)::int as n from pos_private.admin_sessions')).rows[0].n,0);
  });
  await t.test('recovery disables only new Admin access and keeps legacy cashier functions and all records',async()=>{
    const freshShop=(await db.rpc('pos_login',{p_pin:credentials.shopPin})).token;
    const freshAdmin=(await db.rpc('pos_admin_login',{p_token:freshShop,p_admin:credentials.adminPin,p_label:'Recovery test'})).token;
    const current=(await db.rpc('pos_admin_products',{p_token:freshShop,p_admin_token:freshAdmin})).products.find(p=>p.code==='LEGACY');
    await db.rpc('pos_admin_mutate',{p_token:freshShop,p_admin_token:freshAdmin,p_id:crypto.randomUUID(),p_action:'set_active',p_code:'LEGACY',p_expected_version:current.version,p_data:{active:false},p_reason:'Recovery guard test'});
    const before=(await owner.query('select (select count(*) from pos_private.sales) as sales,(select count(*) from pos_private.movements) as movements,(select count(*) from pos_private.product_changes) as audits')).rows[0];
    await owner.query(await readFile(new URL('../../db/migrations/001_admin_merchandise.recover.sql',import.meta.url),'utf8'));
    await assert.rejects(db.rpc('pos_admin_products',{p_token:freshShop,p_admin_token:freshAdmin}),/permission denied/);
    await assert.rejects(db.rpc('pos_checkout',request({p_token:freshShop})),/Unavailable stock/);
    assert.ok(Array.isArray(await db.rpc('pos_stock',{p_token:freshShop})));
    const after=(await owner.query('select (select count(*) from pos_private.sales) as sales,(select count(*) from pos_private.movements) as movements,(select count(*) from pos_private.product_changes) as audits')).rows[0];
    assert.deepEqual(after,before);
    await db.applyMigration();
    const restored=(await db.rpc('pos_admin_login',{p_token:freshShop,p_admin:credentials.adminPin,p_label:'Restored'})).token;
    assert.ok((await db.rpc('pos_admin_products',{p_token:freshShop,p_admin_token:restored})).products.length);
    assert.equal((await owner.query("select active from pos_private.products where code='LEGACY'")).rows[0].active,false);
  });

  await t.test('migration 004 preserves inactive-item protection and prior receipts on Admin checkout',async()=>{
    await owner.query(await readFile(new URL('../../db/migrations/004_combined_bundles.sql',import.meta.url),'utf8'));
    const freshShop=(await db.rpc('pos_login',{p_pin:credentials.shopPin})).token;
    assert.equal((await db.rpc('pos_checkout',{...historic,p_token:freshShop})).total_cents,600);
    await assert.rejects(db.rpc('pos_checkout',request({p_token:freshShop,p_promotion:'mix_scarf'})),/Unavailable stock/);
  });

  await t.test('configurable Flash Sale requires an admin and permits only the selected offer',async()=>{
    const migration=await readFile(new URL('../../db/migrations/007_configurable_flash_campaign.sql',import.meta.url),'utf8');
    await owner.query(migration);await owner.query(migration);
    const shopToken=(await db.rpc('pos_login',{p_pin:credentials.shopPin})).token;
    const adminToken=(await db.rpc('pos_admin_login',{p_token:shopToken,p_admin:credentials.adminPin,p_label:'Flash settings test'})).token;
    const session={p_token:shopToken,p_admin_token:adminToken};
    const initial=await db.rpc('pos_flash_campaign',{p_token:shopToken});
    const config={...session,p_mode:'buy5',p_buy:2,p_free:1,p_version:initial.version};
    await assert.rejects(db.rpc('pos_admin_flash_campaign',{...config,p_admin_token:'invalid'}),/Administrator access expired/);
    await assert.rejects(db.rpc('pos_admin_flash_campaign',{...config,p_free:0}),/Invalid Flash Sale settings/);
    const active=await db.rpc('pos_admin_flash_campaign',config);
    assert.equal(active.buy_quantity,2);
    assert.deepEqual(await db.rpc('pos_admin_flash_campaign',config),active);
    await assert.rejects(db.rpc('pos_admin_flash_campaign',{...config,p_mode:'flash'}),/settings changed/);
    await owner.query(`insert into pos_private.products(code,name,category,collection,opening_stock,stock,price_cents,cost_cents,buy5_enabled,flash_price_cents)
      values ('PROMO-TEST','Fictional badge','Badges','Local',20,20,600,300,true,500),
             ('COST-TEST','Fictional badge','Badges','Local',20,20,600,450,true,500)`);
    const order=request({p_token:shopToken,p_promotion:'buy5',p_items:[{code:'PROMO-TEST',qty:7},{code:'COST-TEST',qty:3}],p_expected_total:4800});
    assert.equal((await db.rpc('pos_checkout',order)).total_cents,4800);
    const receipt=(await db.rpc('pos_sales',{p_token:shopToken})).find(sale=>sale.id===order.p_id);
    assert.deepEqual([receipt.promotion_buy_quantity,receipt.promotion_free_quantity],[2,1]);
    const flash=request({p_token:shopToken,p_promotion:'flash',p_items:[{code:'PROMO-TEST',qty:1}],p_expected_total:500});
    await assert.rejects(db.rpc('pos_checkout',flash),/Promotion not applicable/);
    await db.rpc('pos_admin_flash_campaign',{...config,p_mode:'flash',p_version:active.version});
    assert.equal((await db.rpc('pos_checkout',flash)).total_cents,500);
    await assert.rejects(db.rpc('pos_checkout',{...order,p_id:crypto.randomUUID()}),/Promotion not applicable/);
    assert.equal((await db.rpc('pos_checkout',order)).total_cents,4800);

    const flexible=await readFile(new URL('../../db/migrations/008_flexible_flash_and_bundles.sql',import.meta.url),'utf8');
    const validator=(await owner.query("select pg_get_functiondef('pos_private.validate_merchandise(pos_private.products)'::regprocedure) as definition")).rows[0].definition;
    const variedValidator=validator
      .replace('if r.flash_price_cents is not null then','IF r.flash_price_cents IS NOT NULL\n  THEN')
      .replace('or (r.price_cents=600 and r.flash_price_cents=500)','\n      or (r.price_cents = 600 and r.flash_price_cents = 510)')
      .replace('Flash price not in approved plan','Flash price does not match the shop plan');
    assert.notEqual(variedValidator,validator);
    await owner.query(variedValidator);
    await owner.query(flexible);await owner.query(flexible);
    const current=(await db.rpc('pos_admin_products',session)).products.find(p=>p.code==='PROMO-TEST');
    const mutation=await db.rpc('pos_admin_mutate',{...session,p_id:crypto.randomUUID(),p_action:'edit',p_code:current.code,
      p_expected_version:current.version,p_data:{flash_price_cents:200},p_reason:'Fictional custom price'});
    assert.equal(mutation.status,'applied',mutation.error);
    await owner.query(`insert into pos_private.products(code,name,category,collection,opening_stock,stock,price_cents,pending)
      values ('MIX-008','Test badge','Badges','Local',20,20,600,false),
             ('SCARF-008','Test scarf','Scarves','Local',20,20,2000,false)`);
    const mixed=request({p_token:shopToken,p_promotion:'flash_mix_scarf',p_expected_total:5400,
      p_items:[{code:'PROMO-TEST',qty:1},{code:'MIX-008',qty:3},{code:'SCARF-008',qty:2}]});
    assert.equal((await db.rpc('pos_checkout',mixed)).total_cents,5400);
    await assert.rejects(db.rpc('pos_checkout',{...mixed,p_id:crypto.randomUUID(),p_expected_total:5300}),/Price or promotion changed/);
    const settings=await db.rpc('pos_flash_campaign',{p_token:shopToken});
    await db.rpc('pos_admin_flash_campaign',{...config,p_version:settings.version});
    const buyWithBundles=request({p_token:shopToken,p_promotion:'buy5_mix_scarf',p_expected_total:6400,
      p_items:[{code:'COST-TEST',qty:3},{code:'MIX-008',qty:3},{code:'SCARF-008',qty:2}]});
    assert.equal((await db.rpc('pos_checkout',buyWithBundles)).total_cents,6400);
    assert.equal((await db.rpc('pos_checkout',mixed)).total_cents,5400);
    const perItem=await readFile(new URL('../../db/migrations/009_per_item_buy_free.sql',import.meta.url),'utf8');
    await owner.query(perItem);await owner.query(perItem);
    const setRule=async(code,buy,free)=>{
      const product=(await db.rpc('pos_admin_products',session)).products.find(p=>p.code===code);
      return db.rpc('pos_admin_mutate',{...session,p_id:crypto.randomUUID(),p_action:'edit',p_code:code,
        p_expected_version:product.version,p_data:{buy_quantity:buy,free_quantity:free},p_reason:'Fictional item offer'});
    };
    assert.equal((await setRule('PROMO-TEST',2,null)).status,'rejected');
    assert.equal((await setRule('PROMO-TEST',3,2)).status,'applied');
    assert.equal((await setRule('COST-TEST',1,1)).status,'applied');
    const itemOrder=request({p_token:shopToken,p_promotion:'buy5_mix',p_expected_total:4700,
      p_items:[{code:'PROMO-TEST',qty:5},{code:'COST-TEST',qty:4},{code:'MIX-008',qty:3}]});
    assert.equal((await db.rpc('pos_checkout',itemOrder)).total_cents,4700);
    const itemReceipt=(await db.rpc('pos_sales',{p_token:shopToken})).find(s=>s.id===itemOrder.p_id);
    assert.deepEqual(itemReceipt.item_buy_free,{'PROMO-TEST':{buy:3,free:2},'COST-TEST':{buy:1,free:1}});
    await setRule('PROMO-TEST',4,1);
    assert.equal((await db.rpc('pos_checkout',itemOrder)).total_cents,4700);

    const photoMigration=await readFile(new URL('../../db/migrations/010_merchandise_photos.sql',import.meta.url),'utf8');
    await owner.query(photoMigration);await owner.query(photoMigration);
    const image=(await readFile(new URL('../../docs/item-photos/2016-P02.jpg',import.meta.url))).toString('base64');
    const target=(await db.rpc('pos_admin_products',session)).products.find(p=>p.code==='PROMO-TEST');
    const imageEdit={...session,p_id:crypto.randomUUID(),p_action:'edit',p_code:target.code,
      p_expected_version:target.version,p_data:{photo_jpeg:image},p_reason:'Fictional photo test'};
    await assert.rejects(db.rpc('pos_admin_mutate',{...imageEdit,p_admin_token:'invalid'}),/Administrator access expired/);
    const badImage=await db.rpc('pos_admin_mutate',{...imageEdit,p_id:crypto.randomUUID(),p_data:{photo_jpeg:'AAAAAA=='}});
    assert.equal(badImage.status,'rejected');
    const savedPhoto=await db.rpc('pos_admin_mutate',imageEdit);
    assert.equal(savedPhoto.status,'applied',savedPhoto.error);
    assert.equal(savedPhoto.product.photo_revision,1);
    assert.deepEqual(await db.rpc('pos_admin_mutate',imageEdit),savedPhoto);
    assert.equal(await db.rpc('pos_item_photo',{p_token:shopToken,p_code:target.code}),image);
    assert.equal((await db.rpc('pos_stock',{p_token:shopToken})).find(p=>p.code===target.code).jpeg,undefined);

    const photoCodes=await readFile(new URL('../../db/migrations/011_merchandise_photo_codes.sql',import.meta.url),'utf8');
    await owner.query("insert into pos_private.products(code,name,category,collection,opening_stock,stock,price_cents) values ('2026-B01','Existing badge','Badges','2026',24,12,600)");
    await owner.query(photoCodes);await owner.query(photoCodes);
    const stocked=await db.rpc('pos_stock',{p_token:shopToken});
    const previous=stocked.find(p=>p.code==='2026-B01'),added=stocked.find(p=>p.code==='PS-01');
    assert.deepEqual([previous.opening_stock,previous.stock,previous.price_cents],[24,12,600]);
    assert.deepEqual([added.opening_stock,added.stock,added.price_cents,added.cost_cents,added.pending,added.active],[0,0,null,null,true,false]);

    const editStockMigration=await readFile(new URL('../../db/migrations/012_edit_merchandise_stock.sql',import.meta.url),'utf8');
    await owner.query(editStockMigration);await owner.query(editStockMigration);
    const product=(await db.rpc('pos_admin_products',session)).products.find(p=>p.code==='2026-B01');
    const editStock={...session,p_id:crypto.randomUUID(),p_action:'edit',p_code:product.code,
      p_expected_version:product.version,p_data:{stock:5,price_cents:700},p_reason:'Fictional stock count'};
    for(const invalid of [-1,2.5,'5',null]){
      const rejected=await db.rpc('pos_admin_mutate',{...editStock,p_id:crypto.randomUUID(),p_data:{stock:invalid}});
      assert.equal(rejected.status,'rejected');
    }
    const saved=await db.rpc('pos_admin_mutate',editStock);
    assert.equal(saved.status,'applied',saved.error);
    assert.deepEqual([saved.product.opening_stock,saved.product.stock,saved.product.price_cents],[24,5,700]);
    assert.deepEqual(await db.rpc('pos_admin_mutate',editStock),saved);
    const movement=await owner.query('select delta from pos_private.movements where code=$1',[product.code]);
    assert.deepEqual(movement.rows,[{delta:-7}]);
    const stale=await db.rpc('pos_admin_mutate',{...editStock,p_id:crypto.randomUUID(),p_data:{stock:12}});
    assert.match(stale.error,/Product changed/);

    const dateMigration=await readFile(new URL('../../db/migrations/013_order_dates.sql',import.meta.url),'utf8');
    await owner.query(dateMigration);await owner.query(dateMigration);
    const offCamp=request({p_token:shopToken,p_day:0,p_order_date:'2027-01-15',
      p_items:[{code:'2026-B01',qty:1}],p_expected_total:700});
    await assert.rejects(db.rpc('pos_checkout_dated',{...offCamp,p_day:1}),/Invalid sale fields/);
    const dated=await db.rpc('pos_checkout_dated',offCamp);
    assert.deepEqual(await db.rpc('pos_checkout_dated',offCamp),dated);
    await assert.rejects(db.rpc('pos_checkout_dated',{...offCamp,p_order_date:'2027-01-16'}),/different cart/);
    const datedRecord=(await db.rpc('pos_sales',{p_token:shopToken})).find(sale=>sale.id===offCamp.p_id);
    assert.deepEqual([datedRecord.camp_day,datedRecord.order_date],[0,'2027-01-15']);
    assert.equal((await db.rpc('pos_checkout',{...historic,p_token:shopToken})).id,historic.p_id);

    const codeMigration=await readFile(new URL('../../db/migrations/014_edit_merchandise_code.sql',import.meta.url),'utf8');
    await owner.query(codeMigration);await owner.query(codeMigration);
    const rename={...editStock,p_id:crypto.randomUUID(),p_expected_version:saved.product.version+1,
      p_data:{code:'FICTIONAL-NEW-CODE',stock:6},p_reason:'Fictional item code correction'};
    await assert.rejects(db.rpc('pos_admin_mutate',{...rename,p_admin_token:'invalid'}),/Administrator access expired/);
    for(const code of ['ps-01','',null,123]){
      const rejected=await db.rpc('pos_admin_mutate',{...rename,p_id:crypto.randomUUID(),p_data:{code}});
      assert.equal(rejected.status,'rejected');
    }
    const renamed=await db.rpc('pos_admin_mutate',rename);
    assert.equal(renamed.status,'applied',renamed.error);
    assert.deepEqual([renamed.product.code,renamed.product.original_code,renamed.product.stock,renamed.product.opening_stock],
      ['FICTIONAL-NEW-CODE','2026-B01',6,24]);
    assert.deepEqual(await db.rpc('pos_admin_mutate',rename),renamed);
    assert.deepEqual(await db.rpc('pos_checkout_dated',offCamp),dated);
    await assert.rejects(db.rpc('pos_checkout_dated',{...offCamp,p_id:crypto.randomUUID()}),/unavailable|unknown/i);
    const history=await db.rpc('pos_admin_history',{...session,p_code:renamed.product.code,p_limit:50,p_offset:0});
    assert.ok(history.entries.some(entry=>entry.before_data?.code==='2026-B01'&&entry.after_data?.code===renamed.product.code));
    assert.ok(history.entries.some(entry=>entry.sale_id===offCamp.p_id));
    const historicalSale=(await db.rpc('pos_sales',{p_token:shopToken})).find(sale=>sale.id===offCamp.p_id);
    assert.deepEqual(historicalSale,datedRecord);
    await db.rpc('pos_cancel',{p_token:shopToken,p_admin:db.credentials.adminPin,p_id:offCamp.p_id,p_reason:'Fictional cancellation'});
    assert.equal((await db.rpc('pos_stock',{p_token:shopToken})).find(p=>p.code===renamed.product.code).stock,7);
    const reused=await db.rpc('pos_admin_mutate',{...rename,p_id:crypto.randomUUID(),p_action:'create',
      p_expected_version:null,p_code:'2026-b01',p_data:{name:'Fictional duplicate'}});
    assert.match(reused.error,/Item code already exists/);

    const promoRename={...imageEdit,p_id:crypto.randomUUID(),p_expected_version:savedPhoto.product.version,
      p_data:{code:'FICTIONAL-PROMO-CODE'}};
    const promoRenamed=await db.rpc('pos_admin_mutate',promoRename);
    assert.equal(promoRenamed.status,'applied',promoRenamed.error);
    assert.equal(promoRenamed.product.buy_quantity,4);
    assert.equal(promoRenamed.product.free_quantity,1);
    assert.equal(await db.rpc('pos_item_photo',{p_token:shopToken,p_code:promoRenamed.product.code}),image);

    const createDuplicate={...promoRename,p_action:'create',p_expected_version:null,
      p_code:'fictional-race-code',p_data:{name:'Fictional item',category:'Badges',collection:'2026'}};
    const outcomes=await Promise.all([
      db.rpc('pos_admin_mutate',{...promoRename,p_id:crypto.randomUUID(),p_code:promoRenamed.product.code,
        p_expected_version:promoRenamed.product.version,p_data:{code:'FICTIONAL-RACE-CODE'}}),
      db.rpc('pos_admin_mutate',{...createDuplicate,p_id:crypto.randomUUID()}),
    ]);
    assert.equal(outcomes.filter(result=>result.status==='applied').length,1);
    assert.match(outcomes.find(result=>result.status==='rejected').error,/Item code already exists/);

    const deleteMigration=await readFile(new URL('../../db/migrations/015_delete_unused_merchandise.sql',import.meta.url),'utf8');
    const mutationSql=(await owner.query("select pg_get_functiondef('public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text)'::regprocedure) as definition")).rows[0].definition;
    const reformattedMutation=mutationSql.replace(
      /begin\s+if p_action in \('add_stock','reduce_stock'\) then/,
      "begin\n\n\tIF p_action IN ('add_stock', 'reduce_stock') THEN",
    );
    assert.notEqual(reformattedMutation,mutationSql);
    await owner.query(reformattedMutation);
    await owner.query(deleteMigration);await owner.query(deleteMigration);
    const adminProducts=async()=> (await db.rpc('pos_admin_products',session)).products;
    const deleteRequest=product=>({...session,p_id:crypto.randomUUID(),p_action:'delete',p_code:product.code,
      p_expected_version:product.version,p_data:{},p_reason:'Fictional removal'});
    const imported=(await adminProducts()).find(product=>product.code==='PS-01');
    assert.equal(imported.can_delete,true);
    const withPhoto=await db.rpc('pos_admin_mutate',{...deleteRequest(imported),p_action:'edit',p_data:{photo_jpeg:image}});
    assert.equal(withPhoto.status,'applied',withPhoto.error);
    const staleDelete=await db.rpc('pos_admin_mutate',deleteRequest(imported));
    assert.match(staleDelete.error,/Product changed/);
    const deletion=deleteRequest(withPhoto.product);
    await assert.rejects(db.rpc('pos_admin_mutate',{...deletion,p_admin_token:'invalid'}),/Administrator access expired/);
    const unexpectedDelete=await db.rpc('pos_admin_mutate',{...deletion,p_id:crypto.randomUUID(),p_data:{quantity:1}});
    assert.match(unexpectedDelete.error,/Unexpected merchandise field/);
    const deleted=await db.rpc('pos_admin_mutate',deletion);
    assert.equal(deleted.deleted,true,deleted.error);
    assert.deepEqual(await db.rpc('pos_admin_mutate',deletion),deleted);
    assert.deepEqual(await db.rpc('pos_admin_request',{...session,p_id:deletion.p_id}),deleted);
    assert.equal((await adminProducts()).some(product=>product.code==='PS-01'),false);
    assert.equal(await db.rpc('pos_item_photo',{p_token:shopToken,p_code:'PS-01'}),null);
    const deletedHistory=await db.rpc('pos_admin_history',{...session,p_code:'PS-01',p_limit:50,p_offset:0});
    assert.deepEqual(deletedHistory.entries.map(entry=>entry.action),['delete','edit']);
    assert.equal(deletedHistory.entries[0].before_data.code,'PS-01');
    const createEmpty={...deletion,p_id:crypto.randomUUID(),p_action:'create',p_expected_version:null,p_code:'FICTIONAL-SOLD-OUT',
      p_data:{name:'Fictional sold out item',category:'Badges',collection:'Test',pending:false,active:true,price_cents:600}};
    const recycle=await db.rpc('pos_admin_mutate',{...createEmpty,p_id:crypto.randomUUID(),p_code:'ps-01'});
    assert.match(recycle.error,/code already exists/i);
    const created=await db.rpc('pos_admin_mutate',createEmpty);
    assert.equal(created.status,'applied',created.error);
    const addedStock=await db.rpc('pos_admin_mutate',{...deleteRequest(created.product),p_action:'edit',p_data:{stock:1}});
    assert.equal(addedStock.status,'applied',addedStock.error);
    const sale=request({p_token:shopToken,p_items:[{code:created.product.code,qty:1}]});
    await db.rpc('pos_checkout',sale);
    const soldOut=(await adminProducts()).find(product=>product.code===created.product.code);
    assert.deepEqual([soldOut.opening_stock,soldOut.stock,soldOut.can_delete],[0,0,false]);
    assert.match((await db.rpc('pos_admin_mutate',deleteRequest(soldOut))).error,/Use Deactivate/);
    const retained=(await db.rpc('pos_sales',{p_token:shopToken})).find(record=>record.id===sale.p_id);
    assert.equal(retained.lines[0].code,soldOut.code);
    const openingStockItem=(await adminProducts()).find(product=>product.code===renamed.product.code);
    assert.equal(openingStockItem.can_delete,false);

    const restoreMigration=await readFile(new URL('../../db/migrations/016_restore_original_item_code.sql',import.meta.url),'utf8');
    await owner.query(restoreMigration);await owner.query(restoreMigration);
    const recode=(product,code)=>({...deleteRequest(product),p_action:'edit',p_data:{code},p_reason:'Fictional code correction'});
    const unrelated=await db.rpc('pos_admin_mutate',recode(soldOut,'2026-B01'));
    assert.match(unrelated.error,/previously used/);

    const restore=recode(openingStockItem,'2026-B01');
    const restored=await db.rpc('pos_admin_mutate',restore);
    assert.equal(restored.status,'applied',restored.error);
    assert.deepEqual([restored.product.code,restored.product.original_code,restored.product.stock,restored.product.price_cents],
      ['2026-B01','2026-B01',openingStockItem.stock,openingStockItem.price_cents]);
    assert.deepEqual(await db.rpc('pos_admin_mutate',restore),restored);
    const cancelled=(await db.rpc('pos_sales',{p_token:shopToken})).find(record=>record.id===offCamp.p_id);
    assert.deepEqual(cancelled.lines,historicalSale.lines);
    assert.equal(cancelled.status,'cancelled');

    const renamedAgain=await db.rpc('pos_admin_mutate',recode(restored.product,'FICTIONAL-CODE-AGAIN'));
    assert.equal(renamedAgain.status,'applied',renamedAgain.error);
    const reservedAlternate=await db.rpc('pos_admin_mutate',recode(renamedAgain.product,renamed.product.code));
    assert.match(reservedAlternate.error,/previously used/);
    const restoredAgain=await db.rpc('pos_admin_mutate',recode(renamedAgain.product,'2026-B01'));
    assert.equal(restoredAgain.status,'applied',restoredAgain.error);

    const reuseMigration=await readFile(new URL('../../db/migrations/017_reuse_item_codes.sql',import.meta.url),'utf8');
    await owner.query(reuseMigration);await owner.query(reuseMigration);
    const inventory=await adminProducts();
    const source=inventory.find(product=>product.code==='2026-B01');
    const other=inventory.find(product=>product.code===soldOut.code);
    const identifyEdit=(product,code)=>({...recode(product,code),p_data:{code,product_id:product.product_id}});
    const duplicateRename=await db.rpc('pos_admin_mutate',identifyEdit(other,source.code));
    assert.equal(duplicateRename.status,'rejected');

    const moved=await db.rpc('pos_admin_mutate',identifyEdit(source,'FICTIONAL-REPORT-CODE'));
    assert.equal(moved.status,'applied',moved.error);
    const reclaimed=await db.rpc('pos_admin_mutate',identifyEdit(other,source.code));
    assert.equal(reclaimed.status,'applied',reclaimed.error);
    assert.equal(reclaimed.product.product_id,other.product_id);
    const noIdentity=await db.rpc('pos_admin_mutate',{...deleteRequest(reclaimed.product),p_action:'edit',p_data:{stock:2}});
    assert.equal(noIdentity.status,'rejected');
    const wrongIdentity=await db.rpc('pos_admin_mutate',{...deleteRequest(reclaimed.product),p_action:'edit',
      p_data:{stock:2,product_id:source.product_id}});
    assert.equal(wrongIdentity.status,'rejected');
    const stockedAgain=await db.rpc('pos_admin_mutate',{...deleteRequest(reclaimed.product),p_action:'edit',
      p_data:{stock:2,product_id:other.product_id}});
    assert.equal(stockedAgain.status,'applied',stockedAgain.error);
    const stockAdjustment={p_token:shopToken,p_admin:db.credentials.adminPin,p_code:source.code,p_stock:2,
      p_price:600,p_cost:null,p_pending:false,p_flash:null,p_buy5:false,p_reason:'Fictional stock confirmation',p_expected_stock:2};
    await assert.rejects(db.rpc('pos_adjust',stockAdjustment),/Product code changed/);
    await assert.rejects(db.rpc('pos_adjust_identified',{...stockAdjustment,p_product_id:source.product_id}),/Product code changed/);
    assert.equal((await db.rpc('pos_adjust_identified',{...stockAdjustment,p_product_id:other.product_id})).ok,true);

    const oldBasket=request({p_token:shopToken,p_items:[{code:source.code,qty:1}]});
    await assert.rejects(db.rpc('pos_checkout',oldBasket),/Item code changed or was reused/);
    await assert.rejects(db.rpc('pos_checkout',{...oldBasket,p_items:[{...oldBasket.p_items[0],product_id:source.product_id}]}),/Item code changed or was reused/);
    assert.equal((await adminProducts()).find(product=>product.code===source.code).stock,2);
    const currentBasket={...oldBasket,p_items:[{...oldBasket.p_items[0],product_id:other.product_id}]};
    const checkout=await db.rpc('pos_checkout',currentBasket);
    assert.deepEqual(await db.rpc('pos_checkout',currentBasket),checkout);
    assert.deepEqual(await db.rpc('pos_checkout_dated',offCamp),{...dated,status:'cancelled'});
    const reports=await db.rpc('pos_sales',{p_token:shopToken});
    assert.equal(reports.find(record=>record.id===offCamp.p_id).lines[0].code,moved.product.code);
    assert.equal(reports.find(record=>record.id===sale.p_id).lines[0].code,source.code);
    const priorPromo=reports.find(record=>record.id===itemOrder.p_id);
    const promoItem=inventory.find(product=>product.original_code==='PROMO-TEST');
    assert.deepEqual(priorPromo.item_buy_free[promoItem.code],{buy:3,free:2});
    assert.equal(priorPromo.item_buy_free['PROMO-TEST'],undefined);
    assert.equal(await db.rpc('pos_item_photo_identified',{p_token:shopToken,p_product_id:promoItem.product_id}),image);

    const deletedCodeReuse=await db.rpc('pos_admin_mutate',identifyEdit(moved.product,'PS-01'));
    assert.equal(deletedCodeReuse.status,'applied',deletedCodeReuse.error);
    const currentHistory=await db.rpc('pos_admin_history',{...session,p_code:'PS-01',p_limit:50,p_offset:0});
    assert.ok(currentHistory.entries.length>0);
    assert.ok(currentHistory.entries.every(entry=>entry.action!=='delete'));
    const globalHistory=await db.rpc('pos_admin_history',{...session,p_code:null,p_limit:100,p_offset:0});
    assert.ok(globalHistory.entries.some(entry=>entry.code==='PS-01'&&entry.action==='delete'));

    await owner.query("update pos_private.products set stock=3,price_cents=8000,active=true,pending=false where code='10-F01'");
    const grandPrize=request({p_token:shopToken,p_items:[{code:'10-F01',qty:1}],p_promotion:'gacha',p_expected_total:500});
    await assert.rejects(db.rpc('pos_checkout',grandPrize),/Not an eligible gacha prize/);
    const gachaMigration=await readFile(new URL('../../db/migrations/018_gacha_grand_prize.sql',import.meta.url),'utf8');
    await owner.query(gachaMigration);await owner.query(gachaMigration);
    const grandStock=(await db.rpc('pos_stock',{p_token:shopToken})).find(product=>product.code==='10-F01');
    assert.deepEqual([grandStock.gacha_prize_tiers,grandStock.stock,grandStock.price_cents],[2,3,8000]);
    const legacyAward=await db.rpc('pos_checkout',grandPrize);
    assert.equal(legacyAward.total_cents,500);
    assert.deepEqual(await db.rpc('pos_checkout',grandPrize),legacyAward);
    const datedAward={...grandPrize,p_id:crypto.randomUUID(),p_day:0,p_order_date:'2027-01-15',
      p_items:[{...grandPrize.p_items[0],product_id:grandStock.product_id}]};
    assert.equal((await db.rpc('pos_checkout_dated',datedAward)).total_cents,500);
    await owner.query("update pos_private.products set price_cents=7000 where code='10-F01'");
    await assert.rejects(db.rpc('pos_checkout_dated',{...datedAward,p_id:crypto.randomUUID()}),/Not an eligible gacha prize/);
    assert.deepEqual(await db.rpc('pos_checkout',grandPrize),legacyAward);

    await owner.query(`insert into pos_private.products(code,name,category,collection,opening_stock,stock,price_cents)
      values ('SCARF-019','Fictional scarf','Scarves','Test',20,20,2000),
             ('BADGE-019','Fictional badge','Badges','Test',20,20,600)`);
    const oldScarf=request({p_token:shopToken,p_items:[{code:'SCARF-019',qty:3}],p_promotion:'scarf',p_expected_total:5000});
    const beforePriceChange=await db.rpc('pos_checkout',oldScarf);
    const scarfMigration=await readFile(new URL('../../db/migrations/019_scarf_three_for_48.sql',import.meta.url),'utf8');
    await owner.query(scarfMigration);await owner.query(scarfMigration);
    assert.equal((await db.rpc('pos_flash_campaign',{p_token:shopToken})).scarf_three_price_cents,4800);
    assert.deepEqual(await db.rpc('pos_checkout',oldScarf),beforePriceChange);
    await assert.rejects(db.rpc('pos_checkout',{...oldScarf,p_id:crypto.randomUUID()}),/Price or promotion changed/);
    for(const [qty,total] of [[2,3500],[3,4800],[6,9600]]){
      const updated={...oldScarf,p_id:crypto.randomUUID(),p_items:[{code:'SCARF-019',qty}],p_expected_total:total};
      assert.equal((await db.rpc('pos_checkout',updated)).total_cents,total);
    }
    const combined={...oldScarf,p_id:crypto.randomUUID(),p_day:0,p_order_date:'2027-01-15',
      p_items:[{code:'SCARF-019',qty:3},{code:'BADGE-019',qty:3}],p_promotion:'mix_scarf',p_expected_total:6500};
    assert.equal((await db.rpc('pos_checkout_dated',combined)).total_cents,6500);
  });
});
