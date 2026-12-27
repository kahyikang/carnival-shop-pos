import {itemPhoto} from './item-photos.js?v=merchandise-photos';
import {createProductImages,encodeProductImage,jpegUrl} from './product-images.js?v=reuse-item-codes';
import {money} from './pricing.js?v=custom-flash';
import {createRpc} from './checkout.js';
import {AdminAccess,AdminOperation,filterMerchandise,productStatuses,inputCents,malaysiaTime} from './admin-core.js?v=delete-unused-merchandise';
import {confirmAction} from './confirm-dialog.js?v=1';
import {bindGachaAdmin} from './admin-gacha.js?v=gacha-checkout-counts';
import {activeStockWorkbook,purchaseFormWorkbook,downloadExcel} from './admin-exports.js?v=purchase-form-style';
const $=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const forceDemo=new URLSearchParams(location.search).get('demo')==='1';
const config=forceDemo?{}:window.POS_CONFIG||{},online=!!(config.supabaseUrl&&config.publishableKey),rpc=createRpc(config);
let shopToken=sessionStorage.getItem('posToken')||'',products=[],busy=false,editing=null,stockTarget=null,historyCode=null,historyOffset=0,historyBusy=false;
let flashCampaign={mode:'off',buy_quantity:5,free_quantity:1,version:0};
const images=createProductImages(rpc,()=>shopToken);
const identify=product=>product?.product_id?{product_id:product.product_id}:{};
function productPhoto(product) {
  const url=itemPhoto(product.original_code??product.code);
  return url||product.photo_revision ? '<img class="admin-photo"'+(url?' src="'+esc(url)+'"':'')+
    (product.photo_revision?' data-photo-code="'+esc(product.code)+'" data-photo-revision="'+product.photo_revision+'"'+
      (product.product_id?' data-photo-product-id="'+esc(product.product_id)+'"':''):'')+' alt="" loading="lazy">'
    : '<span class="admin-photo photo-missing">No photo</span>';
}
const actionNames={create:'Created',edit:'Edited',add_stock:'Added stock',reduce_stock:'Reduced stock',set_active:'Availability changed',delete:'Deleted',legacy_adjustment:'Earlier adjustment',sale:'Sale',cancellation:'Cancellation'};
const statusNames={active:'Active',inactive:'Inactive',pending:'Pending',unpriced:'Unpriced','out-of-stock':'Out of stock'};
function notice(message,error=false){$('adminNotice').textContent=message;$('adminNotice').className='admin-notice'+(error?' error':'');}
function closeDialogs(){for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();}
const access=new AdminAccess({rpc,shopToken:()=>shopToken,onLock:message=>{products=[];closeDialogs();renderAccess();notice(message);}});
let storage;try{storage=localStorage}catch{storage={getItem(){throw Error('Storage unavailable')}}}
const operation=new AdminOperation({storage,key:'posAdminPending:'+(config.supabaseUrl?.replace(/\/$/,'')||'demo'),
  send:request=>rpc('pos_admin_mutate',{...access.auth(),...request}),
  check:id=>rpc('pos_admin_request',{...access.auth(),p_id:id})});
const frozen=()=>busy||!!operation.pending||!!operation.storageError;
const promotionSelection=new Set();

function renderAccess(){
  const unlocked=access.valid();
  $('shopGate').classList.toggle('hidden',!online||!!shopToken);
  $('adminGate').classList.toggle('hidden',!online||!shopToken||unlocked);
  $('adminApp').classList.toggle('hidden',!unlocked);
  $('lockAdmin').classList.toggle('hidden',!unlocked);
  $('adminIdentity').textContent=unlocked?access.label+' · locks after 15 minutes of inactivity':'';
}
function handleError(error){
  if(/Shop access expired/i.test(error.message)){shopToken='';sessionStorage.removeItem('posToken');access.lock({remote:false,message:error.message});renderAccess();}
  else if(/Administrator access expired/i.test(error.message))access.lock({remote:false,message:error.message});
  else notice(/pos_admin_.*(schema cache|does not exist)|could not find.*pos_admin_/i.test(error.message)?'Administrator functions are unavailable. Install the approved migration before using this page.':error.message,true);
}
function populateOptions(id,values,label){
  const selected=$(id).value;$(id).innerHTML='<option value="">'+label+'</option>'+values.map(value=>'<option value="'+esc(value)+'">'+esc(value)+'</option>').join('');$(id).value=values.includes(selected)?selected:'';
}
function renderPending(message=''){
  const pending=operation.pending;
  $('adminPending').classList.toggle('hidden',!pending&&!operation.storageError);
  $('adminPendingText').textContent=operation.storageError||(pending?(message||'Outcome not yet confirmed. Retry or check this same change; do not submit a new adjustment.')+' '+pending.request.p_code+' · '+pending.request.p_action+' · Request '+pending.request.p_id:'');
  $('retryAdmin').disabled=busy||!pending||!!operation.storageError||!access.valid();
  $('checkAdmin').disabled=busy||!pending||!access.valid();
  $('newProduct').disabled=frozen();$('saveProduct').disabled=frozen();$('saveStock').disabled=frozen();
  $('openPromotions').disabled=frozen();
}
function merchandiseActions(product){
  const actions={edit:'Edit',set_active:product.active===false?'Activate':'Deactivate',history:'History'};
  if(product.can_delete===true)actions.delete='Delete';
  return Object.entries(actions).map(([action,label])=>'<button type="button" class="'+(action==='delete'?'danger':'secondary')+
    '" data-action="'+action+'" data-code="'+esc(product.code)+'" '+(action!=='history'&&frozen()?'disabled':'')+'>'+label+'</button>').join('');
}
function drawProducts(){
  const filtered=filterMerchandise(products,{query:$('adminSearch').value,category:$('filterCategory').value,collection:$('filterCollection').value,status:$('filterStatus').value});
  $('productCount').textContent=filtered.length+' of '+products.length+' merchandise items';
  $('adminProducts').innerHTML=filtered.map(product=>'<article class="merch-card" data-product="'+esc(product.code)+'">'+productPhoto(product)+'<h2>'+esc(product.code)+'</h2><div class="status-list">'+productStatuses(product).map(status=>'<span class="admin-status '+status+'">'+statusNames[status]+'</span>').join('')+'</div><div class="merch-details"><div><span>Selling price</span>'+(product.price_cents==null?'Unpriced':money(product.price_cents))+'</div><div><span>Unit cost</span>'+(product.cost_cents==null?'Unknown':money(product.cost_cents))+'</div><div><span>On hand</span><b>'+product.stock+'</b></div><div><span>Opening stock</span>'+product.opening_stock+'</div></div><div class="merch-actions">'+merchandiseActions(product)+'</div></article>').join('')||'<div class="empty">No merchandise matches these filters.</div>';
  images.hydrate($('adminProducts'));
  renderPending();
}
async function loadProducts(){
  if(!access.valid())return;
  const [result,campaign]=await Promise.all([
    rpc('pos_admin_products',access.auth()),rpc('pos_flash_campaign',{p_token:shopToken}),
  ]);
  if(!Array.isArray(result.products))throw Error('Merchandise response could not be read.');
  if(!access.valid())return;
  products=result.products;
  flashCampaign=campaign;
  if(result.expires_at){access.serverExpiry=Date.parse(result.expires_at);access.schedule();}
  populateOptions('filterCategory',result.categories,'All categories');populateOptions('filterCollection',result.collections,'All collections');
  $('categoryChoices').innerHTML=result.categories.map(value=>'<option value="'+esc(value)+'"></option>').join('');
  $('collectionChoices').innerHTML=result.collections.map(value=>'<option value="'+esc(value)+'"></option>').join('');
  drawProducts();
}

$('shopLogin').onsubmit=async event=>{
  event.preventDefault();const pin=$('shopPin').value;$('shopPin').value='';
  try{const result=await rpc('pos_login',{p_pin:pin});if(!result.token)throw Error('Shop access could not be confirmed.');shopToken=result.token;sessionStorage.setItem('posToken',shopToken);renderAccess();notice('Shop access verified. Enter the administrator PIN.');}catch(error){handleError(error)}
};
$('adminLabel').value=sessionStorage.getItem('adminCounterLabel')||sessionStorage.getItem('cashier')||'';
$('adminLogin').onsubmit=async event=>{
  event.preventDefault();const pin=$('adminPin').value;$('adminPin').value='';
  try{await access.unlock(pin,$('adminLabel').value.trim());sessionStorage.setItem('adminCounterLabel',access.label);renderAccess();await loadProducts();notice(config.localTest?'Local demo · fictional inventory only.':'Administrator access verified.');}catch(error){handleError(error)}
};
$('lockAdmin').onclick=()=>access.lock();
for(const event of ['pointerdown','keydown'])window.addEventListener(event,()=>{access.activity().catch(handleError)},{passive:true});
for(const id of ['adminSearch','filterCategory','filterCollection','filterStatus'])$(id).addEventListener(id==='adminSearch'?'input':'change',drawProducts);
$('refreshAdmin').onclick=()=>loadProducts().catch(handleError);
const exportButtons=[$('exportActiveStock'),$('exportPurchaseForm')];
function bindStockExport(button,name,build){
  button.onclick=async()=>{
    if(!access.valid()||button.disabled)return;
    for(const control of exportButtons)control.disabled=true;
    try{
      const auth=access.auth();
      const result=await rpc('pos_admin_products',auth);
      if(!access.valid()||access.auth().p_admin_token!==auth.p_admin_token)return;
      if(!Array.isArray(result?.products))throw Error('Merchandise response could not be read.');
      downloadExcel(name,build(result.products));
      notice(name+' downloaded.');
    }catch(error){handleError(error);}
    finally{for(const control of exportButtons)control.disabled=false;}
  };
}
bindStockExport(exportButtons[0],'carnival-active-stock.xlsx',activeStockWorkbook);
bindStockExport(exportButtons[1],'carnival-purchase-form.xlsx',purchaseFormWorkbook);
for(const button of document.querySelectorAll('[data-close]'))button.onclick=()=>$(button.dataset.close).close();
bindGachaAdmin({rpc,access,esc,productPhoto,images,handleError});

function promotionRows(filtered=true) {
  const flash=$('bulkPromotion').value==='flash';
  const search=$('promotionSearch').value.trim().toUpperCase();
  const category=$('promotionCategory').value,status=$('promotionStatus').value;
  const price=$('promotionPrice').value,sort=$('promotionStockSort').value;
  const rows=products.filter(product=>product.active!==false&&!product.pending&&product.price_cents!=null&&product.stock>0)
  .map(product=>{
    return {
      product,
      enabled:flash?product.flash_price_cents!=null:product.buy5_enabled,
      field:flash?'flash_price_cents':'buy5_enabled',
      disabledValue:flash?null:false,
    };
  }).filter(({product,enabled})=>!filtered||(
    (product.code+' '+product.name).toUpperCase().includes(search)&&(!category||product.category===category)&&
    (!status||enabled===(status==='enabled'))&&(!price||product.price_cents===Number(price))
  ));
  if(filtered&&sort)rows.sort((a,b)=>(sort==='desc'?b.product.stock-a.product.stock:a.product.stock-b.product.stock)||a.product.code.localeCompare(b.product.code));
  return rows;
}

function campaignState(){
  if(flashCampaign.mode==='off')return 'Flash Sale is off';
  if(flashCampaign.mode==='flash')return 'Active offer: Flash Sale prices';
  return 'Active offer: Buy '+flashCampaign.buy_quantity+' Free '+flashCampaign.free_quantity;
}

function drawPromotionRows() {
  $('buyFreeFields').classList.toggle('hidden',$('bulkPromotion').value!=='buy5');
  $('specialPriceField').classList.toggle('hidden',$('bulkPromotion').value!=='flash');
  $('campaignStatus').textContent=campaignState();
  $('startCampaign').disabled=frozen();
  $('endCampaign').disabled=frozen()||flashCampaign.mode==='off';
  $('campaignBuy').disabled=frozen();$('campaignFree').disabled=frozen();
  const rows=promotionRows();
  $('promotionItems').innerHTML=rows.map(({product,enabled})=>{
    const special=!enabled?'':$('bulkPromotion').value==='flash'?' · Special '+money(product.flash_price_cents):
      ' · Buy '+(product.buy_quantity??flashCampaign.buy_quantity)+' Free '+(product.free_quantity??flashCampaign.free_quantity);
    return '<label class="promotion-item"><input type="checkbox" value="'+esc(product.code)+'"'+
      (promotionSelection.has(product.code)?' checked':'')+(busy?' disabled':'')+'>'+
      productPhoto(product)+'<span><strong>'+esc(product.code)+'</strong><small>'+money(product.price_cents)+
      special+'</small><small>Available: '+esc(product.stock)+'</small></span>'+(enabled?'<small>In offer</small>':'')+'</label>';
  }).join('')||'<p>No matching item codes.</p>';
  images.hydrate($('promotionItems'));
  const selected=promotionSelection.size;
  $('promotionCount').textContent=selected+' selected';
  for(const id of ['enablePromotion','disablePromotion'])$(id).disabled=frozen()||!selected;
  for(const id of ['bulkPromotion','promotionSearch','promotionCategory','promotionStatus','promotionPrice','promotionStockSort','specialPrice','selectEligible','selectEnabled','clearPromotionSelection'])$(id).disabled=busy;
}

$('openPromotions').onclick=()=>{
  if(frozen())return;
  promotionSelection.clear();
  $('promotionSearch').value='';
  $('specialPrice').value='';
  populateOptions('promotionCategory',[...new Set(promotionRows(false).map(row=>row.product.category))].sort(),'All categories');
  const priceOptions=[...new Set(promotionRows(false).map(row=>row.product.price_cents))].sort((a,b)=>a-b);
  $('promotionPrice').innerHTML='<option value="">All prices</option>'+priceOptions.map(price=>
    '<option value="'+price+'">'+money(price)+'</option>').join('');
  $('promotionCategory').value='';$('promotionStatus').value='';
  $('promotionPrice').value='';$('promotionStockSort').value='';
  $('campaignError').textContent='';
  $('bulkPromotion').value=flashCampaign.mode==='buy5'?'buy5':'flash';
  $('campaignBuy').value=flashCampaign.buy_quantity;
  $('campaignFree').value=flashCampaign.free_quantity;
  drawPromotionRows();
  $('promotionsDialog').showModal();
};
$('startCampaign').onclick=()=>saveCampaign($('bulkPromotion').value);
$('endCampaign').onclick=()=>saveCampaign('off');
async function saveCampaign(mode){
  if(frozen()||!access.valid())return;
  const message=$('campaignError');
  let buy=flashCampaign.buy_quantity,free=flashCampaign.free_quantity;
  if(mode==='buy5'){
    const buyInput=$('campaignBuy');
    const freeInput=$('campaignFree');
    if(!buyInput.reportValidity()||!freeInput.reportValidity())return;
    buy=buyInput.valueAsNumber;free=freeInput.valueAsNumber;
    if(buy+free>2000){message.textContent='Buy and free quantities must total 2,000 or fewer.';return;}
  }
  message.textContent='';
  busy=true;drawPromotionRows();renderPending();
  try{
    flashCampaign=await rpc('pos_admin_flash_campaign',{
      ...access.auth(),p_mode:mode,p_buy:buy,p_free:free,p_version:flashCampaign.version,
    });
  }catch(error){
    if(access.valid()){
      try{flashCampaign=await rpc('pos_flash_campaign',{p_token:shopToken});}catch{}
    }
    message.textContent=error.message;
  }finally{
    busy=false;
    drawPromotionRows();
    renderPending();
  }
}
$('promotionSearch').oninput=drawPromotionRows;
$('promotionCategory').onchange=drawPromotionRows;
$('promotionStatus').onchange=drawPromotionRows;
$('promotionPrice').onchange=drawPromotionRows;
$('promotionStockSort').onchange=drawPromotionRows;
$('bulkPromotion').onchange=()=>{promotionSelection.clear();drawPromotionRows()};
for(const [id,key] of [['selectEligible',null],['selectEnabled','enabled']]){
  $(id).onclick=()=>{
    for(const row of promotionRows().filter(row=>!key||row[key]))promotionSelection.add(row.product.code);
    drawPromotionRows();
  };
}
$('clearPromotionSelection').onclick=()=>{promotionSelection.clear();drawPromotionRows()};
$('promotionItems').onchange=event=>{
  const box=event.target;
  if(box.type!=='checkbox')return;
  if(box.checked)promotionSelection.add(box.value);else promotionSelection.delete(box.value);
  // Update controls without replacing the focused checkbox.
  $('promotionCount').textContent=promotionSelection.size+' selected';
  for(const id of ['enablePromotion','disablePromotion'])$(id).disabled=!promotionSelection.size;
};

async function applyPromotions(enable) {
  if(frozen()||!access.valid())return;
  const selected=promotionRows(false).filter(row=>promotionSelection.has(row.product.code));
  let newValue=true;
  if(enable&&$('bulkPromotion').value==='flash'){
    try{newValue=inputCents($('specialPrice').value);}catch{$('promotionCount').textContent='Enter a valid special price.';return;}
    if(!newValue||selected.some(row=>newValue>=row.product.price_cents)){
      $('promotionCount').textContent='Enter a positive special price below the regular price of every selected item.';
      return;
    }
  }
  const changes=selected.filter(row=>enable?row.product[row.field]!==newValue:row.enabled);
  if(!changes.length){$('promotionCount').textContent='No selected items need this change.';return;}
  const label=$('bulkPromotion').selectedOptions[0].textContent;
  const reason=(enable?'Enabled ':'Disabled ')+label+' in bulk';
  let applied=0;
  let stopped='';
  busy=true;
  drawProducts();
  drawPromotionRows();
  try{
    const apply=async()=>{
      for(const row of changes){
        if(!access.valid()){stopped='Admin locked.';break;}
        const result=await operation.run({
          p_id:crypto.randomUUID(),p_action:'edit',p_code:row.product.code,
          p_expected_version:row.product.version,
          p_data:{...identify(row.product),[row.field]:enable?newValue:row.disabledValue},p_reason:reason,
        });
        if(result.kind!=='applied'){
          stopped=row.product.code+': '+(result.message||'Change was not confirmed.');
          break;
        }
        applied++;
        $('promotionCount').textContent=applied+' of '+changes.length+' updated';
      }
    };
    if(navigator.locks)await navigator.locks.request('carnival-admin:'+config.supabaseUrl,apply);
    else await apply();
    if(access.valid())await loadProducts();
  }catch(error){stopped=error.message;}
  finally{
    busy=false;
    $('promotionsDialog').close();
    drawProducts();
    renderAccess();
    notice(label+': '+applied+' of '+changes.length+' changes confirmed.'+(stopped?' '+stopped:''),!!stopped);
  }
}
$('enablePromotion').onclick=()=>applyPromotions(true);
$('disablePromotion').onclick=()=>applyPromotions(false);

function updateProductPromotions(){
  const enabled=$('productFlashEnabled').checked,flash=$('productFlash'),regular=$('productPrice');
  $('productFlashField').classList.toggle('hidden',!enabled);
  flash.disabled=!enabled;
  flash.required=enabled;
  regular.required=!$('productPending').checked;
  flash.setCustomValidity(enabled&&flash.value!==''&&
    (!Number.isFinite(regular.valueAsNumber)||flash.valueAsNumber>=regular.valueAsNumber)
    ?'Enter a positive special price below the regular price.':'');
  $('productBuy5').setCustomValidity($('productBuy5').checked&&!Number.isFinite(regular.valueAsNumber)
    ?'Enter a regular price before enabling Buy X Free Y.':'');
  const buyEnabled=$('productBuy5').checked,buy=$('productBuyQuantity'),free=$('productFreeQuantity');
  $('productBuyFreeFields').classList.toggle('hidden',!buyEnabled);
  for(const field of [buy,free]){
    field.disabled=!buyEnabled;
    field.required=buyEnabled;
  }
  free.setCustomValidity(buyEnabled&&buy.valueAsNumber+free.valueAsNumber>2000
    ?'Buy and free quantities must total 2,000 or fewer.':'');
}
let selectedImage;
function showImagePreview(url){
  const preview=$('productImagePreview');
  preview.classList.toggle('hidden',!url);
  if(url)preview.src=url;else preview.removeAttribute('src');
}
$('productImageFile').onchange=async()=>{
  const file=$('productImageFile').files[0];
  $('productImageError').textContent='';
  selectedImage=file?encodeProductImage(file):null;
  if(!file)return;
  try{
    const encoded=await selectedImage;
    if($('productImageFile').files[0]===file)showImagePreview(jpegUrl(encoded));
  }catch(error){
    if($('productImageFile').files[0]===file)$('productImageError').textContent=error.message;
  }
};
function openProduct(product=null){
  if(frozen())return;editing=product;
  $('productForm').reset();$('productError').textContent='';
  selectedImage=null;$('productImageError').textContent='';
  showImagePreview(product?itemPhoto(product.original_code??product.code):null);
  if(product?.photo_revision)images.load(product.code,product.photo_revision,product.product_id).then(url=>{
    if(url&&editing===product&&!selectedImage)showImagePreview(url);
  });
  $('productHeading').textContent=product?'Edit merchandise':'Add merchandise';
  $('productCode').readOnly=!!product&&!Object.hasOwn(product,'original_code');
  $('productCode').value=product?.code||'';
  $('productName').value=product?.name||'';$('productCategory').value=product?.category||'';$('productCollection').value=product?.collection||'';
  $('productPrice').value=product?.price_cents==null?'':product.price_cents/100;$('productCost').value=product?.cost_cents==null?'':product.cost_cents/100;
  $('productNote').value=product?.note||'';$('productPending').checked=product?product.pending:true;$('initialActive').checked=false;
  $('productStock').value=product?.stock??0;
  $('initialActiveLabel').classList.toggle('hidden',!!product);
  $('productSummary').textContent=product?'On hand: '+product.stock+' · Opening stock: '+product.opening_stock+' · Version '+product.version:'New items start inactive and pending unless you explicitly change these settings. Blank price/cost means unconfirmed, never zero.';
  $('reloadProduct').classList.toggle('hidden',!product);
  $('productFlashEnabled').checked=product?.flash_price_cents!=null;
  $('productFlash').value=product?.flash_price_cents==null?'':(product.flash_price_cents/100).toFixed(2);
  $('productBuy5').checked=!!product?.buy5_enabled;
  $('productBuyQuantity').value=product?.buy_quantity??flashCampaign.buy_quantity;
  $('productFreeQuantity').value=product?.free_quantity??flashCampaign.free_quantity;
  updateProductPromotions();renderPending();if(!$('productDialog').open)$('productDialog').showModal();
}
$('newProduct').onclick=()=>openProduct();
for(const id of ['productPrice','productPending','productBuy5','productBuyQuantity','productFreeQuantity','productFlashEnabled','productFlash'])$(id).addEventListener('input',updateProductPromotions);
$('reloadProduct').onclick=async()=>{
  if(!editing||frozen())return;
  const code=editing.code;
  if(!await confirmAction({
    title:'Reload product?',message:'Unsaved edits will be discarded.',
    confirmLabel:'Reload product',cancelLabel:'Keep editing',destructive:true,
  }))return;
  if(!access.valid()||frozen()||editing?.code!==code)return;
  try{
    await loadProducts();
    const current=products.find(p=>p.code===code);
    if(current)openProduct(current);
    else{closeDialogs();notice('The item code changed on another device. Find the item in Merchandise and reopen it.',true);}
  }catch(error){handleError(error)}
};

async function processResult(result){
  if(result.kind==='applied'){
    closeDialogs();
    const {product,deleted}=result.result;
    notice((actionNames[result.request.p_action]||'Saved')+' · '+product.code+(deleted?'.':' · On hand '+product.stock+'.'));
  }else if(result.kind==='rejected'){
    $('productError').textContent=result.message;$('stockError').textContent=result.message;
    notice(result.message+(/changed on another device/i.test(result.message)?' Reload the latest values before saving again.':''),true);
  }else if(result.kind!=='busy')notice(result.message||'Outcome not confirmed. Keep this request and retry it.',true);
  if(access.valid())await loadProducts();
  renderPending(result.message);
}
async function runChange(request){
  if(busy||!access.valid())return;
  busy=true;drawProducts();notice('Saving change. Keep this page open.');
  try{const action=()=>operation.run(request);const result=navigator.locks?await navigator.locks.request('carnival-admin:'+config.supabaseUrl,action):await action();await processResult(result)}
  catch(error){handleError(error)}finally{busy=false;drawProducts();renderAccess()}
}
$('productForm').onsubmit=async event=>{
  event.preventDefault();if(frozen())return;
  $('productError').textContent='';
  try{
    const imageRequest=selectedImage,itemBeforeSave=editing;
    const photo=imageRequest?await imageRequest:null;
    if(frozen()||!$('productDialog').open||editing!==itemBeforeSave||selectedImage!==imageRequest)return;
    const code=$('productCode').value.trim();
    if(!code)throw Error('Enter an item code.');
    if(code!==editing?.code&&products.some(product=>product.code!==editing?.code&&product.code.toLowerCase()===code.toLowerCase())){
      $('productCode').focus();
      throw Error('Item code already exists.');
    }
    const data={...identify(editing),name:$('productName').value.trim(),category:$('productCategory').value.trim(),collection:$('productCollection').value.trim(),
      price_cents:inputCents($('productPrice').value),cost_cents:inputCents($('productCost').value),pending:$('productPending').checked,note:$('productNote').value,
      flash_price_cents:$('productFlashEnabled').checked?inputCents($('productFlash').value):null,buy5_enabled:$('productBuy5').checked};
    if(data.buy5_enabled){
      data.buy_quantity=$('productBuyQuantity').valueAsNumber;
      data.free_quantity=$('productFreeQuantity').valueAsNumber;
    }
    if(photo)data.photo_jpeg=photo;
    const stock=$('productStock').valueAsNumber;
    const stockChanged=editing&&stock!==editing.stock;
    if(!editing||stockChanged)data.stock=stock;
    if(!editing)data.active=$('initialActive').checked;
    if(editing&&code!==editing.code)data.code=code;
    const reason=$('productReason').value.trim()||(stockChanged?'Stock quantity edited':editing?'Merchandise edited':'Merchandise created');
    await runChange({p_id:crypto.randomUUID(),p_action:editing?'edit':'create',p_code:editing?.code??code,p_expected_version:editing?.version??null,p_data:data,p_reason:reason});
  }catch(error){$('productError').textContent=error.message}
};
function openAvailability(product){
  if(frozen())return;stockTarget=product;$('stockForm').reset();$('stockError').textContent='';
  $('stockHeading').textContent=product.active===false?'Activate merchandise':'Deactivate merchandise';
  $('stockSummary').textContent=product.code+' · '+product.name+' · On hand '+product.stock+' · Opening stock '+product.opening_stock+' · Version '+product.version;
  renderPending();$('stockDialog').showModal();
}
$('stockForm').onsubmit=async event=>{
  event.preventDefault();if(frozen())return;
  await runChange({p_id:crypto.randomUUID(),p_action:'set_active',p_code:stockTarget.code,p_expected_version:stockTarget.version,
    p_data:{...identify(stockTarget),active:stockTarget.active===false},p_reason:$('stockReason').value.trim()||actionNames.set_active});
};
async function deleteMerchandise(product){
  if(frozen()||!access.valid()||product.can_delete!==true)return;
  if(!await confirmAction({
    title:'Delete '+product.code+'?',
    message:'This permanently removes the merchandise record and its uploaded photo.',
    confirmLabel:'Delete item',destructive:true,
  }))return;
  if(frozen()||!access.valid())return;
  await runChange({p_id:crypto.randomUUID(),p_action:'delete',p_code:product.code,p_expected_version:product.version,
    p_data:identify(product),p_reason:'Merchandise deleted'});
}
$('adminProducts').onclick=event=>{
  const button=event.target.closest('[data-action]');if(!button)return;const product=products.find(p=>p.code===button.dataset.code);if(!product)return;
  if(button.dataset.action==='edit')openProduct(product);else if(button.dataset.action==='history')openHistory(product.code);else if(button.dataset.action==='set_active')openAvailability(product);
  else if(button.dataset.action==='delete')deleteMerchandise(product);
};
$('retryAdmin').onclick=()=>runChange();
$('checkAdmin').onclick=async()=>{if(busy||!access.valid())return;busy=true;drawProducts();try{const action=()=>operation.reconcile();await processResult(navigator.locks?await navigator.locks.request('carnival-admin:'+config.supabaseUrl,action):await action())}catch(error){handleError(error)}finally{busy=false;drawProducts();renderAccess()}};
window.addEventListener('storage',event=>{if(event.key===operation.key&&!busy){try{operation.reload();drawProducts()}catch{operation.storageError='Saved changes cannot be read. Keep browser data and reconcile before starting a new change.';renderPending()}}});

const historyFields={code:'Item code',name:'Name',category:'Category',collection:'Collection',stock:'Stock',price_cents:'Selling price',cost_cents:'Unit cost',pending:'Pending',active:'Active',flash_price_cents:'Flash price',buy5_enabled:'Buy 5 Free 1',note:'Notes'};
function historyValue(key,value){if(value==null)return key==='cost_cents'?'Unknown':key==='price_cents'?'Unpriced':'Not set';if(key.endsWith('_cents'))return money(value);return typeof value==='boolean'?(value?'Yes':'No'):String(value)}
async function loadHistory(){
  if(historyBusy||!access.valid())return;historyBusy=true;$('historyPrevious').disabled=true;$('historyNext').disabled=true;
  try{
    const result=await rpc('pos_admin_history',{...access.auth(),p_code:historyCode,p_limit:50,p_offset:historyOffset});
    if(!access.valid())return;
    $('historyEntries').innerHTML=result.entries.map(entry=>{
      const changes=entry.action==='delete'?'<div><b>Item name:</b> '+esc(entry.before_data?.name)+'</div>':
        entry.after_data?Object.entries(historyFields).filter(([key])=>!entry.before_data||JSON.stringify(entry.before_data[key])!==JSON.stringify(entry.after_data[key])).map(([key,label])=>'<div><b>'+label+':</b> '+(entry.before_data?esc(historyValue(key,entry.before_data[key]))+' → ':'')+esc(historyValue(key,entry.after_data[key]))+'</div>').join(''):'Before/after values were not recorded for this earlier movement.';
      return '<article class="history-entry"><h3>'+esc(entry.code)+' · '+esc(actionNames[entry.action]||entry.action)+(entry.delta?' · '+(entry.delta>0?'+':'')+entry.delta+' units':'')+'</h3><small>'+esc(malaysiaTime(entry.created_at))+'</small><small>Administrator / counter: '+esc(entry.actor_label||'Not recorded')+'</small><p>'+esc(entry.reason)+'</p><div class="history-changes">'+changes+'</div></article>';
    }).join('')||'<div class="empty">No inventory changes recorded.</div>';
    $('historyCount').textContent=(result.total?historyOffset+1:0)+'–'+Math.min(historyOffset+50,result.total)+' of '+result.total;
    $('historyPrevious').disabled=historyOffset===0;$('historyNext').disabled=historyOffset+50>=result.total;
  }catch(error){handleError(error)}finally{historyBusy=false;}
}
function openHistory(code=null){historyCode=code;historyOffset=0;$('historyHeading').textContent=code?'History · '+code:'Inventory history';$('historyDialog').showModal();loadHistory()}
$('allHistory').onclick=()=>openHistory();$('historyPrevious').onclick=()=>{historyOffset=Math.max(0,historyOffset-50);loadHistory()};$('historyNext').onclick=()=>{historyOffset+=50;loadHistory()};
renderAccess();renderPending();
if(!online)notice('Admin needs a database-backed preview. Run npm run start:local for fictional local inventory; browser-only demo mode does not enable administrator mutations.',true);
else if(config.localTest)notice('Local demo · fictional inventory only. Use the generated shop and admin PINs from the preview terminal.');
