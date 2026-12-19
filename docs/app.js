import {money,options} from './pricing.js';
const $=id=>document.getElementById(id), esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const config=window.POS_CONFIG||{}, online=Boolean(config.supabaseUrl&&config.publishableKey);
let token=sessionStorage.getItem('posToken')||'', products=[], sales=[], cart=new Map(), promotion='none', auto=true, busy=false, editProduct=null, pendingSale=JSON.parse(sessionStorage.getItem('pendingSale')||'null');
const demo=[
 {code:'DEMO-B01',name:'Sample badge',category:'Badges',collection:'Demo',price_cents:600,cost_cents:400,stock:120,opening_stock:120},
 {code:'DEMO-W01',name:'Sample wristband',category:'Wristbands',collection:'Demo',price_cents:600,cost_cents:200,stock:80,opening_stock:80},
 {code:'DEMO-S01',name:'Sample scarf',category:'Scarves',collection:'Demo',price_cents:2000,cost_cents:1200,stock:30,opening_stock:30},
 {code:'DEMO-F01',name:'Sample complete set',category:'Sets',collection:'Demo',price_cents:4000,cost_cents:2500,stock:10,opening_stock:10},
 {code:'DEMO-T01',name:'Sample tattoo sticker',category:'Tattoo stickers',collection:'Demo',price_cents:600,cost_cents:180,stock:200,opening_stock:200,buy5_enabled:true,flash_price_cents:500},
 {code:'DEMO-F02',name:'Sample empty folder',category:'Folders & posters',collection:'Demo',price_cents:500,cost_cents:200,stock:50,opening_stock:50}
];
const notice=(msg,error=false)=>{$('notice').textContent=msg;$('notice').className='notice'+(error?' error':'');};
const rpc=async(name,args={})=>{
 const res=await fetch(config.supabaseUrl.replace(/\/$/,'')+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:config.publishableKey,'Content-Type':'application/json'},body:JSON.stringify(args)});
 let out;try{out=await res.json()}catch{throw new Error('Database returned an unexpected response.')}
 if(!res.ok||out?.error){const e=new Error(out?.error||out?.message||'Database request failed');if(res.status>=500)e.uncertain=true;throw e;}
 return out;
};
function lock(){sessionStorage.removeItem('posToken');token='';cart.clear();$('app').classList.add('hidden');$('gate').classList.remove('hidden');$('logout').classList.add('hidden');}
function showApp(){$('gate').classList.add('hidden');$('app').classList.remove('hidden');$('connection').textContent=online?'Shared database':'DEMO · not live';$('logout').classList.toggle('hidden',!online);}
async function refreshStock(silent=false){
 try{if(online)products=await rpc('pos_stock',{p_token:token});else products=JSON.parse(sessionStorage.getItem('demoStock')||'null')||structuredClone(demo);
 const f=$('category').value,y=$('year').value;$('category').innerHTML='<option value="">All categories</option>'+[...new Set(products.map(p=>p.category))].sort().map(v=>'<option>'+esc(v)+'</option>').join('');$('category').value=f;
 $('year').innerHTML='<option value="">All collections</option>'+[...new Set(products.map(p=>p.collection))].sort().map(v=>'<option>'+esc(v)+'</option>').join('');$('year').value=y;
 drawCatalog();drawCart();drawInventory();if(!silent)notice('Stock refreshed.');
 }catch(e){if(/expired/i.test(e.message))lock();else notice(e.message,true);}
}
function lines(){return [...cart].map(([code,qty])=>({...products.find(p=>p.code===code),qty})).filter(p=>p.code);}
function eligiblePrize(p){return(p.price_cents===600&&['Badges','Tattoo stickers','Wristbands','Bags'].includes(p.category))||['Sets','Scarves'].includes(p.category)}
function drawCatalog(){
 const q=$('search').value.toLowerCase(),cat=$('category').value,year=$('year').value,g=$('gacha').checked;
 const list=products.filter(p=>!p.pending&&p.stock>0&&p.price_cents!=null&&(!cat||p.category===cat)&&(!year||p.collection===year)&&(!g||eligiblePrize(p))&&(p.code+' '+p.name).toLowerCase().includes(q));
 $('products').innerHTML=list.map(p=>'<button class="product" data-code="'+esc(p.code)+'" '+((cart.get(p.code)||0)>=p.stock?'disabled':'')+'><span class="prod-code">'+esc(p.code)+'</span><span class="prod-title">'+esc(p.name)+'</span><span class="prod-bottom"><span>'+p.stock+' available</span><b>'+money(p.price_cents)+'</b></span></button>').join('')||'<div class="empty">No available merchandise matches.</div>';
}
function pricing(){const ls=lines(),sub=ls.reduce((s,l)=>s+l.price_cents*l.qty,0),count=ls.reduce((s,l)=>s+l.qty,0),opts=options(ls);
 if($('gacha').checked)return {ls,sub,count,opts:[{id:'gacha',label:'Gacha · RM5 per roll',discount:sub-count*500}],disc:sub-count*500,total:count*500,selected:'gacha'};
 if(auto||!opts.some(x=>x.id===promotion)){promotion=[...opts].sort((a,b)=>b.discount-a.discount)[0].id;}
 const discount=opts.find(x=>x.id===promotion)?.discount||0;return {ls,sub,count,opts,disc:discount,total:sub-discount,selected:promotion};
}
function drawCart(){const p=pricing();$('cartCount').textContent=p.count;
 $('cartLines').innerHTML=p.ls.map(l=>'<div class="line"><div><b>'+esc(l.name)+'</b><small>'+esc(l.code)+' · '+money(l.price_cents)+'</small><small>'+money(l.price_cents*l.qty)+'</small></div><div class="quantity"><button data-action="minus" data-code="'+esc(l.code)+'" '+(busy?'disabled':'')+'>−</button><b>'+l.qty+'</b><button data-action="plus" data-code="'+esc(l.code)+'" '+(busy||l.qty>=l.stock?'disabled':'')+'>+</button></div></div>').join('')||'<div class="empty">No items in this order.</div>';
 $('promo').innerHTML=p.opts.map(o=>'<option value="'+o.id+'">'+esc(o.label)+(o.discount>0?' · Save '+money(o.discount):'')+'</option>').join('');$('promo').value=p.selected;
 $('subtotal').textContent=money(p.sub);$('discount').textContent=money(p.disc);$('total').textContent=money(p.total);
 $('complete').disabled=busy||(!pendingSale&&(!p.count||p.ls.some(l=>l.pending||l.stock<l.qty||l.price_cents==null)));$('complete').textContent=pendingSale?'Retry / check pending sale':'Complete sale';for(const id of ['promo','gacha','clear','day','cashier','payment','received'])$(id).disabled=busy||!!pendingSale;
 const raw=$('received').value, cash=$('payment').value==='Cash';$('cashLabel').classList.toggle('hidden',!cash);$('change').textContent=cash&&raw? (Number(raw)*100<p.total?'Cash received is insufficient.':'Change '+money(Math.round(Number(raw)*100)-p.total)):'';
}
function changeQty(code,d){if(busy||pendingSale)return;let p=products.find(x=>x.code===code);if(!p||p.pending||($('gacha').checked&&!eligiblePrize(p)))return;let q=(cart.get(code)||0)+d;if(q>p.stock||q>2000)return;if(q<=0)cart.delete(code);else cart.set(code,q);auto=true;drawCart();drawCatalog();}
$('products').addEventListener('click',e=>{const b=e.target.closest('[data-code]');if(b)changeQty(b.dataset.code,1)});
$('cartLines').addEventListener('click',e=>{const b=e.target.closest('[data-action]');if(b)changeQty(b.dataset.code,b.dataset.action==='plus'?1:-1)});
for(const id of ['search','category','year'])$(id).addEventListener(id==='search'?'input':'change',drawCatalog);
$('promo').onchange=()=>{promotion=$('promo').value;auto=false;drawCart()};
$('clear').onclick=()=>{if(busy||pendingSale)return;if(cart.size&&!confirm('Clear current basket?'))return;cart.clear();auto=true;drawCart();drawCatalog()};
$('gacha').onchange=()=>{if(cart.size&& !confirm('Changing sale mode clears the basket. Continue?')){$('gacha').checked=!$('gacha').checked;return;}cart.clear();auto=true;drawCatalog();drawCart();if($('gacha').checked)notice('Record actual awarded prizes only. One roll is RM5. Probabilities: badge 68.5%, tattoo 10%, wristband 10%, bag 10%, scarf 1%, set 0.5%.');};
$('payment').onchange=drawCart;$('received').oninput=drawCart;
$('day').value=sessionStorage.getItem('campDay')||'1';$('cashier').value=sessionStorage.getItem('cashier')||'';
$('day').onchange=()=>sessionStorage.setItem('campDay',$('day').value);$('cashier').oninput=()=>sessionStorage.setItem('cashier',$('cashier').value);
$('refresh').onclick=()=>refreshStock();
$('complete').onclick=async()=>{
 if(busy)return;const p=pricing(),cashier=$('cashier').value.trim(),payment=$('payment').value;
 if(!pendingSale&&(!p.count||!cashier)){notice('Enter a cashier/counter name and add merchandise.',true);return;}
 if(!pendingSale&&payment==='Cash'&&$('received').value&&Math.round(Number($('received').value)*100)<p.total){notice('Cash received is insufficient.',true);return;}
 const data=pendingSale||{p_id:crypto.randomUUID(),p_day:Number($('day').value),p_cashier:cashier,p_payment:payment,p_promotion:p.selected,p_items:p.ls.map(l=>({code:l.code,qty:l.qty})).sort((a,b)=>a.code.localeCompare(b.code)),p_expected_total:p.total};
 if(!pendingSale&&!confirm('Confirm '+payment+' payment of '+money(p.total)+'?'))return;
 busy=true;pendingSale=data;if(online)sessionStorage.setItem('pendingSale',JSON.stringify(data));drawCart();
 try{
 let result;
 if(online)result=await rpc('pos_checkout',{p_token:token,...data});
 else {for(const l of p.ls){const row=products.find(x=>x.code===l.code);if(row.stock<l.qty)throw Error('Stock unavailable');row.stock-=l.qty;}sales=[{id:data.p_id,created_at:new Date().toISOString(),camp_day:data.p_day,cashier,payment,promotion:p.selected,subtotal_cents:p.sub,discount_cents:p.disc,total_cents:p.total,status:'completed',lines:p.ls.map(l=>({code:l.code,name:l.name,quantity:l.qty,price_cents:l.price_cents,cost_cents:l.cost_cents}))},...sales];sessionStorage.setItem('demoSales',JSON.stringify(sales));sessionStorage.setItem('demoStock',JSON.stringify(products));result={id:data.p_id,total_cents:p.total};}
 cart.clear();pendingSale=null;sessionStorage.removeItem('pendingSale');auto=true;$('received').value='';notice('Sale recorded · '+result.id.slice(0,8)+' · '+money(result.total_cents));await refreshStock(true);await loadSales();
 }catch(e){if(e instanceof TypeError||e.uncertain){notice('Connection interrupted. Retry Complete sale to check the same transaction ID. Do not charge again.',true);}else{pendingSale=null;sessionStorage.removeItem('pendingSale');notice(e.message,true);await refreshStock(true);}}
 finally{busy=false;drawCart();}
};
function drawInventory(){const q=$('inventorySearch').value.toLowerCase();
 $('stockRows').innerHTML=products.filter(p=>(p.code+' '+p.name).toLowerCase().includes(q)).map(p=>'<tr><td><b>'+esc(p.code)+'</b><br><small>'+esc(p.name)+'</small></td><td>'+esc(p.category)+'</td><td>'+(p.price_cents==null?'Unconfirmed':money(p.price_cents))+'</td><td>'+p.opening_stock+'</td><td>'+p.stock+'</td><td><span class="status '+(p.pending?'pending':p.stock===0?'out':'')+'">'+(p.pending?'Pending':p.stock===0?'Out of stock':'Available')+'</span><br><small>'+esc(p.pending?p.note:'')+'</small></td><td><button class="secondary" data-edit="'+esc(p.code)+'">Adjust</button></td></tr>').join('');
}
$('inventorySearch').oninput=drawInventory;
$('stockRows').onclick=e=>{const b=e.target.closest('[data-edit]');if(!b)return;editProduct=products.find(x=>x.code===b.dataset.edit);$('editName').textContent=editProduct.code+' · '+editProduct.name;$('editQty').value=editProduct.stock;$('editPrice').value=editProduct.price_cents==null?'':editProduct.price_cents/100;$('editCost').value=editProduct.cost_cents==null?'':editProduct.cost_cents/100;$('editFlash').value=editProduct.flash_price_cents==null?'':editProduct.flash_price_cents/100;$('editPending').checked=!!editProduct.pending;$('editBuy5').checked=!!editProduct.buy5_enabled;$('editReason').value='';$('adminPin').value='';$('editError').textContent='';$('editDialog').showModal()};
$('closeEdit').onclick=()=>$('editDialog').close();
$('editForm').onsubmit=async(e)=>{e.preventDefault();const cents=id=>$(id).value===''?null:Math.round(Number($(id).value)*100);const args={p_code:editProduct.code,p_stock:Number($('editQty').value),p_price:cents('editPrice'),p_cost:cents('editCost'),p_flash:cents('editFlash'),p_pending:$('editPending').checked,p_buy5:$('editBuy5').checked,p_reason:$('editReason').value,p_expected_stock:editProduct.stock};try{if(online)await rpc('pos_adjust',{p_token:token,p_admin:$('adminPin').value,...args});else{Object.assign(editProduct,{stock:args.p_stock,price_cents:args.p_price,cost_cents:args.p_cost,flash_price_cents:args.p_flash,pending:args.p_pending,buy5_enabled:args.p_buy5});sessionStorage.setItem('demoStock',JSON.stringify(products))}$('editDialog').close();await refreshStock(true);notice('Stock adjustment recorded.')}catch(err){$('editError').textContent=err.message}};
async function loadSales(){try{sales=online?await rpc('pos_sales',{p_token:token}):JSON.parse(sessionStorage.getItem('demoSales')||'[]');drawSales();drawReports();}catch(e){notice(e.message,true)}}
function drawSales(){let d=$('historyDay').value,q=$('historySearch').value.toLowerCase();$('salesRows').innerHTML=sales.filter(s=>(!d||s.camp_day===Number(d))&&(s.id+' '+s.cashier).toLowerCase().includes(q)).map(s=>'<div class="sale-card"><div class="section-heading"><div><b>'+esc(s.id.slice(0,8))+' · Day '+s.camp_day+'</b><br><small>'+esc(s.cashier)+' · '+esc(s.payment)+' · '+esc(new Date(s.created_at).toLocaleString('en-MY',{timeZone:'Asia/Kuala_Lumpur'}))+'</small></div><div><b>'+money(s.total_cents)+'</b><br><span class="status '+(s.status==='cancelled'?'out':'')+'">'+esc(s.status)+'</span></div></div><details><summary>Order details</summary><p>Promotion: '+esc(s.promotion)+' · Discount: '+money(s.discount_cents)+'</p>'+s.lines.map(l=>'<div class="top-line"><span>'+esc(l.code)+' · '+esc(l.name)+'</span><b>×'+l.quantity+'</b></div>').join('')+(s.status==='completed'?'<button class="secondary cancel" data-cancel="'+esc(s.id)+'">Cancel sale (admin)</button>':'<p>Reason: '+esc(s.cancellation_reason)+'</p>')+'</details></div>').join('')||'<div class="empty">No transactions found.</div>'}
$('historyDay').onchange=drawSales;$('historySearch').oninput=drawSales;
$('salesRows').onclick=async e=>{const b=e.target.closest('[data-cancel]');if(!b)return;const reason=prompt('Cancellation reason (refund payment separately):');if(!reason)return;const pin=prompt('Shared admin PIN:');if(!pin)return;try{if(online)await rpc('pos_cancel',{p_token:token,p_admin:pin,p_id:b.dataset.cancel,p_reason:reason});else{let s=sales.find(x=>x.id===b.dataset.cancel);if(s.status==='completed'){s.status='cancelled';s.cancellation_reason=reason;for(let l of s.lines)products.find(p=>p.code===l.code).stock+=l.quantity;}sessionStorage.setItem('demoStock',JSON.stringify(products));sessionStorage.setItem('demoSales',JSON.stringify(sales))}await refreshStock(true);await loadSales();notice('Sale cancelled; stock restored.')}catch(err){notice(err.message,true)}};
function drawReports(){let completed=sales.filter(s=>s.status==='completed'),rev=completed.reduce((s,x)=>s+x.total_cents,0),discount=completed.reduce((s,x)=>s+x.discount_cents,0),units=completed.flatMap(s=>s.lines).reduce((s,l)=>s+l.quantity,0),remaining=products.reduce((s,p)=>s+(p.pending?0:p.stock),0),cost=products.reduce((s,p)=>s+(p.pending||p.cost_cents==null?0:p.opening_stock*p.cost_cents),0);$('metrics').innerHTML=[['Net revenue',money(rev)],['Transactions',completed.length],['Units sold',units],['Available stock',remaining],['Discounts',money(discount)],['Recorded opening cost only',money(cost)],['Revenue less partial recorded cost',money(rev-cost)],['Gacha sales',money(completed.filter(s=>s.promotion==='gacha').reduce((a,s)=>a+s.total_cents,0))]].map(([l,v])=>'<div class="metric"><small>'+esc(l)+'</small><strong>'+esc(v)+'</strong></div>').join('');
 let daily=[1,2,3,4].map(d=>completed.filter(s=>s.camp_day===d).reduce((n,s)=>n+s.total_cents,0)),max=Math.max(1,...daily);$('daily').innerHTML=daily.map((n,i)=>'<div class="bar-row"><span>Day '+(i+1)+'</span><div class="bar"><div style="width:'+(n/max*100)+'%"></div></div><b>'+money(n)+'</b></div>').join('');
 let counts={};for(let s of completed)for(let l of s.lines)counts[l.code]=(counts[l.code]||0)+l.quantity;$('topItems').innerHTML=Object.entries(counts).sort((a,b)=>b[1]-a[1]).slice(0,10).map(([c,n])=>'<div class="top-line"><span>'+esc(c)+'</span><b>'+n+' sold</b></div>').join('')||'<p class="muted">No sales yet.</p>';}
function csv(name,rows){const safe=v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'};const blob=new Blob(['\ufeff'+rows.map(r=>r.map(safe).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();URL.revokeObjectURL(a.href)}
$('stockCsv').onclick=()=>csv('carnival-stock.csv',[['Code','Item','Category','Opening','Available','Price RM','Pending'],...products.map(p=>[p.code,p.name,p.category,p.opening_stock,p.stock,p.price_cents==null?'':p.price_cents/100,p.pending])]);
$('salesCsv').onclick=()=>csv('carnival-sales.csv',[['Transaction','Time','Camp day','Cashier','Payment','Promotion','Status','Subtotal RM','Discount RM','Total RM','Item code','Item name','Qty','Unit price RM'],...sales.flatMap(s=>s.lines.map((l,i)=>[s.id,s.created_at,s.camp_day,s.cashier,s.payment,s.promotion,s.status,i===0?s.subtotal_cents/100:'',i===0?s.discount_cents/100:'',i===0?s.total_cents/100:'',l.code,l.name,l.quantity,l.price_cents/100]))]);
document.querySelector('.tabs').onclick=async e=>{let b=e.target.closest('[data-tab]');if(!b)return;document.querySelectorAll('.tabs button').forEach(x=>x.classList.toggle('active',x===b));for(let id of ['checkout','inventory','sales','reports'])$(id).classList.toggle('hidden',id!==b.dataset.tab);if(b.dataset.tab==='sales'||b.dataset.tab==='reports')await loadSales();if(b.dataset.tab==='inventory')await refreshStock(true)};
$('refreshReports').onclick=async()=>{await refreshStock(true);await loadSales()};
$('loginForm').onsubmit=async e=>{e.preventDefault();try{const r=await rpc('pos_login',{p_pin:$('pin').value});token=r.token;sessionStorage.setItem('posToken',token);$('pin').value='';showApp();await refreshStock(true);await loadSales()}catch(err){$('gateError').textContent=err.message}};
$('logout').onclick=async()=>{try{await rpc('pos_logout',{p_token:token})}finally{lock()}};
if(online&&!token)lock();else{showApp();await refreshStock(true);await loadSales();if(pendingSale)notice('An earlier checkout may have been recorded. Use Retry / check pending sale; do not charge again.',true);}
setInterval(()=>{if(online&&token&&!busy)refreshStock(true);},8000);
