import test from 'node:test';
import assert from 'node:assert/strict';
import {AdminAccess,AdminOperation,inputCents,filterMerchandise,productStatuses,promotionEligibility,approvedFlashPrice,malaysiaTime} from '../docs/admin-core.js';
import {createRpc} from '../docs/checkout.js';

class Storage{
  values=new Map();getItem(key){return this.values.get(key)||null}setItem(key,value){this.values.set(key,value)}removeItem(key){this.values.delete(key)}
}
const request=()=>({p_id:crypto.randomUUID(),p_action:'add_stock',p_code:'TEST',p_expected_version:1,p_data:{quantity:2},p_reason:'Fictional delivery'});
const applied=r=>({id:r.p_id,status:'applied',action:r.p_action,product:{code:r.p_code,stock:5,version:2}});
const session=overrides=>new AdminOperation({storage:new Storage(),key:'admin-test',send:async r=>applied(r),check:async()=>({status:'unknown'}),...overrides});

test('blank prices and costs remain null; explicit zero is not treated as missing',()=>{
  assert.equal(inputCents(''),null);assert.equal(inputCents('0'),0);assert.equal(inputCents('6.25'),625);
  for(const invalid of ['-1','1.234','not-a-number','1e2'])assert.throws(()=>inputCents(invalid));
});
test('all product statuses are displayed independently and search/filter combinations agree',()=>{
  const products=[{code:'A',name:'Scarf',category:'Scarves',collection:'2027',stock:2,price_cents:2000,active:true,pending:false},
    {code:'B',name:'Held item',category:'Test',collection:'2026',stock:0,price_cents:null,active:false,pending:true}];
  assert.deepEqual(productStatuses(products[1]),['inactive','pending','unpriced','out-of-stock']);
  assert.deepEqual(filterMerchandise(products,{status:'available'}).map(p=>p.code),['A']);
  assert.deepEqual(filterMerchandise(products,{query:'scarf',category:'Scarves',collection:'2027',status:'active'}).map(p=>p.code),['A']);
  assert.deepEqual(filterMerchandise(products,{status:'unpriced'}).map(p=>p.code),['B']);
  assert.equal(filterMerchandise(products,{category:'Test',collection:'2027'}).length,0);
});
test('administrator promotion hints use existing price, category and cost rules',()=>{
  assert.equal(approvedFlashPrice({price_cents:2000,category:'T-shirts'}),null);
  assert.equal(approvedFlashPrice({price_cents:2000,category:'Scarves'}),1600);
  const eligibility=promotionEligibility({price_cents:600,cost_cents:null,category:'Badges'});
  assert.equal(eligibility.mix,true);assert.equal(eligibility.gacha,true);assert.equal(eligibility.buy5,false);
});
test('history timestamps use Malaysian date and time across the UTC date boundary',()=>{
  const formatted=malaysiaTime('2026-01-01T16:00:00Z');
  assert.match(formatted,/02 Jan 2026/);assert.match(formatted,/00:00:00/);assert.match(formatted,/UTC\+8/);
});
test('administrator access stays locked until a server verification succeeds',async()=>{
  const calls=[],access=new AdminAccess({rpc:async(name,args)=>{calls.push({name,args});throw Error('Wrong admin PIN')},shopToken:()=> 'fictional-shop'});
  await assert.rejects(access.unlock('fictional-pin','Counter A'),/Wrong admin/);
  assert.equal(access.valid(),false);assert.throws(()=>access.auth(),/expired/);
  assert.equal(calls[0].args.p_token,'fictional-shop');
});
test('inactivity automatically locks access without a background keepalive',async()=>{
  let now=0,timer,locked=0;const calls=[];
  const access=new AdminAccess({shopToken:()=> 'fictional',now:()=>now,setTimer:callback=>{timer=callback;return 1},clearTimer:()=>{},onLock:()=>locked++,
    rpc:async name=>{calls.push(name);return {token:'fictional-admin',label:'Counter A',expires_at:new Date(900000).toISOString()}}});
  await access.unlock('fictional','Counter A');assert.equal(access.valid(),true);
  now=900001;timer();assert.equal(access.token,'');assert.equal(locked,1);assert.deepEqual(calls,['pos_admin_login']);
});
test('real administrator activity renews access and explicit lock revokes the server session',async()=>{
  let now=0;const calls=[];
  const access=new AdminAccess({shopToken:()=> 'shop',now:()=>now,setTimer:()=>1,clearTimer:()=>{},
    rpc:async name=>{calls.push(name);return name==='pos_admin_login'?{token:'admin',label:'Counter',expires_at:new Date(900000).toISOString()}:{expires_at:new Date(now+900000).toISOString()}}});
  await access.unlock('test','Counter');now=31000;await access.activity();assert.equal(access.serverExpiry,931000);
  await access.lock();assert.equal(access.valid(),false);assert.deepEqual(calls,['pos_admin_login','pos_admin_keepalive','pos_admin_logout']);
});
test('blank reasons and invalid codes or versions cannot create an unresolved administrator request',async()=>{
  for(const changes of [{p_reason:''},{p_reason:'   '},{p_code:''},{p_code:' PADDED '},{p_expected_version:null},{p_expected_version:0}]){
    const storage=new Storage();let calls=0;
    const operation=session({storage,send:async()=>{calls++}});
    await assert.rejects(operation.run({...request(),...changes}),/Invalid administrator request/);
    assert.equal(calls,0);assert.equal(operation.pending,null);assert.equal(storage.getItem('admin-test'),null);
  }
});

test('repeated save clicks send one administrator request',async()=>{
  let finish,calls=0;
  const operation=session({send:r=>{calls++;return new Promise(resolve=>{finish=()=>resolve(applied(r))})}});
  const first=operation.run(request());assert.equal((await operation.run(request())).kind,'busy');finish();
  assert.equal((await first).kind,'applied');assert.equal(calls,1);assert.equal(operation.pending,null);
});
test('administrator code edit retry after reload preserves its exact ID and request',async()=>{
  const storage=new Storage(),sent=[];let first=true;
  const send=async r=>{
    sent.push(r);
    if(first){first=false;throw Error('Lost response')}
    const result=applied(r);result.product.code=r.p_data.code;return result;
  };
  const original={...request(),p_action:'edit',p_data:{code:'NEW-CODE'}};
  assert.equal((await session({storage,send}).run(original)).kind,'uncertain');
  assert.equal((await session({storage,send}).run()).kind,'applied');assert.deepEqual(sent,[original,original]);
});
test('unknown history or malformed responses never discard administrator recovery data',async()=>{
  for(const response of [null,{}, {status:'applied'}, {status:'rejected'}]){
    const operation=session({send:async()=>response});await operation.run(request());
    assert.ok(operation.pending);assert.equal((await operation.reconcile()).kind,'uncertain');assert.ok(operation.pending);
  }
});
test('a server-journaled rejection confirms no adjustment, including after a lost response',async()=>{
  const original=request(),result={id:original.p_id,status:'rejected',code:'P0001',error:'Product changed on another device.'};
  const operation=session({send:async()=>{throw Error('Unreadable response')},check:async()=>result});
  await operation.run(original);assert.ok(operation.pending);assert.equal((await operation.reconcile()).kind,'rejected');assert.equal(operation.pending,null);
});
test('RPC carries a confirmed administrator rejection without changing cashier error handling',async()=>{
  const original=request(),result={id:original.p_id,status:'rejected',code:'P0001',error:'Insufficient stock for reduction'};
  const rpc=createRpc({supabaseUrl:'http://test.invalid',publishableKey:'fictional'},{fetchImpl:async()=>Response.json(result)});
  const operation=session({send:r=>rpc('pos_admin_mutate',r)});
  assert.equal((await operation.run(original)).kind,'rejected');assert.equal(operation.pending,null);
});
test('a journaled rejection returned by the status RPC resolves a lost response',async()=>{
  const original=request(),result={id:original.p_id,status:'rejected',code:'P0001',error:'Product changed on another device.'};
  const rpc=createRpc({supabaseUrl:'http://test.invalid',publishableKey:'fictional'},{fetchImpl:async()=>Response.json(result)});
  const operation=session({send:async()=>{throw Error('Lost response')},check:id=>rpc('pos_admin_request',{p_id:id})});
  await operation.run(original);assert.equal((await operation.reconcile()).kind,'rejected');assert.equal(operation.pending,null);
});
test('unavailable or damaged storage blocks all new administrator mutations',async()=>{
  const storage=new Storage();let calls=0;
  storage.setItem=()=>{throw Error('Full')};
  assert.equal((await session({storage,send:async()=>{calls++}}).run(request())).kind,'storage-error');
  assert.equal(calls,0);
  const damaged=new Storage();damaged.setItem('admin-test','{broken');
  assert.equal((await session({storage:damaged}).run(request())).kind,'storage-error');
  assert.equal(damaged.getItem('admin-test'),'{broken');
});
