import {promotionLabel} from './pricing.js?v=promotion-breakdown';

const saleDateFormat=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});

export const saleDate = timestamp => saleDateFormat.format(new Date(timestamp));
export const saleCode = sale => Number.isInteger(sale.sale_number)&&sale.sale_number>0
  ? 'CS-'+String(sale.camp_day).padStart(2,'0')+'-'+String(sale.sale_number).padStart(3,'0')
  : sale.id;

export function appliedPromotions(id,sale){
  for(const special of ['flash','buy5']){
    if(id.startsWith(special+'_')){
      return [...appliedPromotions(special,sale),...appliedPromotions(id.slice(special.length+1),sale)];
    }
  }
  if(id==='mix_scarf')return [promotionLabel('mix'),promotionLabel('scarf')];
  if(id==='buy5'&&sale?.promotion_buy_quantity&&sale?.promotion_free_quantity){
    return ['Buy '+sale.promotion_buy_quantity+' Free '+sale.promotion_free_quantity];
  }
  return [promotionLabel(id)];
}

export function nextDemoSaleNumber(sales, day){
  return 1+sales.reduce((last,sale)=>sale.camp_day===day?Math.max(last,sale.sale_number||0):last,0);
}
