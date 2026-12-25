import {money,promotionLabel} from './pricing.js?v=scarf-48';
import {appliedPromotions,itemBuyFreeLabel,nextDemoSaleNumber,saleCode,saleDate,saleTimeRange} from './sale-records.js?v=sales-time-calendar-day';
import {itemPhoto} from './item-photos.js?v=merchandise-photos';
import {createProductImages} from './product-images.js?v=reuse-item-codes';
import {PromotionSelection} from './promotions.js?v=scarf-48';
import {CheckoutSession,createRpc,RpcError} from './checkout.js?v=gacha-checkout-counts';
import {campDayFromDate,dateForCampDay,malaysiaDateValue} from './camp-day.js?v=order-date';
import {confirmAction} from './confirm-dialog.js?v=receipt-preview';
const $=id=>document.getElementById(id), esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const forceDemo=new URLSearchParams(location.search).get('demo')==='1';
const config=forceDemo?{}:window.POS_CONFIG||{}, online=Boolean(config.supabaseUrl&&config.publishableKey);
$('adminLink').href=online?'./admin.html':'./admin.html?demo=1';
if(forceDemo)$('gachaLink').href='./gacha.html?demo=1';
let token=online?sessionStorage.getItem('posToken')||'':'', products=[], sales=[], cart=new Map(), promotionSelection=new PromotionSelection(), busy=false, editProduct=null, checkoutMessage='';
let lastReceipt=null;
const demo=[
 {code:'DEMO-B01',name:'Sample badge',category:'Badges',collection:'Demo',price_cents:600,cost_cents:400,stock:120,opening_stock:120},
 {code:'DEMO-W01',name:'Sample wristband',category:'Wristbands',collection:'Demo',price_cents:600,cost_cents:200,stock:80,opening_stock:80},
 {code:'DEMO-S01',name:'Sample scarf',category:'Scarves',collection:'Demo',price_cents:2000,cost_cents:1200,stock:30,opening_stock:30},
 {code:'DEMO-F01',name:'Sample complete set',category:'Sets',collection:'Demo',price_cents:4000,cost_cents:2500,stock:10,opening_stock:10},
 {code:'DEMO-T01',name:'Sample tattoo sticker',category:'Tattoo stickers',collection:'Demo',price_cents:600,cost_cents:180,stock:200,opening_stock:200,buy5_enabled:true},
 {code:'DEMO-F02',name:'Sample empty folder',category:'Folders & posters',collection:'Demo',price_cents:500,cost_cents:200,stock:50,opening_stock:50}
];
const notice=(msg,error=false)=>{$('notice').textContent=msg;$('notice').className='notice'+(error?' error':'');};
function getDemoState(){return JSON.parse(sessionStorage.getItem('demoState')||'null')||{products:JSON.parse(sessionStorage.getItem('demoStock')||'null')||structuredClone(demo),sales:JSON.parse(sessionStorage.getItem('demoSales')||'[]')};}
function saveDemoState(state){sessionStorage.setItem('demoState',JSON.stringify(state));}
const rpc=createRpc(config);
const images=createProductImages(rpc,()=>token);
let flashCampaign=null;
const currentCampaign=()=>online?{
 mode:'off',...flashCampaign,
}:{
 mode:products.some(p=>p.active!==false&&!p.pending&&p.flash_price_cents>0&&p.flash_price_cents<p.price_cents)?'flash':'off',
 scarf_three_price_cents:4800,
};
let durableStorage;
try{durableStorage=localStorage}catch{durableStorage={getItem(){throw Error('Storage unavailable')},setItem(){throw Error('Storage unavailable')}}}
const checkoutSession=new CheckoutSession({storage:durableStorage,key:'posPendingSale:'+(online?config.supabaseUrl.replace(/\/$/,''):'demo'),
 legacyStorage:online?sessionStorage:undefined,
 send:request=>online?rpc(request.p_order_date?'pos_checkout_dated':'pos_checkout',{p_token:token,...request}):demoCheckout(request),
 history:()=>online?rpc('pos_sales',{p_token:token}):Promise.resolve(getDemoState().sales)});
function restorePending(){const saved=checkoutSession.pending;if(!saved)return;const r=saved.request;$('cashier').value=r.p_cashier;$('payment').value=r.p_payment;$('gacha').checked=r.p_promotion==='gacha';}

function syncOrderDate() {
 const pending=checkoutSession.pending?.request;
 const today=malaysiaDateValue();
 const field=$('orderDate');
 const date=pending?.p_order_date??dateForCampDay(pending?.p_day)??sessionStorage.getItem('orderDate:'+today)??today;
 field.disabled=busy||!!pending;
 if(field.disabled||document.activeElement!==field||!field.value)field.value=date;
 return date;
}
function lock(){sessionStorage.removeItem('posToken');token='';cart.clear();lastReceipt=null;$('viewReceipt').hidden=true;$('receiptDialog').close();$('receiptContent').replaceChildren();$('app').classList.add('hidden');$('gate').classList.remove('hidden');$('logout').classList.add('hidden');}
function showApp(){$('gate').classList.add('hidden');$('app').classList.remove('hidden');$('connection').textContent=online?'Shared database':'DEMO · not live';$('logout').classList.toggle('hidden',!online);}
const codesInCategory=(items,category)=>new Set(items.filter(item=>item.category===category).map(item=>item.code));
async function refreshStock(silent=false){
 const previousProducts=products;
 try{if(online)[products,flashCampaign]=await Promise.all([
  rpc('pos_stock',{p_token:token}),rpc('pos_flash_campaign',{p_token:token}),
 ]);else products=getDemoState().products;
 if(previousProducts.some(p=>!p.product_id)&&products.some(p=>p.product_id)&&cart.size&&!checkoutSession.pending){
  cart.clear();promotionSelection=new PromotionSelection();checkoutMessage='Stock codes were updated. Add the items to the order again.';
 }
 const f=$('category').value,y=$('year').value;
 const categories=[...new Set(products.map(p=>p.category))].sort();
 const categoryOptions='<option value="">All categories</option>'+categories.map(v=>'<option>'+esc(v)+'</option>').join('');
 $('category').innerHTML=categoryOptions;$('category').value=f;
 const historyFilter=$('historyCategory'),selectedCategory=historyFilter.value;
 if(historyFilter.options.length!==categories.length+1||categories.some((category,index)=>historyFilter.options[index+1].value!==category)){
  historyFilter.innerHTML=categoryOptions;
  historyFilter.value=categories.includes(selectedCategory)?selectedCategory:'';
 }
 $('year').innerHTML='<option value="">All collections</option>'+[...new Set(products.map(p=>p.collection))].sort().map(v=>'<option>'+esc(v)+'</option>').join('');$('year').value=y;
 drawCatalog();drawCart();drawInventory();if(!silent)notice('Stock refreshed.');
 if(selectedCategory){
  const previous=codesInCategory(previousProducts,selectedCategory),current=codesInCategory(products,selectedCategory);
  if(previous.size!==current.size||[...previous].some(code=>!current.has(code)))drawSales();
 }
 if(online){
  const previousCodes=new Map(previousProducts.map(p=>[p.product_id,p.code]));
  if(products.some(p=>p.product_id&&previousCodes.has(p.product_id)&&previousCodes.get(p.product_id)!==p.code))await loadSales();
 }
 }catch(e){if(/expired/i.test(e.message))lock();else notice(e.message,true);}
}
const productKey=p=>p.product_id??p.code;
function lines(){return [...cart].map(([key,qty])=>({...products.find(p=>productKey(p)===key),qty})).filter(p=>p.code);}
function eligiblePrize(p){return(p.price_cents===600&&['Badges','Tattoo stickers','Wristbands','Bags'].includes(p.category))||['Sets','Scarves'].includes(p.category)||
 (p.gacha_prize_tiers===2&&p.code.toUpperCase()==='10-F01'&&p.price_cents===8000)}
function photoMarkup({code,original_code,photo_revision:revision,product_id}, thumbnail=false){
 const url=itemPhoto(original_code??code);
 const className=thumbnail?'order-photo':'catalog-photo';
 if(!url&&!revision)return '<span class="'+className+' photo-missing" aria-hidden="true">'+(thumbnail?'—':'No photo')+'</span>';
 return '<img class="'+className+'"'+(url?' src="'+esc(url)+'"':'')+
  (revision?' data-photo-code="'+esc(code)+'" data-photo-revision="'+revision+'"'+(product_id?' data-photo-product-id="'+esc(product_id)+'"':''):'')+
  ' alt="" loading="'+(thumbnail?'eager':'lazy')+'" decoding="async">';
}
function drawCatalog(){
 const q=$('search').value.toLowerCase(),cat=$('category').value,year=$('year').value,g=$('gacha').checked;
 const available=products.filter(p=>p.active!==false&&!p.pending&&p.stock>0&&p.price_cents!=null);
 const list=available.filter(p=>(!cat||p.category===cat)&&(!year||p.collection===year)&&(!g||eligiblePrize(p))&&(p.code+' '+p.name).toLowerCase().includes(q));
 const count=list.length+' of '+available.length+' merchandise items';
 if($('catalogCount').textContent!==count)$('catalogCount').textContent=count;
 $('products').innerHTML=list.map(p=>'<button class="product" data-code="'+esc(p.code)+'" '+((cart.get(productKey(p))||0)>=p.stock?'disabled':'')+'>'+photoMarkup(p)+'<strong class="item-code">'+esc(p.code)+'</strong><span class="prod-bottom"><span>'+p.stock+' available</span><b>'+money(p.price_cents)+'</b></span></button>').join('')||'<div class="empty">No available merchandise matches.</div>';
 images.hydrate($('products'));
}
function pricing(){
 const saved=checkoutSession.pending;
 if(saved){const r=saved.request,s=saved.snapshot;
  const ls=s?.ls||r.p_items.map(item=>({code:item.code,name:item.code,qty:item.qty,price_cents:null}));
  return {...s,ls,count:ls.reduce((n,l)=>n+l.qty,0),sub:s?.sub??null,disc:s?.disc??null,total:r.p_expected_total,selected:r.p_promotion,opts:s?.opts||[{id:r.p_promotion,label:promotionLabel(r.p_promotion),discount:0}]};
 }
 return promotionSelection.quote(lines(),$('gacha').checked,currentCampaign());
}
function drawPromotionBreakdown(quote){
 const selected=quote.opts.find(option=>option.id===quote.selected);
 const applied=quote.disc>0&&selected ? selected.breakdown??[selected] : [];
 const list=$('promoBreakdown');
 list.innerHTML=applied.map(offer=>{
  const bundleText=offer.bundles?.map(({qty,count,price})=>
    (count>1?count+' × ':'')+qty+' for '+money(price)).join(' · ');
  return '<div><dt>'+esc(offer.label)+(bundleText?'<small>'+esc(bundleText)+'</small>':'')+
    '</dt><dd>−'+money(offer.discount)+'</dd></div>';
 }).join('');
 list.hidden=applied.length===0;
}
function drawCart(){const p=pricing(),pending=!!checkoutSession.pending,frozen=busy||pending;$('cartCount').textContent=p.count;
 $('viewReceipt').disabled=frozen;
 $('cartLines').innerHTML=p.ls.map(l=>'<div class="line"><div class="order-item">'+photoMarkup(l,true)+'<div><b>'+esc(l.code)+'</b>'+(l.price_cents==null?'':'<small>'+money(l.price_cents)+'</small>')+(l.price_cents==null?'':'<small>'+money(l.price_cents*l.qty)+'</small>')+'</div></div><div class="quantity"><button data-action="minus" data-code="'+esc(l.code)+'" '+(frozen?'disabled':'')+'>−</button><b>'+l.qty+'</b><button data-action="plus" data-code="'+esc(l.code)+'" '+(frozen||l.qty>=l.stock?'disabled':'')+'>+</button></div></div>').join('')||'<div class="empty">No items in this order.</div>';
 images.hydrate($('cartLines'));
 const automaticOption=!pending&&!$('gacha').checked;
 $('promo').innerHTML=(automaticOption?'<option value="auto">Use best eligible promotion</option>':'')+p.opts.map(option=>{
  const savings=option.discount>0?' · Save '+money(option.discount):'';
  const autoApplied=automaticOption&&p.automatic&&option.id===p.selected&&option.discount>0?' · Auto':'';
  return '<option value="'+option.id+'">'+esc(option.label)+savings+autoApplied+'</option>';
 }).join('');
 $('promo').value=p.selected;
 const campaign=currentCampaign();
 $('flashMode').hidden=pending||$('gacha').checked||!campaign||campaign.mode==='off';
 $('flashMode').textContent=campaign.mode==='buy5'
  ? 'Buy '+campaign.buy_quantity+' Free '+campaign.free_quantity+' active.'
  : 'Flash Sale active.';
 drawPromotionBreakdown(p);
 $('subtotal').textContent=p.sub==null?'Saved order':money(p.sub);$('discount').textContent=p.disc==null?'Saved order':money(p.disc);$('total').textContent=money(p.total);
 $('complete').disabled=busy||!!checkoutSession.storageError||(!pending&&(!p.count||p.ls.some(l=>l.active===false||l.pending||l.stock<l.qty||l.price_cents==null)));
 $('complete').textContent=pending?'Retry same transaction':'Complete sale';
 for(const id of ['promo','gacha','clear','cashier','payment','received'])$(id).disabled=frozen;
 syncOrderDate();
 $('checkPending').classList.toggle('hidden',!pending);$('checkPending').disabled=busy;
 const status=checkoutSession.storageError||(pending?(busy?'Keep this page open.':checkoutMessage||'Outcome not yet confirmed. Retry this same transaction; do not take payment again.')+' Transaction '+checkoutSession.pending.request.p_id+' · '+money(p.total):checkoutMessage);
 $('checkoutStatus').textContent=status;$('checkoutStatus').classList.toggle('hidden',!status);
 const raw=$('received').value, cash=$('payment').value==='Cash';$('cashLabel').classList.toggle('hidden',!cash);$('change').textContent=cash&&raw? (Number(raw)*100<p.total?'Cash received is insufficient.':'Change '+money(Math.round(Number(raw)*100)-p.total)):'';
}
function changeQty(code,d){if(busy||checkoutSession.pending)return;let p=products.find(x=>x.code===code);if(!p||(d>0&&(p.active===false||p.pending))||($('gacha').checked&&!eligiblePrize(p)))return;const key=productKey(p);let q=(cart.get(key)||0)+d;if(q>p.stock||q>2000)return;if(q<=0)cart.delete(key);else cart.set(key,q);checkoutMessage='';drawCart();drawCatalog();}
$('products').addEventListener('click',e=>{const b=e.target.closest('[data-code]');if(b)changeQty(b.dataset.code,1)});
$('cartLines').addEventListener('click',e=>{const b=e.target.closest('[data-action]');if(b)changeQty(b.dataset.code,b.dataset.action==='plus'?1:-1)});
for(const id of ['search','category','year'])$(id).addEventListener(id==='search'?'input':'change',drawCatalog);
$('promo').onchange=()=>{if(busy||checkoutSession.pending)return;promotionSelection.select($('promo').value,lines(),$('gacha').checked,currentCampaign());drawCart()};
function resetBasket(){
 cart.clear();promotionSelection=new PromotionSelection();checkoutMessage='';drawCart();drawCatalog();
}
$('clear').onclick=async()=>{
 if(busy||checkoutSession.pending)return;
 if(cart.size&&!await confirmAction({
  title:'Clear basket?',message:'Remove all items from this order.',
  confirmLabel:'Clear basket',cancelLabel:'Keep basket',destructive:true,
 }))return;
 if(!busy&&!checkoutSession.pending)resetBasket();
};
$('gacha').onchange=async()=>{
 const gacha=$('gacha'),nextMode=gacha.checked;
 gacha.checked=!nextMode;
 if(busy||checkoutSession.pending)return;
 if(cart.size&&!await confirmAction({
  title:nextMode?'Switch to Gacha mode?':'Switch to regular sale?',
  message:'Switching modes will clear the basket.',
  confirmLabel:'Switch mode',cancelLabel:'Keep current mode',destructive:true,
 }))return;
 if(busy||checkoutSession.pending)return;
 gacha.checked=nextMode;
 resetBasket();
};
$('payment').onchange=drawCart;$('received').oninput=drawCart;
$('cashier').value=sessionStorage.getItem('cashier')||'';
restorePending();
$('orderDate').onchange=()=>{
 if(busy||checkoutSession.pending)return;
 const key='orderDate:'+malaysiaDateValue(),value=$('orderDate').value;
 if(value)sessionStorage.setItem(key,value);
 else sessionStorage.removeItem(key);
 syncOrderDate();
};
$('cashier').oninput=()=>sessionStorage.setItem('cashier',$('cashier').value);
$('refresh').onclick=()=>refreshStock();
async function demoCheckout(data){
 const state=getDemoState(),existing=state.sales;
 const old=existing.find(s=>s.id===data.p_id);
 if(old){if(JSON.stringify(old.request_payload)!==JSON.stringify(data))throw Error('Transaction ID belongs to a different order.');return {id:old.id,total_cents:old.total_cents,status:old.status};}
 const stock=state.products;
 const ls=data.p_items.map(item=>({...stock.find(p=>p.code===item.code),qty:item.qty}));
 if(ls.some(l=>!l.code||l.pending||l.stock<l.qty))throw new RpcError('Unavailable stock: demo basket',{rejected:true});
 const p=pricing();
 for(const l of ls)stock.find(row=>row.code===l.code).stock-=l.qty;
 const sale={id:data.p_id,created_at:new Date().toISOString(),camp_day:data.p_day,order_date:data.p_order_date,sale_number:nextDemoSaleNumber(existing,data.p_day),cashier:data.p_cashier,payment:data.p_payment,promotion:data.p_promotion,subtotal_cents:p.sub,discount_cents:p.disc,total_cents:data.p_expected_total,status:'completed',request_payload:data,lines:ls.map(l=>({code:l.code,name:l.name,quantity:l.qty,price_cents:l.price_cents,cost_cents:l.cost_cents}))};
 saveDemoState({products:stock,sales:[sale,...existing]});
 return {id:data.p_id,total_cents:data.p_expected_total,status:'completed'};
}
function receiptMarkup({sale,request,snapshot,loading,preview=false}){
 const lines=sale.lines;
 const completed=sale.status==='completed';
 const date=sale.order_date??request.p_order_date??dateForCampDay(sale.camp_day??request.p_day);
 const tender=snapshot?.cash_received_cents;
 const payment=sale.payment??request.p_payment;
 const metadata=[
  ['Transaction',preview?null:saleCode(sale)],['Status',preview?null:completed?'Completed':'Cancelled'],
  ['Order date',date],['Recorded (Malaysia)',sale.created_at?saleDate(sale.created_at):null],
  ['Cashier / counter',sale.cashier??request.p_cashier],['Payment method',payment],
 ];
 const row=(label,value,total=false)=>'<div'+(total?' class="receipt-total"':'')+'><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>';
 const items=lines?'<ul class="receipt-items" aria-label="Merchandise">'+lines.map(line=>{
  const photo=snapshot?.ls?.find(p=>p.code===line.code)??products.find(p=>p.code===line.code)??line;
  return '<li><div class="order-item">'+photoMarkup(photo,true)+'<div><strong>'+esc(line.code)+'</strong><small>'+
   esc(line.name)+'</small><small>'+line.quantity+' × '+money(line.price_cents)+'</small></div></div>'+
   '<strong>'+money(line.quantity*line.price_cents)+'</strong></li>';
 }).join('')+'</ul>':'<p class="muted" role="status">'+(loading?'Loading receipt details…':'Item details are temporarily unavailable.')+'</p>';
 const promotion=sale.promotion??request.p_promotion;
 const amounts=[
  ['Subtotal',sale.subtotal_cents==null?null:money(sale.subtotal_cents)],
  ['Promotion',promotion&&promotion!=='none'?(preview?snapshot.opts.find(option=>option.id===promotion)?.label:appliedPromotions(promotion,sale).join(' · ')):null],
  [sale.discount_cents<0?'Adjustment':'Discount',sale.discount_cents==null?null:money(Math.abs(sale.discount_cents))],
  [preview?'Total payable':completed?'Total paid':'Original total',money(sale.total_cents),true],
 ];
 if((preview||completed)&&payment==='Cash'&&Number.isSafeInteger(tender)&&tender>=sale.total_cents){
  amounts.push(['Cash received',money(tender)],['Change',money(tender-sale.total_cents)]);
 }
 return '<dl class="receipt-meta">'+metadata.filter(([,value])=>value!=null).map(([label,value])=>row(label,value)).join('')+
  '</dl>'+items+'<dl class="receipt-amounts">'+amounts.filter(([,value])=>value!=null).map(([label,value,total])=>row(label,value,total)).join('')+'</dl>';
}
function drawReceipt(){
 $('receiptContent').innerHTML=receiptMarkup(lastReceipt);
 images.hydrate($('receiptContent'));
 $('retryReceipt').hidden=lastReceipt.loading||Array.isArray(lastReceipt.sale.lines);
}
async function refreshReceipt(){
 const receipt=lastReceipt;
 if(!receipt||receipt.loading)return;
 receipt.loading=true;
 drawReceipt();
 try{
  const records=await loadSales();
  const record=records?.find(sale=>sale.id===receipt.sale.id);
  if(record)receipt.sale=record;
 }finally{
  receipt.loading=false;
  if(lastReceipt===receipt)drawReceipt();
 }
}
$('viewReceipt').onclick=()=>{
 if(!lastReceipt)return;
 drawReceipt();$('receiptDialog').showModal();refreshReceipt();
};
$('retryReceipt').onclick=refreshReceipt;
async function handleCheckoutResult(result){
 if(result.kind==='confirmed'){
  checkoutMessage=(result.sale.status==='cancelled'?'Transaction confirmed cancelled. Stock restoration is recorded; handle any refund separately.':'Sale confirmed · '+result.sale.id.slice(0,8)+' · '+money(result.sale.total_cents))+(!result.cleared?' Saved recovery information still needs clearing.':'');
  if(result.cleared){cart.clear();promotionSelection=new PromotionSelection();$('received').value='';}
  const receipt={sale:result.sale,request:result.pending.request,snapshot:result.pending.snapshot};
  lastReceipt=receipt;
  $('viewReceipt').hidden=false;
  drawCart();
  const details=refreshReceipt();
  $('receiptDialog').showModal();
  await Promise.all([details,refreshStock(true)]);
  if(lastReceipt===receipt&&receipt.sale.sale_number)checkoutMessage=checkoutMessage.replace(result.sale.id.slice(0,8),saleCode(receipt.sale));
  return;
 }else if(result.kind==='rejected'){checkoutMessage='Sale not recorded: '+result.message;}
 else if(result.kind!=='busy'){checkoutMessage=(result.message||'Outcome not yet confirmed.')+' Do not take payment again. Retry or check this same transaction.';restorePending();}
 await refreshStock(true);
 await loadSales();
}
async function withCheckoutLock(action){
 if(navigator.locks)return navigator.locks.request('carnival-checkout:'+(online?config.supabaseUrl:'demo'),action);
 return action();
}
$('complete').onclick=async()=>{
 if(busy||checkoutSession.storageError)return;
 const pending=checkoutSession.pending,p=pricing(),cashier=$('cashier').value.trim(),payment=$('payment').value;
 const date=syncOrderDate();
 const cashReceived=payment==='Cash'&&$('received').value!==''?Math.round(Number($('received').value)*100):null;
 if(!pending&&(!p.count||!cashier)){notice('Enter a cashier/counter name and add merchandise.',true);return;}
 if(!pending&&p.ls.some(l=>l.active===false||l.pending||l.stock<l.qty||l.price_cents==null)){notice('Stock changed. Review the basket.',true);return;}
 if(!pending&&payment==='Cash'&&$('received').value&&Math.round(Number($('received').value)*100)<p.total){notice('Cash received is insufficient.',true);return;}
 if(!pending&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date.startsWith('0000-'))){
  notice('Choose a valid order date.',true);$('orderDate').focus();return;
 }
 if(!pending){
  const details=document.createElement('div');
  details.setAttribute('role','region');
  details.setAttribute('aria-label','Receipt preview');
  details.innerHTML=receiptMarkup({
   preview:true,
   sale:{lines:p.ls.map(line=>({...line,quantity:line.qty})),promotion:p.selected,
    subtotal_cents:p.sub,discount_cents:p.disc,total_cents:p.total},
   request:{p_order_date:date,p_cashier:cashier,p_payment:payment},
   snapshot:{...p,cash_received_cents:cashReceived},
  });
  images.hydrate(details);
  if(!await confirmAction({
   title:'Confirm payment',details,confirmLabel:'Complete sale',
  }))return;
  if(busy||checkoutSession.pending||checkoutSession.storageError)return;
  const current=pricing();
  const basketChanged=current.ls.length!==p.ls.length||current.ls.some((line,index)=>{
   const reviewed=p.ls[index];
   return line.code!==reviewed.code||line.product_id!==reviewed.product_id||line.qty!==reviewed.qty||line.price_cents!==reviewed.price_cents;
  });
  if(basketChanged||current.total!==p.total||current.selected!==p.selected||$('complete').disabled||syncOrderDate()!==date){
   notice('The order changed. Review the basket before completing the sale.',true);
   return;
  }
 }
 const input=pending?undefined:{request:{p_id:crypto.randomUUID(),p_day:campDayFromDate(date)??0,p_order_date:date,p_cashier:cashier,p_payment:payment,p_promotion:p.selected,p_items:p.ls.map(l=>({code:l.code,qty:l.qty,...(l.product_id?{product_id:l.product_id}:{})})).sort((a,b)=>a.code.localeCompare(b.code)),p_expected_total:p.total},snapshot:{...p,cash_received_cents:cashReceived}};
 busy=true;drawCart();
 try{await handleCheckoutResult(await withCheckoutLock(()=>checkoutSession.submit(input)));}
 catch(error){checkoutMessage=error.message+' Keep the pending order and retry the same transaction.';}
 finally{busy=false;drawCart();drawCatalog();}
};
$('checkPending').onclick=async()=>{if(busy||!checkoutSession.pending)return;busy=true;drawCart();try{await handleCheckoutResult(await withCheckoutLock(()=>checkoutSession.reconcile()));}catch(error){checkoutMessage=error.message}finally{busy=false;drawCart()}};
window.addEventListener('storage',event=>{if(event.key===checkoutSession.key&&!busy){try{checkoutSession.reload();restorePending();drawCart()}catch{checkoutSession.storageError='Saved checkout information is unreadable. Ask a supervisor to reconcile it.';drawCart()}}});
function drawInventory(){const q=$('inventorySearch').value.toLowerCase();
 $('stockRows').innerHTML=products.filter(p=>(p.code+' '+p.name).toLowerCase().includes(q)).map(p=>'<tr><td><div class="order-item">'+photoMarkup(p,true)+'<div><b>'+esc(p.code)+'</b><br><small>'+esc(p.name)+'</small></div></div></td><td>'+esc(p.category)+'</td><td>'+(p.price_cents==null?'Unconfirmed':money(p.price_cents))+'</td><td>'+p.opening_stock+'</td><td>'+p.stock+'</td><td><span class="status '+(p.active===false?'out':p.pending?'pending':p.stock===0?'out':'')+'">'+(p.active===false?'Inactive':p.pending?'Pending':p.stock===0?'Out of stock':'Available')+'</span><br><small>'+esc(p.pending?p.note:'')+'</small></td><td><button class="secondary" data-edit="'+esc(p.code)+'">Adjust</button></td></tr>').join('');
 images.hydrate($('stockRows'));
}
$('inventorySearch').oninput=drawInventory;
$('stockRows').onclick=e=>{const b=e.target.closest('[data-edit]');if(!b)return;editProduct=products.find(x=>x.code===b.dataset.edit);$('editName').textContent=editProduct.code+' · '+editProduct.name;$('editQty').value=editProduct.stock;$('editPrice').value=editProduct.price_cents==null?'':editProduct.price_cents/100;$('editCost').value=editProduct.cost_cents==null?'':editProduct.cost_cents/100;$('editFlash').value=editProduct.flash_price_cents==null?'':editProduct.flash_price_cents/100;$('editPending').checked=!!editProduct.pending;$('editBuy5').checked=!!editProduct.buy5_enabled;$('editReason').value='';$('adminPin').value='';$('editError').textContent='';$('editDialog').showModal()};
$('closeEdit').onclick=()=>$('editDialog').close();
$('editForm').onsubmit=async(e)=>{e.preventDefault();const cents=id=>$(id).value===''?null:Math.round(Number($(id).value)*100);const args={p_code:editProduct.code,p_stock:Number($('editQty').value),p_price:cents('editPrice'),p_cost:cents('editCost'),p_flash:cents('editFlash'),p_pending:$('editPending').checked,p_buy5:$('editBuy5').checked,p_reason:$('editReason').value,p_expected_stock:editProduct.stock};try{if(online){
 const id=editProduct.product_id;
 await rpc(id?'pos_adjust_identified':'pos_adjust',{p_token:token,p_admin:$('adminPin').value,...args,...(id?{p_product_id:id}:{})});
}else{Object.assign(editProduct,{stock:args.p_stock,price_cents:args.p_price,cost_cents:args.p_cost,flash_price_cents:args.p_flash,pending:args.p_pending,buy5_enabled:args.p_buy5});saveDemoState({products,sales:getDemoState().sales})}$('editDialog').close();await refreshStock(true);notice('Stock adjustment recorded.')}catch(err){$('editError').textContent=err.message}};
let salesRead=0,lastSalesRead=0;
async function loadSales(){
 const read=++salesRead,session=token;
 try{
  const latest=online?await rpc('pos_sales',{p_token:session}):getDemoState().sales;
  if(session!==token)return null;
  if(!Array.isArray(latest))throw Error('The sales response could not be read.');
  if(read>lastSalesRead){
   sales=latest;lastSalesRead=read;drawSales();drawReports();
  }
  return latest;
 }catch(error){
  if(session===token&&read>lastSalesRead)notice(error.message,true);
  return null;
 }
}
function drawSales(){
 const day=$('historyDay').value,payment=$('historyPayment').value,q=$('historySearch').value.toLowerCase();
 const status=$('historyStatus').value,time=$('historyTime').value;
 const category=$('historyCategory').value,categoryCodes=category?codesInCategory(products,category):null;
 const matching=sales.filter(s=>(!day||s.camp_day===Number(day))&&(!payment||s.payment===payment)&&
  (!status||s.status===status)&&(!time||saleTimeRange(s.created_at)===time)&&
  (!categoryCodes||s.lines.some(line=>categoryCodes.has(line.code)))&&
  (saleCode(s)+' '+s.id+' '+s.cashier+' '+(s.order_date??dateForCampDay(s.camp_day)??'')).toLowerCase().includes(q));
 const totals={completed:0,cancelled:0};
 for(const sale of matching)totals[sale.status]+=sale.total_cents;
 $('historyCompletedSummary').hidden=status==='cancelled';
 $('historyCancelledSummary').hidden=status==='completed';
 $('historyCompletedTotal').textContent=money(totals.completed);
 $('historyCancelledTotal').textContent=money(totals.cancelled);
 $('salesRows').innerHTML=matching.map(s=>'<div class="sale-card"><div class="section-heading"><div><b>'+esc(s.sale_number?saleCode(s):s.id.slice(0,8))+' · '+esc(s.camp_day?'Day '+s.camp_day:'Outside camp')+'</b><br><small>'+esc(s.cashier)+' · '+esc(s.payment)+' · '+esc(s.order_date??dateForCampDay(s.camp_day)??'')+' · Recorded '+esc(saleDate(s.created_at))+'</small></div><div><b>'+money(s.total_cents)+'</b><br><span class="status '+(s.status==='cancelled'?'out':'')+'">'+esc(s.status)+'</span></div></div><details><summary>Order details</summary><p>Promotion: '+esc(appliedPromotions(s.promotion,s).join(' · '))+' · Discount: '+money(s.discount_cents)+'</p>'+s.lines.map(l=>'<div class="top-line"><span>'+esc(l.code)+' · '+esc(l.name)+(itemBuyFreeLabel(s,l.code)?' · '+esc(itemBuyFreeLabel(s,l.code)):'')+'</span><b>×'+l.quantity+'</b></div>').join('')+(s.status==='completed'?'<button class="secondary cancel" data-cancel="'+esc(s.id)+'">Cancel sale (admin)</button>':'<p>Reason: '+esc(s.cancellation_reason)+'</p>')+'</details></div>').join('')||'<div class="empty">No transactions found.</div>'
}
for(const id of ['historyDay','historyPayment','historyStatus','historyTime','historyCategory'])$(id).onchange=drawSales;
$('historySearch').oninput=drawSales;
const cancelSaleDialog=$('cancelSaleDialog');
const cancelSaleForm=$('cancelSaleForm');
let saleToCancel,cancellingSale=false;
$('salesRows').onclick=e=>{
 const button=e.target.closest('[data-cancel]');
 if(!button||cancelSaleDialog.open)return;
 saleToCancel=sales.find(sale=>sale.id===button.dataset.cancel&&sale.status==='completed');
 if(!saleToCancel)return;
 cancelSaleForm.reset();
 $('cancelSaleError').textContent='';
 $('cancelSaleAmount').textContent=money(saleToCancel.total_cents);
 cancelSaleDialog.showModal();
};
$('keepSale').onclick=()=>cancelSaleDialog.close();
cancelSaleDialog.oncancel=e=>{if(cancellingSale)e.preventDefault()};
cancelSaleDialog.onclose=()=>{if(!cancelSaleDialog.open)cancelSaleForm.reset()};
cancelSaleForm.onsubmit=async e=>{
 e.preventDefault();
 if(cancellingSale||!saleToCancel)return;
 const reason=$('cancelSaleReason').value.trim();
 if(!reason){$('cancelSaleError').textContent='Enter a cancellation reason.';$('cancelSaleReason').focus();return;}
 const pin=$('cancelSalePin').value;
 $('cancelSalePin').value='';
 $('cancelSaleError').textContent='';
 cancellingSale=true;
 for(const field of cancelSaleForm.elements)field.disabled=true;
 try{
  if(online)await rpc('pos_cancel',{p_token:token,p_admin:pin,p_id:saleToCancel.id,p_reason:reason});
  else{
   const state=getDemoState();
   const sale=state.sales.find(record=>record.id===saleToCancel.id);
   if(sale.status==='completed'){
    sale.status='cancelled';sale.cancellation_reason=reason;
    for(const line of sale.lines)state.products.find(product=>product.code===line.code).stock+=line.quantity;
    saveDemoState(state);
   }
  }
  await refreshStock(true);await loadSales();
  cancelSaleDialog.close();
  notice('Sale cancelled; stock restored.');
 }catch(error){
  $('cancelSaleError').textContent=error.message;
 }finally{
  cancellingSale=false;
  for(const field of cancelSaleForm.elements)field.disabled=false;
  if(cancelSaleDialog.open)$('cancelSalePin').focus();
 }
};
function drawReports(){let completed=sales.filter(s=>s.status==='completed'),rev=completed.reduce((s,x)=>s+x.total_cents,0),discount=completed.reduce((s,x)=>s+x.discount_cents,0),units=completed.flatMap(s=>s.lines).reduce((s,l)=>s+l.quantity,0),remaining=products.reduce((s,p)=>s+(p.pending||p.active===false?0:p.stock),0),cost=products.reduce((s,p)=>s+(p.pending||p.cost_cents==null?0:p.opening_stock*p.cost_cents),0);$('metrics').innerHTML=[['Net revenue',money(rev)],['Transactions',completed.length],['Units sold',units],['Available stock',remaining],['Discounts',money(discount)],['Recorded opening cost only',money(cost)],['Revenue less partial recorded cost',money(rev-cost)],['Gacha sales',money(completed.filter(s=>s.promotion==='gacha').reduce((a,s)=>a+s.total_cents,0))]].map(([l,v])=>'<div class="metric"><small>'+esc(l)+'</small><strong>'+esc(v)+'</strong></div>').join('');
 let daily=[1,2,3,4].map(d=>completed.filter(s=>s.camp_day===d).reduce((n,s)=>n+s.total_cents,0)),max=Math.max(1,...daily);$('daily').innerHTML=daily.map((n,i)=>'<div class="bar-row"><span>Day '+(i+1)+'</span><div class="bar"><div style="width:'+(n/max*100)+'%"></div></div><b>'+money(n)+'</b></div>').join('');
 let counts={};for(let s of completed)for(let l of s.lines)counts[l.code]=(counts[l.code]||0)+l.quantity;$('topItems').innerHTML=Object.entries(counts).sort((a,b)=>b[1]-a[1]).slice(0,10).map(([c,n])=>'<div class="top-line"><span>'+esc(c)+'</span><b>'+n+' sold</b></div>').join('')||'<p class="muted">No sales yet.</p>';}
function csv(name,rows){const safe=v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'};const blob=new Blob(['\ufeff'+rows.map(r=>r.map(safe).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();URL.revokeObjectURL(a.href)}
$('stockCsv').onclick=()=>csv('carnival-stock.csv',[['Code','Item','Category','Opening','Available','Price RM','Pending'],...products.map(p=>[p.code,p.name,p.category,p.opening_stock,p.stock,p.price_cents==null?'':p.price_cents/100,p.pending])]);
$('salesCsv').onclick=async()=>{
 const button=$('salesCsv'),error=$('salesExportError');
 if(button.disabled)return;
 button.disabled=true;
 error.hidden=true;
 try{
  const latest=await loadSales();
  if(!latest)throw Error('Sales could not be refreshed.');
  csv('carnival-sales.csv',[
   ['Transaction','Time','Order date','Camp day','Cashier','Payment','Promotion','Promotion 2','Promotion 3','Status','Subtotal RM','Discount RM','Total RM','Item code','Item name','Qty','Unit price RM'],
   ...latest.flatMap(s=>{
    return s.lines.map((l,i)=>{
     const [first,second='',third='']=appliedPromotions(s.promotion,s,l.code);
     return [saleCode(s),saleDate(s.created_at),s.order_date??dateForCampDay(s.camp_day),s.camp_day||'',s.cashier,s.payment,first,second,third,s.status,
      i===0?s.subtotal_cents/100:'',i===0?s.discount_cents/100:'',i===0?s.total_cents/100:'',l.code,l.name,l.quantity,l.price_cents/100];
    });
   }),
  ]);
 }catch{
  error.hidden=false;
 }finally{
  button.disabled=false;
 }
};
document.querySelector('.tabs').onclick=async e=>{let b=e.target.closest('[data-tab]');if(!b)return;document.querySelectorAll('.tabs button').forEach(x=>x.classList.toggle('active',x===b));for(let id of ['checkout','inventory','sales','reports'])$(id).classList.toggle('hidden',id!==b.dataset.tab);if(b.dataset.tab==='sales'||b.dataset.tab==='reports')await loadSales();if(b.dataset.tab==='inventory')await refreshStock(true)};
$('refreshReports').onclick=async()=>{await refreshStock(true);await loadSales()};
$('loginForm').onsubmit=async e=>{e.preventDefault();try{const r=await rpc('pos_login',{p_pin:$('pin').value});token=r.token;sessionStorage.setItem('posToken',token);$('pin').value='';const open=new URLSearchParams(location.search).get('open');if(online&&(open==='gacha'||open==='gacha-door')){location.replace('./gacha.html'+(open==='gacha-door'?'?game=door':''));return;}showApp();await refreshStock(true);await loadSales()}catch(err){$('gateError').textContent=err.message}};
$('logout').onclick=async()=>{try{await rpc('pos_logout',{p_token:token})}finally{lock()}};
if(online&&!token)lock();else{showApp();await refreshStock(true);await loadSales();}
window.addEventListener('focus',syncOrderDate);
setInterval(()=>{syncOrderDate();if(online&&token&&!busy)refreshStock(true);},8000);
