import {promotionLabel} from './pricing.js?v=promotion-breakdown';

const saleDateFormat=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});

export const saleDate = timestamp => saleDateFormat.format(new Date(timestamp));
export function saleTimeRange(timestamp){
  const hour=Number(saleDateFormat.formatToParts(new Date(timestamp)).find(part=>part.type==='hour').value);
  if(hour<6||hour>=19)return 'night';
  return hour<13?'morning':'afternoon';
}
export const saleCode = sale => Number.isInteger(sale.sale_number)&&sale.sale_number>0
  ? 'CS-'+String(sale.camp_day).padStart(2,'0')+'-'+String(sale.sale_number).padStart(3,'0')
  : sale.id;

export function itemBuyFreeLabel(sale,code){
  const rule=sale?.item_buy_free?.[code];
  return rule?'Buy '+rule.buy+' Free '+rule.free:'';
}

export function appliedPromotions(id,sale,code){
  for(const special of ['flash','buy5']){
    if(id.startsWith(special+'_')){
      return [...appliedPromotions(special,sale,code),...appliedPromotions(id.slice(special.length+1),sale)];
    }
  }
  if(id==='mix_scarf')return [promotionLabel('mix'),promotionLabel('scarf')];
  if(id==='buy5'&&sale?.item_buy_free){
    const label=code&&itemBuyFreeLabel(sale,code);
    if(label)return [label];
    const labels=new Set(Object.keys(sale.item_buy_free).map(item=>itemBuyFreeLabel(sale,item)));
    return [labels.size===1?[...labels][0]:'Buy X Free Y'];
  }
  if(id==='buy5'&&sale?.promotion_buy_quantity&&sale?.promotion_free_quantity){
    return ['Buy '+sale.promotion_buy_quantity+' Free '+sale.promotion_free_quantity];
  }
  return [promotionLabel(id)];
}

export function nextDemoSaleNumber(sales, day){
  return 1+sales.reduce((last,sale)=>sale.camp_day===day?Math.max(last,sale.sale_number||0):last,0);
}
