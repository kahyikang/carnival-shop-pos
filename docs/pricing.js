export const money = cents => 'RM'+(cents/100).toFixed(2);
const labels={
  none:'No promotion', mix:'Mix & Match', scarf:'Scarf bundle',
  mix_scarf:'Mix & Match + Scarf bundle', bulk:'Bulk Purchase',
  flash:'Flash sale', buy5:'Buy 5 Free 1 (same code)', gacha:'Gacha',
};
export const promotionLabel = id => Object.hasOwn(labels,id) ? labels[id] : id;

function bundleOffer(id, units, unitPrice, tiers) {
  const best = Array(units+1).fill(0);
  const chosen = Array(units+1).fill(null);
  for(let i=1;i<=units;i++){
    best[i]=best[i-1];
    for(const tier of tiers){
      const [qty,saving]=tier;
      if(i>=qty && best[i-qty]+saving>best[i]){
        best[i]=best[i-qty]+saving;
        chosen[i]=tier;
      }
    }
  }
  const counts=new Map();
  for(let i=units;i>0;){
    const tier=chosen[i];
    if(tier)counts.set(tier,(counts.get(tier)||0)+1);
    i-=tier?.[0]??1;
  }
  const bundles=tiers.filter(tier=>counts.has(tier)).map(tier=>{
    const [qty,saving]=tier;
    return {qty,count:counts.get(tier),price:qty*unitPrice-saving};
  });
  return {label:promotionLabel(id),discount:best[units],bundles};
}
export function hasFlashPrice(product) {
  return product.active!==false&&!product.pending&&product.flash_price_cents!=null&&
    product.cost_cents!=null&&product.flash_price_cents>=product.cost_cents&&product.flash_price_cents<product.price_cents;
}

export function buyFreeEligible(product, buy=5, free=1) {
  return product.price_cents!=null&&product.cost_cents!=null&&product.price_cents*buy>=product.cost_cents*(buy+free);
}

export function options(lines, campaign = false) {
  const mode=campaign?.mode;
  const buy=campaign?.buy_quantity??5,free=campaign?.free_quantity??1;
  const flashPrice=line=>mode?line.flash_price_cents>0&&line.flash_price_cents<line.price_cents:hasFlashPrice(line);
  const bundleLines=lines.filter(line=>!(mode==='flash'&&flashPrice(line)||mode==='buy5'&&line.buy5_enabled));
  const mix=bundleLines.filter(l=>l.price_cents===600).reduce((s,l)=>s+l.qty,0);
  const mixOffer=bundleOffer('mix',mix,600,[[10,1000],[5,300],[3,100]]);
  const scarf=bundleLines.filter(l=>l.category==='Scarves'&&l.price_cents===2000).reduce((s,l)=>s+l.qty,0);
  const scarfThreePrice=campaign?.scarf_three_price_cents??5000;
  const scarfOffer=bundleOffer('scarf',scarf,2000,[[3,6000-scarfThreePrice],[2,500]]);
  const flashLines=lines.filter(flashPrice).map(line=>({
    label:'Flash sale · '+line.code,discount:(line.price_cents-line.flash_price_cents)*line.qty,
  }));
  const flash=flashLines.reduce((sum,line)=>sum+line.discount,0);
  const buyFreeLines=lines.filter(line=>line.buy5_enabled&&(mode||buyFreeEligible(line,buy,free))).map(line=>{
    const buyQty=line.buy_quantity??buy,freeQty=line.free_quantity??free;
    return {label:'Buy '+buyQty+' Free '+freeQty+' · '+line.code,
      discount:Math.floor(line.qty/(buyQty+freeQty))*freeQty*line.price_cents};
  }).filter(offer=>offer.discount>0);
  const buy5=buyFreeLines.reduce((sum,offer)=>sum+offer.discount,0);
  const all=[
    {id:'none',label:promotionLabel('none'),discount:0},
    {id:'mix',label:mixOffer.label,discount:mixOffer.discount,breakdown:[mixOffer]},
    {id:'scarf',label:scarfOffer.label,discount:scarfOffer.discount,breakdown:[scarfOffer]},
    {id:'mix_scarf',label:promotionLabel('mix_scarf'),
      discount:mixOffer.discount>0&&scarfOffer.discount>0?mixOffer.discount+scarfOffer.discount:0,
      breakdown:[mixOffer,scarfOffer]},
    {id:'flash',label:promotionLabel('flash'),discount:flash,breakdown:flashLines},
    {id:'buy5',label:mode?'Buy X Free Y':'Buy '+buy+' Free '+free+' (same code)',discount:buy5,breakdown:buyFreeLines},
  ];
  const bundles=all.slice(1,4).filter(option=>option.discount>0);
  if(mode){
    const special=all.find(option=>option.id===mode&&option.discount>0);
    const combined=special?bundles.map(bundle=>({
      id:special.id+'_'+bundle.id,label:special.label+' + '+bundle.label,
      discount:special.discount+bundle.discount,
      breakdown:[...(special.breakdown??[special]),...bundle.breakdown],
    })):[];
    return [all[0],...bundles,...(special?[special]:[]),...combined];
  }
  return all.filter(option=>option.id==='none'||(option.discount>0&&
    !(campaign&&['mix','scarf','mix_scarf'].includes(option.id))));
}
