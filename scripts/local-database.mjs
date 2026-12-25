import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {once} from 'node:events';
import EmbeddedPostgres from 'embedded-postgres';

export const rpcDefinitions={
  pos_login:[['p_pin','text']],pos_logout:[['p_token','text']],pos_stock:[['p_token','text']],pos_sales:[['p_token','text']],
  pos_checkout:[['p_token','text'],['p_id','uuid'],['p_day','integer'],['p_cashier','text'],['p_payment','text'],['p_promotion','text'],['p_items','jsonb'],['p_expected_total','integer']],
  pos_checkout_dated:[['p_token','text'],['p_id','uuid'],['p_day','integer'],['p_cashier','text'],['p_payment','text'],['p_promotion','text'],['p_items','jsonb'],['p_expected_total','integer'],['p_order_date','date']],
  pos_cancel:[['p_token','text'],['p_admin','text'],['p_id','uuid'],['p_reason','text']],
  pos_adjust:[['p_token','text'],['p_admin','text'],['p_code','text'],['p_stock','integer'],['p_price','integer'],['p_cost','integer'],['p_pending','boolean'],['p_flash','integer'],['p_buy5','boolean'],['p_reason','text'],['p_expected_stock','integer']],
  pos_adjust_identified:[['p_token','text'],['p_admin','text'],['p_code','text'],['p_stock','integer'],['p_price','integer'],['p_cost','integer'],['p_pending','boolean'],['p_flash','integer'],['p_buy5','boolean'],['p_reason','text'],['p_expected_stock','integer'],['p_product_id','uuid']],
  pos_admin_login:[['p_token','text'],['p_admin','text'],['p_label','text']],
  pos_admin_keepalive:[['p_token','text'],['p_admin_token','text']],pos_admin_logout:[['p_token','text'],['p_admin_token','text']],
  pos_admin_products:[['p_token','text'],['p_admin_token','text']],
  pos_flash_campaign:[['p_token','text']],
  pos_gacha_pool:[['p_token','text']],
  pos_gacha_draw:[['p_token','text'],['p_id','uuid']],
  pos_gacha_draw_round:[['p_token','text'],['p_id','uuid']],
  pos_admin_gacha_pool:[['p_token','text'],['p_admin_token','text']],
  pos_admin_save_gacha_pool:[['p_token','text'],['p_admin_token','text'],['p_id','uuid'],['p_version','bigint'],['p_odds','jsonb'],['p_items','jsonb'],['p_reason','text']],
  pos_item_photo:[['p_token','text'],['p_code','text']],
  pos_item_photo_identified:[['p_token','text'],['p_product_id','uuid']],
  pos_admin_flash_campaign:[['p_token','text'],['p_admin_token','text'],['p_mode','text'],['p_buy','integer'],['p_free','integer'],['p_version','integer']],
  pos_admin_mutate:[['p_token','text'],['p_admin_token','text'],['p_id','uuid'],['p_action','text'],['p_code','text'],['p_expected_version','bigint'],['p_data','jsonb'],['p_reason','text']],
  pos_admin_request:[['p_token','text'],['p_admin_token','text'],['p_id','uuid']],
  pos_admin_history:[['p_token','text'],['p_admin_token','text'],['p_code','text'],['p_limit','integer'],['p_offset','integer']],
};
export async function callLocalRpc(client,name,args={}){
  const definition=Object.hasOwn(rpcDefinitions,name)&&rpcDefinitions[name];
  if(!definition)throw Error('Unknown local RPC');
  const values=definition.map(([key,type])=>type==='jsonb'&&args[key]!=null?JSON.stringify(args[key]):args[key]??null);
  const placeholders=definition.map(([,type],index)=>'$'+(index+1)+'::'+type).join(',');
  return (await client.query('select public.'+name+'('+placeholders+') as value',values)).rows[0].value;
}

// Connections are constructed here, never from environment URLs or docs/config.js.
export async function createLocalDatabase({migrate=true,seed=false,gachaCheckoutCounts=true}={}){
  const directory=await mkdtemp(join(tmpdir(),'carnival-pos-test-'));
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const logs=[],clients=new Set();let closed=false;
  const database=new EmbeddedPostgres({databaseDir:join(directory,'postgres'),port,user:'postgres',password:crypto.randomUUID(),
    authMethod:'scram-sha-256',persistent:true,autoRehydrateSymlinks:true,postgresFlags:['-h','127.0.0.1'],
    onLog:message=>logs.push(message),onError:message=>logs.push(String(message))});
  const release=async client=>{if(clients.delete(client))await client.end()};
  const close=async()=>{
    if(closed)return;closed=true;
    await Promise.allSettled([...clients].map(release));await database.stop();
    if(dirname(resolve(directory))!==resolve(tmpdir())||!basename(directory).startsWith('carnival-pos-test-'))throw Error('Unsafe temporary database cleanup');
    await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  };
  try{
    await database.initialise();await database.start();await database.createDatabase('carnival_pos_test');
    const connect=async({anon=false}={})=>{
      const client=database.getPgClient('carnival_pos_test','127.0.0.1');await client.connect();clients.add(client);
      if(anon)await client.query('set role anon');return client;
    };
    const owner=await connect();
    await owner.query('create role anon;create role authenticated;create schema extensions;');
    await owner.query(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
    const applyMigration=async()=>owner.query(await readFile(new URL('../db/migrations/001_admin_merchandise.sql',import.meta.url),'utf8'));
    if(migrate){
      await applyMigration();
      await owner.query(await readFile(new URL('../db/migrations/004_combined_bundles.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/005_daily_sale_numbers.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/006_pause_bundles_during_flash.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/007_configurable_flash_campaign.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/008_flexible_flash_and_bundles.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/009_per_item_buy_free.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/010_merchandise_photos.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/012_edit_merchandise_stock.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/013_order_dates.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/014_edit_merchandise_code.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/015_delete_unused_merchandise.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/016_restore_original_item_code.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/017_reuse_item_codes.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/018_gacha_grand_prize.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/019_scarf_three_for_48.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/020_configurable_gacha_pool.sql',import.meta.url),'utf8'));
      await owner.query(await readFile(new URL('../db/migrations/021_gacha_daily_limits.sql',import.meta.url),'utf8'));
      if(gachaCheckoutCounts){
        await owner.query(await readFile(new URL('../db/migrations/022_gacha_checkout_counts.sql',import.meta.url),'utf8'));
        await owner.query(await readFile(new URL('../db/migrations/023_gacha_ten_roll_rounds.sql',import.meta.url),'utf8'));
      }
    }
    const credentials={shopPin:crypto.randomUUID(),adminPin:crypto.randomUUID()};
    await owner.query("insert into pos_private.settings values(1,extensions.crypt($1,extensions.gen_salt('bf',4)),extensions.crypt($2,extensions.gen_salt('bf',4)))",[credentials.shopPin,credentials.adminPin]);
    if(seed){
      const products=[
        ['DEMO-B01','Sample badge','Badges',600,400,120,null,false,false,true],
        ['DEMO-W01','Sample wristband','Wristbands',600,200,80,null,false,false,true],
        ['DEMO-S01','Sample scarf','Scarves',2000,1200,30,null,false,false,true],
        ['DEMO-F01','Sample complete set','Sets',4000,2500,10,null,false,false,true],
        ['DEMO-T01','Sample tattoo sticker','Tattoo stickers',600,180,200,500,true,false,true],
        ['DEMO-F02','Sample empty folder','Folders & posters',500,200,50,null,false,false,true],
        ['TEST-HELD','Fictional pending item','Test',null,null,7,null,false,true,true],
        ['TEST-INACTIVE','Fictional inactive item','Test',600,null,4,null,false,false,false],
      ];
      for(const [code,name,category,price,cost,stock,flash,buy5,pending,active] of products)await owner.query(
        'insert into pos_private.products(code,name,category,collection,opening_stock,stock,price_cents,cost_cents,flash_price_cents,buy5_enabled,pending,active) values($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11)',
        [code,name,category,'Fictional demo',stock,price,cost,flash,buy5,pending,active]);
    }
    const rpc=async(name,args)=>{const client=await connect({anon:true});try{return await callLocalRpc(client,name,args)}finally{await release(client)}};
    return {owner,connect,release,close,rpc,credentials,applyMigration};
  }catch(error){await close();throw new Error('Local PostgreSQL setup failed: '+error.message+'\n'+logs.slice(-5).join('\n'));}
}
