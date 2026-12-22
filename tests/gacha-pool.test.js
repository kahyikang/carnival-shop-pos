import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPrizePool, demoProducts, drawPrize, missingPrizes, prizeCategory, prizeForTicket, prizes, randomBelow} from '../docs/gacha-pool.js';

test('each ticket boundary and exact prize distribution', () => {
  const bounds = [[0,49,'grand'],[50,149,'scarf'],[150,6999,'badge'],
    [7000,7999,'tattoo'],[8000,8999,'wristband'],[9000,9999,'bag']];
  for (const [first,last,id] of bounds) {
    assert.equal(prizeForTicket(first).id,id);
    assert.equal(prizeForTicket(last).id,id);
  }
  assert.throws(()=>prizeForTicket(10000),RangeError);
  const counts = Object.fromEntries(prizes.map(({id})=>[id,0]));
  for (let i=0;i<10000;i++) counts[prizeForTicket(i).id]++;
  assert.deepEqual(Object.values(counts),prizes.map(({weight})=>weight));
});

test('large sample uses the same category odds across different stock levels', () => {
  const pool=buildPrizePool(demoProducts.map((product,index)=>({...product,stock:10**index})));
  const counts=Object.fromEntries(prizes.map(({id})=>[id,0]));
  for(let i=0;i<60000;i++) counts[drawPrize(pool).category]++;
  for(const {id,weight} of prizes){
    const probability=weight/10000;
    const expected=60000*probability;
    assert.ok(Math.abs(counts[id]-expected)<8*Math.sqrt(expected*(1-probability)),id);
  }
  assert.ok(randomBelow(1)===0);
});

test('eligible ordinary items, approved sets and scarves respect the stock holds', () => {
  const [grand,scarf,badge]=demoProducts;
  for(const changes of [{stock:0},{active:false},{pending:true},{price_cents:null},{price_cents:800}]){
    assert.equal(prizeCategory({...badge,...changes}),null);
  }
  for(const code of ['2019-B03 SET','2019-B04 SET','2018-F02a','2018-F02b']){
    assert.equal(prizeCategory({...grand,code}),'grand');
    assert.equal(prizeCategory({...grand,code,pending:true}),null);
    assert.equal(prizeCategory({...grand,code,category:'Badges',price_cents:600}),null);
  }
  assert.equal(prizeCategory({...grand,code:'2016-P01 SET'}),null);
  const renamed={...grand,code:'RENAMED-SET',original_code:grand.code};
  assert.equal(prizeCategory(renamed),'grand');
  assert.equal(prizeCategory({...renamed,price_cents:4000}),null);
  assert.equal(buildPrizePool([renamed]).get('grand')[0].original_code,grand.code);
  assert.equal(prizeCategory({...grand,price_cents:4000}),null);
  assert.equal(prizeCategory(scarf),'scarf');
  assert.equal(prizeCategory({...badge,name:'Button badge or brooch'}),'badge');
});

test('category is selected once, then one product uniformly within that pool', () => {
  const pool=buildPrizePool(demoProducts);
  const calls=[];
  const result=drawPrize(pool,limit=>{calls.push(limit);return calls.length===1?150:1;});
  assert.deepEqual(calls,[10000,2]);
  assert.equal(result.code,'DEMO-B02');
  pool.set('scarf',[]);
  assert.deepEqual(missingPrizes(pool),['Scarf']);
  assert.throws(()=>drawPrize(pool,()=>assert.fail('Must not draw with an empty pool')),/every prize/i);
});
