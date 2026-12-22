import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPrizePool, demoProducts, drawPrize, missingPrizes, prizeCategory, prizeForTicket, prizes, randomBelow} from '../docs/gacha-pool.js';
import {createReel} from '../docs/gacha-reel.js';

test('the reel lands on the selected prize and varies consecutive presentations',()=>{
  const pool=buildPrizePool(demoProducts);
  const winner=pool.get('grand')[0],items=[...pool.values()].flat();
  const first=createReel(items,winner,()=>0);
  const second=createReel(items,winner,()=>0,first.cards.map(item=>item.code));
  for(const {cards,stop} of [first,second]){
    assert.equal(cards[stop],winner);
    assert.equal(cards.filter(item=>item.code===winner.code).length,1);
  }
  assert.notEqual(first.cards[3].code,second.cards[3].code);
});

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

test('all sets with a confirmed price are grand prizes and respect stock holds', () => {
  const [grand,scarf,badge]=demoProducts;
  for(const changes of [{stock:0},{active:false},{pending:true},{price_cents:null},{price_cents:800}]){
    assert.equal(prizeCategory({...badge,...changes}),null);
  }
  for(const changes of [{stock:0},{active:false},{pending:true},{price_cents:null},{price_cents:0}]){
    assert.equal(prizeCategory({...grand,...changes}),null);
  }
  assert.equal(prizeCategory({...grand,code:'FICTIONAL-FOLDER-SET',price_cents:2500}),'grand');
  assert.equal(prizeCategory({...grand,category:'Folders & posters'}),null);
  const renamed={...grand,code:'RENAMED-SET',original_code:grand.code};
  assert.equal(prizeCategory({...renamed,price_cents:4000}),'grand');
  assert.equal(buildPrizePool([renamed]).get('grand')[0].original_code,grand.code);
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
