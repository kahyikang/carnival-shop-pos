import test from 'node:test';
import assert from 'node:assert/strict';
import {PromotionSelection} from '../docs/promotions.js';

const badge = qty => ({code:'TEST-BADGE', category:'Badges', price_cents:600, qty});
const scarf = qty => ({code:'TEST-SCARF', category:'Scarves', price_cents:2000, qty});

test('largest eligible saving is selected immediately in automatic mode', () => {
  const selection = new PromotionSelection();
  const lines = [badge(5), scarf(3)];
  const quote = selection.quote(lines);
  assert.equal(quote.recommended.id, 'mix_scarf');
  assert.equal(quote.selected, 'mix_scarf');
  assert.equal(quote.disc, 1300);
  assert.equal(quote.total, quote.sub - 1300);
  assert.equal(quote.automatic, true);
});

test('a manual choice stays selected while eligible, even if another saves more', () => {
  const selection = new PromotionSelection();
  selection.select('mix', [badge(5), scarf(3)]);
  const quote = selection.quote([badge(5), scarf(4)]);
  assert.equal(quote.selected, 'mix');
  assert.equal(quote.recommended.id, 'mix_scarf');
  assert.equal(quote.disc, 300);
  assert.equal(quote.automatic, false);
});

test('cart changes update the selected discount immediately', () => {
  const selection = new PromotionSelection();
  selection.select('mix', [badge(5)]);
  const quote = selection.quote([badge(10)]);
  assert.equal(quote.selected, 'mix');
  assert.equal(quote.disc, 1000);
  assert.equal(quote.total, 5000);
  assert.equal(quote.automatic, false);
});

test('automatic mode follows the greatest saving as the basket changes', () => {
  const selection = new PromotionSelection();
  assert.equal(selection.quote([badge(5)]).selected, 'mix');
  const quote = selection.quote([badge(5), scarf(3)]);
  assert.equal(quote.selected, 'mix_scarf');
  assert.equal(quote.disc, 1300);
  assert.equal(quote.automatic, true);
});

test('manual no promotion stays selected as the cart changes', () => {
  const selection = new PromotionSelection();
  selection.select('none', [badge(5)]);
  const quote = selection.quote([badge(10), scarf(3)]);
  assert.equal(quote.selected, 'none');
  assert.equal(quote.disc, 0);
  assert.equal(quote.total, quote.sub);
});

test('an ineligible manual promotion falls back to the best eligible option', () => {
  const selection = new PromotionSelection();
  selection.select('mix', [badge(5), scarf(3)]);
  const quote = selection.quote([badge(2), scarf(3)]);
  assert.equal(quote.selected, 'scarf');
  assert.equal(quote.disc, 1000);
  assert.equal(quote.automatic, true);
});

test('selecting a single bundle replaces the combined discount', () => {
  const selection = new PromotionSelection();
  const lines = [badge(5), scarf(3)];
  selection.quote(lines);
  const quote = selection.select('mix', lines);
  assert.equal(quote.disc, 300);
  assert.equal(quote.total, quote.sub - 300);
  assert.throws(() => selection.select('bulk', lines), /no longer eligible/);
});

test('cashier can return from manual selection to automatic recommendations', () => {
  const selection = new PromotionSelection();
  const lines = [badge(5), scarf(3)];
  selection.select('none', lines);
  assert.equal(selection.select('auto', lines).selected, 'mix_scarf');
  assert.equal(selection.manual, false);
});

test('stock refresh preserves manual selection and recalculates its discount', () => {
  const selection = new PromotionSelection();
  const lines = [{...badge(2), cost_cents:400, flash_price_cents:500}];
  selection.select('flash', lines);
  assert.equal(selection.quote(structuredClone(lines)).selected, 'flash');
  const quote = selection.quote([{...lines[0], qty:3}]);
  assert.equal(quote.selected, 'flash');
  assert.equal(quote.disc, 300);
});

test('gacha pricing applies immediately and cannot stack another promotion', () => {
  const selection = new PromotionSelection();
  const quote = selection.quote([badge(5)], true);
  assert.deepEqual(quote.opts.map(option => option.id), ['gacha']);
  assert.equal(quote.total, 2500);
  assert.equal(quote.disc, 500);
});

test('automatic pricing compares the combined bundles with separate special offers', () => {
  const selection = new PromotionSelection();
  const quote = selection.quote([
    {...badge(5),cost_cents:400,flash_price_cents:500},
    {...scarf(2),cost_cents:1200,flash_price_cents:1600},
  ]);
  assert.equal(quote.opts.find(option => option.id==='mix_scarf').discount,800);
  assert.equal(quote.selected,'flash');
  assert.equal(quote.disc,1300);
});

test('campaign offers and bundles combine across separate item codes',()=>{
  const selection=new PromotionSelection();
  const campaign={mode:'buy5',buy_quantity:3,free_quantity:2};
  const lines=[
    {...badge(11),buy5_enabled:true,cost_cents:300,flash_price_cents:500},
    {...badge(4),code:'OTHER',buy5_enabled:true,cost_cents:300},
    {...badge(5),code:'COST',buy5_enabled:true,cost_cents:400},
    scarf(2),
  ];
  const quote=selection.quote(lines,false,campaign);
  assert.equal(quote.selected,'buy5_scarf');
  assert.equal(quote.disc,4100);
  assert.ok(!quote.opts.some(option=>option.id==='mix'));
  assert.equal(selection.quote(lines,false,{...campaign,mode:'flash'}).selected,'flash_mix_scarf');
  assert.equal(selection.quote(lines,false,{...campaign,mode:'off'}).selected,'mix_scarf');
});

test('one basket can use different buy and free quantities for two item codes',()=>{
  const selection=new PromotionSelection();
  const quote=selection.quote([
    {...badge(5),buy5_enabled:true,buy_quantity:3,free_quantity:2},
    {...badge(4),code:'SECOND',buy5_enabled:true,buy_quantity:1,free_quantity:1},
    {...badge(3),code:'REGULAR'},
  ],false,{mode:'buy5',buy_quantity:5,free_quantity:1});
  assert.equal(quote.selected,'buy5_mix');
  assert.equal(quote.total,4700);
  assert.deepEqual(quote.opts.find(option=>option.id===quote.selected).breakdown.map(offer=>offer.label),
    ['Buy 3 Free 2 · TEST-BADGE','Buy 1 Free 1 · SECOND','Mix & Match']);
});
