import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {once} from 'node:events';
import EmbeddedPostgres from 'embedded-postgres';
import {CheckoutSession,createRpc} from '../../docs/checkout.js';
import {combinedBundleCases} from '../fixtures/promotion-cases.js';

// This suite creates its own database process. It never reads docs/config.js,
// environment connection strings, private inventory, or real access PINs.
test('existing SQL functions with isolated fictional inventory', {timeout:60000}, async t => {
  const directory=await mkdtemp(join(tmpdir(),'carnival-pos-test-'));
  assert.equal(dirname(resolve(directory)),resolve(tmpdir()));
  assert.ok(basename(directory).startsWith('carnival-pos-test-'));
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const logs=[];
  const database=new EmbeddedPostgres({databaseDir:join(directory,'postgres'),port,user:'postgres',password:crypto.randomUUID(),
    authMethod:'scram-sha-256',persistent:true,autoRehydrateSymlinks:true,postgresFlags:['-h','127.0.0.1'],
    onLog:message=>logs.push(message),onError:message=>logs.push(String(message))});
  const clients=[];
  t.after(async()=>{
    await Promise.allSettled(clients.map(client=>client.end()));
    await database.stop();
    // Only remove the unique temporary directory created above.
    if(dirname(resolve(directory))!==resolve(tmpdir())||!basename(directory).startsWith('carnival-pos-test-'))throw Error('Unsafe test cleanup path');
    await rm(directory,{recursive:true,force:true});
  });
  try{await database.initialise();await database.start();}
  catch(error){throw new Error('Isolated PostgreSQL could not start: '+error+'\n'+logs.slice(-8).join('\n'));}
  await database.createDatabase('carnival_pos_test');
  async function connect(){const client=database.getPgClient('carnival_pos_test','127.0.0.1');await client.connect();clients.push(client);return client;}
  const admin=await connect();
  await admin.query('create role anon; create role authenticated; create schema extensions;');
  await admin.query(await readFile(new URL('../../db/schema.sql',import.meta.url),'utf8'));
  const shopPin=crypto.randomUUID(),adminPin=crypto.randomUUID();
  await admin.query("insert into pos_private.settings values(1,extensions.crypt($1,extensions.gen_salt('bf',4)),extensions.crypt($2,extensions.gen_salt('bf',4)))",[shopPin,adminPin]);
  const cashierA=await connect(),cashierB=await connect();
  await cashierA.query('set role anon');await cashierB.query('set role anon');
  const login=async client=>(await client.query('select public.pos_login($1) as value',[shopPin])).rows[0].value.token;
  const tokenA=await login(cashierA),tokenB=await login(cashierB);
  assert.notEqual((await cashierA.query('select pg_backend_pid() as id')).rows[0].id,(await cashierB.query('select pg_backend_pid() as id')).rows[0].id);
  async function product({stock=10,price=600,cost=400,pending=false,category='Badges',flash=null,buy5=false}={}){
    const code='TEST-'+crypto.randomUUID();
    await admin.query('insert into pos_private.products(code,name,category,collection,opening_stock,stock,price_cents,cost_cents,pending,flash_price_cents,buy5_enabled) values($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10)',[code,'Fictional inventory only',category,'Isolated test',stock,price,cost,pending,flash,buy5]);
    return code;
  }
  const request=(items,total,extra={})=>({p_id:crypto.randomUUID(),p_day:1,p_cashier:'Fictional counter',p_payment:'Cash',p_promotion:'none',p_items:items,p_expected_total:total,...extra});
  async function checkout(client,token,r){return (await client.query('select public.pos_checkout($1,$2,$3,$4,$5,$6,$7::jsonb,$8) as value',[token,r.p_id,r.p_day,r.p_cashier,r.p_payment,r.p_promotion,JSON.stringify(r.p_items),r.p_expected_total])).rows[0].value;}
  const stock=async code=>(await admin.query('select stock from pos_private.products where code=$1',[code])).rows[0].stock;
  const count=async(table,id)=>(await admin.query('select count(*)::int as n from pos_private.'+table+' where '+(table==='sales'?'id':'sale_id')+'=$1',[id])).rows[0].n;

  await t.test('scarf migration accepts corrected totals and preserves completed sale retries',async()=>{
    const migration=await readFile(new URL('../../db/migrations/002_scarf_bundle.sql',import.meta.url),'utf8');
    const previous=migration.replace('d[i-3+1]+1000','d[i-3+1]+1200');
    assert.notEqual(previous,migration);
    await admin.query(previous);
    const code=await product({stock:12,price:2000,cost:1200,category:'Scarves'});
    const oldQuote=request([{code,qty:3}],4800,{p_promotion:'scarf'});
    const recorded=await checkout(cashierA,tokenA,oldQuote);

    await admin.query(migration);
    await admin.query(migration);
    assert.deepEqual(await checkout(cashierA,tokenA,oldQuote),recorded);
    await assert.rejects(checkout(cashierA,tokenA,{...oldQuote,p_id:crypto.randomUUID()}),/Price or promotion changed/);
    assert.equal(await stock(code),9);
    for(const [qty,total] of [[2,3500],[3,5000]]){
      const sale=request([{code,qty}],total,{p_promotion:'scarf'});
      assert.equal((await checkout(cashierA,tokenA,sale)).total_cents,total);
    }
    assert.equal(await stock(code),4);
  });

  await t.test('single-tier Mix & Match applies to new sales and preserves completed retries',async()=>{
    // Migration 002 above installed the previous repeatable Mix & Match calculation.
    const code=await product({stock:30});
    const oldQuote=request([{code,qty:8}],4400,{p_promotion:'mix'});
    const recorded=await checkout(cashierA,tokenA,oldQuote);
    const migration=await readFile(new URL('../../db/migrations/003_mix_match_single_tier.sql',import.meta.url),'utf8');
    await admin.query(migration);
    await admin.query(migration);
    assert.deepEqual(await checkout(cashierA,tokenA,oldQuote),recorded);
    await assert.rejects(checkout(cashierA,tokenA,{...oldQuote,p_id:crypto.randomUUID()}),/Price or promotion changed/);
    assert.equal(await stock(code),22);
    const corrected=request([{code,qty:8}],4500,{p_promotion:'mix'});
    assert.equal((await checkout(cashierA,tokenA,corrected)).total_cents,4500);
    assert.equal(await stock(code),14);
  });

  await t.test('two cashiers competing for the last unit produce one sale',async()=>{
    const code=await product({stock:1}),a=request([{code,qty:1}],600),b=request([{code,qty:1}],600);
    const results=await Promise.allSettled([checkout(cashierA,tokenA,a),checkout(cashierB,tokenB,b)]);
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
    assert.match(results.find(result=>result.status==='rejected').reason.message,/Unavailable stock/);
    assert.equal(await stock(code),0);
    assert.equal(await count('sales',a.p_id)+await count('sales',b.p_id),1);
  });

  await t.test('simultaneous duplicate IDs deduct stock and record payment once',async()=>{
    const code=await product(),r=request([{code,qty:2}],1200);
    const [a,b]=await Promise.all([checkout(cashierA,tokenA,r),checkout(cashierB,tokenB,r)]);
    assert.deepEqual(a,b);assert.equal(await stock(code),8);
    assert.equal(await count('sales',r.p_id),1);assert.equal(await count('movements',r.p_id),1);
    assert.equal(await count('sale_lines',r.p_id),1);
  });

  await t.test('insufficient stock rejects the entire basket atomically',async()=>{
    const good=await product({stock:5}),short=await product({stock:1});
    const r=request([{code:good,qty:2},{code:short,qty:2}],2400);
    await assert.rejects(checkout(cashierA,tokenA,r),/Unavailable stock/);
    assert.equal(await stock(good),5);assert.equal(await stock(short),1);
    assert.equal(await count('sales',r.p_id),0);assert.equal(await count('movements',r.p_id),0);
  });

  await t.test('unreadable response after a real SQL commit recovers with the same ID',async()=>{
    const code=await product({stock:4}),r=request([{code,qty:1}],600,{p_payment:'DuitNow QR'});
    let first=true;const sent=[];
    const rpc=createRpc({supabaseUrl:'http://isolated.invalid',publishableKey:'fictional'}, {fetchImpl:async(_url,options)=>{
      const args=JSON.parse(options.body);sent.push(args.p_id);
      const result=await checkout(cashierA,tokenA,args);
      if(first){first=false;return new Response('<html>unreadable response</html>');}
      return Response.json(result);
    }});
    const saved=new Map(),storage={getItem:key=>saved.get(key)||null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)};
    const create=()=>new CheckoutSession({storage,key:'isolated',send:args=>rpc('pos_checkout',args)});
    assert.equal((await create().submit({request:r})).kind,'uncertain');
    assert.equal((await create().submit()).kind,'confirmed');
    assert.deepEqual(sent,[r.p_id,r.p_id]);assert.equal(await stock(code),3);
    assert.equal(await count('sales',r.p_id),1);assert.equal(await count('movements',r.p_id),1);
    assert.equal((await admin.query('select payment from pos_private.sales where id=$1',[r.p_id])).rows[0].payment,'DuitNow QR');
  });

  await t.test('repeated cancellation restores each item exactly once',async()=>{
    const code=await product({stock:5}),r=request([{code,qty:2}],1200,{p_payment:'Bank Transfer'});
    await checkout(cashierA,tokenA,r);
    const cancel=client=>client.query('select public.pos_cancel($1,$2,$3,$4) as value',[tokenA,adminPin,r.p_id,'Fictional test cancellation']);
    await Promise.all([cancel(cashierA),cancel(cashierB)]);
    assert.equal(await stock(code),5);assert.equal(await count('sales',r.p_id),1);
    assert.equal(await count('movements',r.p_id),2);
    const retried=await checkout(cashierA,tokenA,r);assert.equal(retried.status,'cancelled');
    assert.equal(await stock(code),5);
  });

  await t.test('pending products and forged totals cannot create a sale',async()=>{
    const blocked=await product({pending:true}),normal=await product();
    const held=request([{code:blocked,qty:1}],600),forged=request([{code:normal,qty:1}],1);
    await assert.rejects(checkout(cashierA,tokenA,held),/Unavailable stock/);
    await assert.rejects(checkout(cashierA,tokenA,forged),/Price or promotion changed/);
    assert.equal(await stock(blocked),10);assert.equal(await stock(normal),10);
    assert.equal(await count('sales',held.p_id)+await count('sales',forged.p_id),0);
  });

  await t.test('existing mix, scarf, bulk, flash and buy-five rules stay server-authoritative',async()=>{
    const cases=[
      [{stock:20},10,'mix',5000],
      [{stock:5,price:2000,cost:1200,category:'Scarves'},3,'scarf',5000],
      [{stock:30,price:1000},25,'bulk',null],
      [{stock:30,price:1000},26,'bulk',24700],
      [{stock:5,flash:500},2,'flash',1000],
      [{stock:10,buy5:true},6,'buy5',3000],
    ];
    for(const [fixture,qty,promotion,total] of cases){
      const code=await product(fixture),r=request([{code,qty}],total??25000,{p_promotion:promotion});
      if(total===null){await assert.rejects(checkout(cashierA,tokenA,r),/Promotion not applicable/);assert.equal(await stock(code),fixture.stock);}
      else{const result=await checkout(cashierA,tokenA,r);assert.equal(result.total_cents,total);}
    }
  });

  await t.test('migration 004 preserves old receipts and rejects stale pricing for new transactions',async()=>{
    const bulkCode=await product({price:26000}), mixCode=await product({stock:20});
    const oldBulk=request([{code:bulkCode,qty:1}],24700,{p_promotion:'bulk'});
    const oldMix=request([{code:mixCode,qty:8}],4500,{p_promotion:'mix'});
    const receipts=[await checkout(cashierA,tokenA,oldBulk),await checkout(cashierA,tokenA,oldMix)];
    const migration=await readFile(new URL('../../db/migrations/004_combined_bundles.sql',import.meta.url),'utf8');
    await admin.query(migration);
    await admin.query(migration);
    assert.deepEqual(await checkout(cashierB,tokenB,oldBulk),receipts[0]);
    assert.deepEqual(await checkout(cashierB,tokenB,oldMix),receipts[1]);
    await assert.rejects(checkout(cashierA,tokenA,{...oldBulk,p_id:crypto.randomUUID()}),/Promotion not applicable/);
    await assert.rejects(checkout(cashierA,tokenA,{...oldMix,p_id:crypto.randomUUID()}),/Price or promotion changed/);
    assert.equal(await stock(bulkCode),9);
    assert.equal(await stock(mixCode),12);
  });

  await t.test('combined bundles reject forged totals, deduct once across connections, and restore on cancellation',async()=>{
    const mixCode=await product({stock:12}), scarfCode=await product({price:2000,category:'Scarves'});
    const sale=request([{code:mixCode,qty:8},{code:scarfCode,qty:2}],7900,{p_promotion:'mix_scarf'});
    await assert.rejects(checkout(cashierA,tokenA,{...sale,p_expected_total:7700}),/Price or promotion changed/);
    const receipts=await Promise.all([checkout(cashierA,tokenA,sale),checkout(cashierB,tokenB,sale)]);
    assert.deepEqual(receipts[0],receipts[1]);
    assert.equal(receipts[0].total_cents,7900);
    assert.equal(await stock(mixCode),4);
    assert.equal(await stock(scarfCode),8);
    assert.equal(await count('sales',sale.p_id),1);
    const cancel=()=>cashierA.query('select public.pos_cancel($1,$2,$3,$4)',[tokenA,adminPin,sale.p_id,'Fictional bundle cancellation']);
    await cancel();
    await cancel();
    assert.equal(await stock(mixCode),12);
    assert.equal(await stock(scarfCode),10);
  });

  for(const fixture of combinedBundleCases)await t.test('SQL rule: '+fixture.name,async()=>{
    const items=[];
    for(const line of fixture.lines){
      const invalidFlash=line.flash_price_cents!==null&&(line.cost_cents===null||line.flash_price_cents<line.cost_cents||line.flash_price_cents>=line.price_cents);
      if(invalidFlash){
        await assert.rejects(product({stock:line.qty+2,price:line.price_cents,cost:line.cost_cents,flash:line.flash_price_cents}),/check constraint/);
        return;
      }
      const code=await product({stock:line.qty+2,price:line.price_cents,cost:line.cost_cents,category:line.category,flash:line.flash_price_cents,buy5:line.buy5_enabled});
      items.push({code,qty:line.qty});
    }
    const subtotal=fixture.lines.reduce((sum,line)=>sum+line.price_cents*line.qty,0);
    const r=request(items,subtotal-fixture.discount,{p_promotion:fixture.promotion});
    if(fixture.discount===0&&!['none','gacha'].includes(fixture.promotion)){
      await assert.rejects(checkout(cashierA,tokenA,r),/Promotion not applicable/);
      assert.equal(await count('sales',r.p_id),0);
      for(const item of items)assert.equal(await stock(item.code),item.qty+2);
    }else{
      const result=await checkout(cashierA,tokenA,r);
      assert.equal(result.total_cents,subtotal-fixture.discount);
      assert.equal(await count('sales',r.p_id),1);
      for(const item of items)assert.equal(await stock(item.code),2);
    }
  });

  await t.test('admin activation accepts only approved flash prices and confirmed cost floors',async()=>{
    const adjust=async(code,price,cost,flash,category='Badges',buy5=false)=>
      cashierA.query('select public.pos_adjust($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as value',
        [tokenA,adminPin,code,5,price,cost,false,flash,buy5,'Fictional local promotion test',5]);
    for(const [price,flash,category] of [[500,400,'Badges'],[600,500,'Badges'],[800,700,'Bags'],[1000,800,'Sets'],[2000,1600,'Scarves']]){
      const code=await product({stock:5,price,cost:200,category});
      assert.equal((await adjust(code,price,200,flash,category)).rows[0].value.ok,true);
    }
    for(const [price,cost,flash,category,message] of [[600,300,450,'Badges',/approved plan/],[2000,1200,1600,'T-shirts',/approved plan/],[600,501,500,'Badges',/Invalid stock/],[600,null,500,'Badges',/Invalid stock/]]){
      const code=await product({stock:5,price,cost,category});
      await assert.rejects(adjust(code,price,cost,flash,category),message);
      assert.equal((await admin.query('select flash_price_cents from pos_private.products where code=$1',[code])).rows[0].flash_price_cents,null);
    }
    const code=await product({stock:5,cost:501});
    await assert.rejects(adjust(code,600,501,null,'Badges',true),/confirmed cost at or below effective price/);
  });

  await t.test('gacha accepts existing prize categories and rejects ineligible merchandise',async()=>{
    for(const category of ['Badges','Tattoo stickers','Wristbands','Bags','Scarves','Sets']){
      const code=await product({stock:2,category,price:['Scarves','Sets'].includes(category)?2000:600});
      assert.equal((await checkout(cashierA,tokenA,request([{code,qty:1}],500,{p_promotion:'gacha'}))).total_cents,500);
    }
    for(const [category,price] of [['Folders & posters',500],['T-shirts',2000],['Badges',800]]){
      const code=await product({stock:2,category,price});
      await assert.rejects(checkout(cashierA,tokenA,request([{code,qty:1}],500,{p_promotion:'gacha'})),/Not an eligible gacha prize/);
      assert.equal(await stock(code),2);
    }
  });

  await t.test('sales history keeps original line prices and cancelled records',async()=>{
    const code=await product({stock:5});
    const r=request([{code,qty:1}],600,{p_day:4,p_payment:'Bank Transfer',p_cashier:'Fictional history counter'});
    await checkout(cashierA,tokenA,r);
    await admin.query('update pos_private.products set price_cents=800 where code=$1',[code]);
    const history=async()=> (await cashierB.query('select public.pos_sales($1) as value',[tokenB])).rows[0].value.find(s=>s.id===r.p_id);
    const completed=await history();
    assert.equal(completed.total_cents,600);assert.equal(completed.lines[0].price_cents,600);
    assert.equal(completed.camp_day,4);assert.equal(completed.payment,'Bank Transfer');
    await cashierA.query('select public.pos_cancel($1,$2,$3,$4)',[tokenA,adminPin,r.p_id,'Fictional history cancellation']);
    const cancelled=await history();
    assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.lines[0].quantity,1);
    assert.equal(cancelled.total_cents,600);assert.equal(await stock(code),5);
  });

  await t.test('daily sale numbers backfill and stay unique across cashiers and retries',async()=>{
    const migration=await readFile(new URL('../../db/migrations/005_daily_sale_numbers.sql',import.meta.url),'utf8');
    const history=async()=>(await cashierA.query('select public.pos_sales($1) as value',[tokenA])).rows[0].value;
    const before=await history();
    await admin.query(migration);
    const numbered=await history();
    assert.equal(numbered.length,before.length);
    for(const sale of numbered)assert.ok(sale.sale_number>0);
    assert.equal(new Set(numbered.map(sale=>sale.camp_day+':'+sale.sale_number)).size,numbered.length);
    await admin.query(migration);
    assert.deepEqual(await history(),numbered);
    const nextDayOne=Math.max(0,...numbered.filter(sale=>sale.camp_day===1).map(sale=>sale.sale_number))+1;
    const code=await product({stock:4});
    const a=request([{code,qty:1}],600),b=request([{code,qty:1}],600);
    const c=request([{code,qty:1}],600,{p_day:3});
    const receipts=await Promise.all([checkout(cashierA,tokenA,a),checkout(cashierB,tokenB,b)]);
    assert.deepEqual(await checkout(cashierB,tokenB,a),receipts[0]);
    await checkout(cashierB,tokenB,c);
    const after=await history(),lookup=r=>after.find(sale=>sale.id===r.p_id);
    assert.deepEqual([lookup(a).sale_number,lookup(b).sale_number].sort((x,y)=>x-y),[nextDayOne,nextDayOne+1]);
    assert.equal(lookup(c).sale_number,1);
    assert.equal(await stock(code),1);
  });

  await t.test('active Flash Sale pauses bundles and discounts multiple item codes in one sale',async()=>{
    await admin.query('update pos_private.products set flash_price_cents=null');
    const badge=await product({stock:20}),scarf=await product({price:2000,category:'Scarves'});
    const items=[{code:badge,qty:5},{code:scarf,qty:2}];
    const bundle=request(items,6200,{p_promotion:'mix_scarf'});
    const receipt=await checkout(cashierA,tokenA,bundle);
    const migration=await readFile(new URL('../../db/migrations/006_pause_bundles_during_flash.sql',import.meta.url),'utf8');
    await admin.query(migration);
    await admin.query(migration);
    const soldOutFlash=await product({stock:0,flash:500});
    for(const [promotion,total] of [['mix',6700],['scarf',6500],['mix_scarf',6200]]){
      await assert.rejects(checkout(cashierB,tokenB,request(items,total,{p_promotion:promotion})),/paused during Flash Sale/);
    }
    assert.deepEqual(await checkout(cashierB,tokenB,bundle),receipt);
    assert.equal(await stock(badge),15);
    const flashBadge=await product({flash:500});
    const flashScarf=await product({price:2000,category:'Scarves',flash:1600});
    const flashSale=request([{code:flashBadge,qty:3},{code:flashScarf,qty:2},{code:badge,qty:1}],5300,{p_promotion:'flash'});
    assert.equal((await checkout(cashierA,tokenA,flashSale)).total_cents,5300);
    await admin.query('update pos_private.products set flash_price_cents=null where code=any($1)',[[soldOutFlash,flashBadge,flashScarf]]);
    assert.equal((await checkout(cashierA,tokenA,request(items,6200,{p_promotion:'mix_scarf'}))).total_cents,6200);
  });
});
