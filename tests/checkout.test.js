import test from 'node:test';
import assert from 'node:assert/strict';
import {CheckoutSession,createRpc,RpcError} from '../docs/checkout.js';

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, value); }
  removeItem(key) { this.values.delete(key); }
}
const request = () => ({p_id:crypto.randomUUID(), p_day:1, p_cashier:'Fictional Counter A', p_payment:'Cash', p_promotion:'none', p_items:[{code:'TEST-ONLY',qty:1}], p_expected_total:600});
const sale = r => ({id:r.p_id,total_cents:r.p_expected_total,status:'completed'});
const config = {supabaseUrl:'http://test.invalid',publishableKey:'fictional-key'};
const session = (overrides = {}) => new CheckoutSession({storage:new MemoryStorage(),key:'test',send:async r=>sale(r),history:async()=>[],...overrides});

test('repeated clicks share one in-flight checkout', async () => {
  let finish, calls=0;
  const checkout = session({send:r=>{calls++;return new Promise(resolve=>{finish=()=>resolve(sale(r))})}});
  const first = checkout.submit({request:request()});
  assert.equal((await checkout.submit({request:request()})).kind, 'busy');
  assert.equal(calls, 1);
  finish();
  assert.equal((await first).kind, 'confirmed');
  assert.equal(checkout.pending, null);
});

test('a lost response after commit retries the exact same ID and payload after reload', async () => {
  const storage = new MemoryStorage(), recorded = new Map(), sent=[];
  let first = true;
  const send = async r => {
    sent.push(r);
    if (!recorded.has(r.p_id)) recorded.set(r.p_id,sale(r));
    if (first) {first=false;throw new RpcError('Lost response');}
    return recorded.get(r.p_id);
  };
  const original=request();
  const checkout=session({storage,send});
  assert.equal((await checkout.submit({request:original,snapshot:{total:600}})).kind,'uncertain');
  const reloaded=session({storage,send});
  assert.equal(reloaded.pending.request.p_id,original.p_id);
  assert.equal((await reloaded.submit()).kind,'confirmed');
  assert.equal(recorded.size,1);
  assert.deepEqual(sent,[original,original]);
  assert.equal(storage.getItem('test'),null);
});

for (const [label,response] of [
  ['unreadable success',()=>new Response('<html>proxy</html>',{status:200})],
  ['empty success',()=>new Response('',{status:200})],
  ['null success',()=>Response.json(null)],
  ['unreadable server failure',()=>new Response('proxy error',{status:502})],
  ['readable server failure',()=>Response.json({message:'retry later'},{status:503})],
]) test(label+' retains pending checkout information', async () => {
  const send=createRpc(config,{fetchImpl:async()=>response()});
  const checkout=session({send:r=>send('pos_checkout',r)}), original=request();
  assert.equal((await checkout.submit({request:original})).kind,'uncertain');
  assert.deepEqual(checkout.pending.request,original);
});

test('a timed-out request stays pending', async () => {
  const rpc=createRpc(config,{timeoutMs:5,fetchImpl:(_url,{signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Timeout','AbortError'))))});
  const checkout=session({send:r=>rpc('pos_checkout',r)});
  assert.equal((await checkout.submit({request:request()})).kind,'uncertain');
  assert.ok(checkout.pending);
});

test('mismatched ID, total or status never confirms an order', async () => {
  for (const change of [{id:crypto.randomUUID()},{total_cents:1},{status:'unknown'},{status:undefined}]) {
    const checkout=session({send:async r=>({...sale(r),...change})});
    assert.equal((await checkout.submit({request:request()})).kind,'uncertain');
    assert.ok(checkout.pending);
  }
});

test('known first-attempt SQL rejection confirms no sale and unlocks the basket', async () => {
  const rpc=createRpc(config,{fetchImpl:async()=>Response.json({code:'P0001',message:'Unavailable stock: TEST-ONLY'},{status:400})});
  const checkout=session({send:r=>rpc('pos_checkout',r)});
  assert.equal((await checkout.submit({request:request()})).kind,'rejected');
  assert.equal(checkout.pending,null);
});

test('a rejected retry cannot erase an earlier uncertain outcome', async () => {
  let first=true;
  const checkout=session({send:async()=>{if(first){first=false;throw Error('Lost response')}throw new RpcError('Unavailable stock: TEST-ONLY',{rejected:true})}});
  const original=request();
  await checkout.submit({request:original});
  assert.equal((await checkout.submit()).kind,'uncertain');
  assert.equal(checkout.pending.request.p_id,original.p_id);
});

test('history absence and history errors cannot prove a pending sale failed', async () => {
  for (const history of [async()=>[],async()=>{throw Error('Offline')},async()=>null]) {
    const checkout=session({history,send:async()=>{throw Error('Offline')}});
    await checkout.submit({request:request()});
    assert.equal((await checkout.reconcile()).kind,'uncertain');
    assert.ok(checkout.pending);
  }
});

test('history can confirm completion or cancellation without resubmitting payment', async () => {
  for (const status of ['completed','cancelled']) {
    const original=request();let calls=0;
    const checkout=session({send:async()=>{calls++;throw Error('Offline')},history:async()=>[{...sale(original),status}]});
    await checkout.submit({request:original});
    const result=await checkout.reconcile();
    assert.equal(result.kind,'confirmed');
    assert.equal(result.sale.status,status);
    assert.equal(checkout.pending,null);
    assert.equal(calls,1);
  }
});

test('unavailable browser storage prevents any checkout request', async () => {
  const storage=new MemoryStorage();let calls=0;
  storage.setItem=()=>{throw Error('Full')};
  const checkout=session({storage,send:async r=>{calls++;return sale(r)}});
  assert.equal((await checkout.submit({request:request()})).kind,'storage-error');
  assert.equal(calls,0);
});

test('unreadable saved data blocks new transactions without discarding the data', async () => {
  const storage=new MemoryStorage();storage.setItem('test','{broken');let calls=0;
  const checkout=session({storage,send:async r=>{calls++;return sale(r)}});
  assert.equal((await checkout.submit({request:request()})).kind,'storage-error');
  assert.equal(storage.getItem('test'),'{broken');
  assert.equal(calls,0);
});

test('legacy session pending checkout is migrated without changing its request ID', () => {
  const storage=new MemoryStorage(),legacyStorage=new MemoryStorage(),original=request();
  legacyStorage.setItem('pendingSale',JSON.stringify(original));
  const checkout=session({storage,legacyStorage});
  assert.deepEqual(checkout.pending.request,original);
  assert.equal(checkout.pending.attempted,true);
  assert.equal(legacyStorage.getItem('pendingSale'),null);
  assert.ok(storage.getItem('test'));
});

test('another tab must resolve the saved checkout before starting its own order', async () => {
  const storage=new MemoryStorage();let calls=0;
  const first=session({storage,send:async()=>{throw Error('Offline')}});
  const second=session({storage,send:async r=>{calls++;return sale(r)}});
  const original=request();await first.submit({request:original});
  assert.equal((await second.submit({request:request()})).kind,'pending');
  assert.equal(second.pending.request.p_id,original.p_id);
  assert.equal(calls,0);
});

test('failure to clear recovery data blocks a new order after confirmed completion', async () => {
  const storage=new MemoryStorage();storage.removeItem=()=>{throw Error('Unavailable')};
  const checkout=session({storage});
  const result=await checkout.submit({request:request()});
  assert.equal(result.kind,'confirmed');
  assert.equal(result.cleared,false);
  assert.ok(checkout.pending);
  assert.ok(checkout.storageError);
});

test('a recovered request is treated as previously attempted even without its attempt flag', async () => {
  const storage=new MemoryStorage(),original=request();
  storage.setItem('test',JSON.stringify({version:1,request:original}));
  const checkout=session({storage,send:async()=>{throw new RpcError('Unavailable stock: TEST-ONLY',{rejected:true})}});
  assert.equal((await checkout.submit()).kind,'uncertain');
  assert.equal(checkout.pending.request.p_id,original.p_id);
});
