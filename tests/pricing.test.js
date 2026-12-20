import test from 'node:test';import assert from 'node:assert/strict';import {options} from '../docs/pricing.js';
const l=(q,price=600,cat='Badges',extra={})=>({qty:q,price_cents:price,category:cat,...extra});
const d=(lines,id)=>options(lines).find(x=>x.id===id)?.discount||0;
test('mix & match uses all RM6 merchandise',()=>assert.equal(d([l(3),l(2,600,'Bags')],'mix'),300));
test('Mix & Match uses the best qualifying tier once',()=>{
  for(const [qty,total] of [[8,4500],[9,5100],[10,5000],[20,11000]]){
    assert.equal(qty*600-d([l(qty)],'mix'),total);
  }
});
test('scarf only',()=>{assert.equal(d([l(3,2000,'Scarves'),l(2,2000,'T-shirts')],'scarf'),1000)});
test('bulk strictly above RM250',()=>{assert.equal(d([l(25,1000)],'bulk'),0);assert.equal(d([l(42)],'bulk'),1260)});
test('flash floor and approved product',()=>{assert.equal(d([l(2,600,'Badges',{cost_cents:480,flash_price_cents:500})],'flash'),200);assert.equal(d([l(2,600,'Badges',{cost_cents:595,flash_price_cents:500})],'flash'),0)});
test('buy five free one same SKU with enabled flag',()=>{assert.equal(d([l(6,600,'Badges',{buy5_enabled:true,cost_cents:480})],'buy5'),600);assert.equal(d([l(3,600,'Badges',{buy5_enabled:true,cost_cents:480}),l(3,600,'Badges',{buy5_enabled:true,cost_cents:480})],'buy5'),0)});

test('buy five free one cannot be applied below cost or with missing cost',()=>{assert.equal(d([l(6,600,'Badges',{buy5_enabled:true,cost_cents:595})],'buy5'),0);assert.equal(d([l(6,600,'Badges',{buy5_enabled:true})],'buy5'),0)});
