import test from 'node:test';
import assert from 'node:assert/strict';
import {options} from '../docs/pricing.js';
import {PromotionSelection} from '../docs/promotions.js';
import {combinedBundleCases} from './fixtures/promotion-cases.js';

for(const fixture of combinedBundleCases)test(fixture.name,()=>{
  const {lines,promotion,discount}=fixture;
  const selection=new PromotionSelection();
  const gacha=promotion==='gacha';
  if(!gacha)assert.equal(options(lines).find(option=>option.id===promotion)?.discount||0,discount);
  const initial=selection.quote(lines,gacha);
  const greatest=Math.max(...initial.opts.map(option=>option.discount));
  assert.equal(initial.recommended.discount,greatest);
  if(discount===0&&promotion!=='none'&&!gacha){
    assert.ok(!initial.opts.some(option=>option.id===promotion));
    return;
  }
  const chosen=selection.select(promotion,lines,gacha);
  const subtotal=lines.reduce((sum,item)=>sum+item.price_cents*item.qty,0);
  assert.equal(chosen.disc,discount);
  assert.equal(chosen.total,subtotal-discount);
  assert.equal(chosen.selected,promotion);
  if(gacha)assert.deepEqual(chosen.opts.map(option=>option.id),['gacha']);
  else{
    const none=selection.select('none',lines);
    assert.equal(none.total,subtotal);
    assert.equal(none.disc,0);
  }
});
