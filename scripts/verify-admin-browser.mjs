import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createLocalPreview} from './local-preview.mjs';
import {createBrowserSession} from './browser-session.mjs';

const artifacts=fileURLToPath(new URL('../artifacts/admin-browser/',import.meta.url));
const preview=await createLocalPreview();let browser;
const checks=[];
try{
  browser=await createBrowserSession({base:preview.base,artifacts});
  const {evaluate,click,waitFor}=browser;
  await browser.navigate('/admin.html');
  await waitFor("!document.getElementById('shopGate').classList.contains('hidden')");
  const fill=async values=>evaluate('(()=>{for(const [id,value] of '+JSON.stringify(Object.entries(values))+'){const el=document.getElementById(id);if(typeof value==="boolean")el.checked=value;else el.value=value;el.dispatchEvent(new Event("input",{bubbles:true}));}})()');
  const submit=id=>evaluate('document.getElementById('+JSON.stringify(id)+').requestSubmit()');
  const pickPhoto=async color=>{
    await evaluate(`(async()=>{
      const canvas=document.createElement('canvas');
      canvas.width=24;canvas.height=24;
      const context=canvas.getContext('2d');context.fillStyle=${JSON.stringify(color)};context.fillRect(0,0,24,24);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const files=new DataTransfer();files.items.add(new File([blob],'fictional.png',{type:'image/png'}));
      const field=document.getElementById('productImageFile');field.files=files.files;
      field.dispatchEvent(new Event('change'));
    })()`);
    await waitFor("document.getElementById('productImagePreview').src.startsWith('data:image/jpeg;base64,')");
  };
  const show=code=>'[data-product="'+code+'"]';
  const action=(code,kind)=>'[data-code="'+code+'"][data-action="'+kind+'"]';
  const sqlRow=async code=>(await preview.database.owner.query('select * from pos_private.products where code=$1',[code])).rows[0];
  await fill({shopPin:preview.credentials.shopPin});await submit('shopLogin');
  await waitFor("!document.getElementById('adminGate').classList.contains('hidden')");
  await fill({adminPin:'fictional-wrong-pin'});await submit('adminLogin');
  await waitFor("document.getElementById('adminNotice').textContent.includes('incorrect')");
  const unlock=async()=>{
    await fill({adminPin:preview.credentials.adminPin,adminLabel:'Local supervisor <A>'});await submit('adminLogin');
    await waitFor("!document.getElementById('adminApp').classList.contains('hidden') && document.querySelectorAll('.merch-card').length>0");
  };
  await unlock();assert.equal(await evaluate("document.querySelectorAll('.merch-card').length"),8);
  assert.equal(await evaluate("document.getElementById('adminPin').value"),'');
  checks.push('shop and administrator verification through real local PostgreSQL RPCs');

  await evaluate(`(()=>{
    const create=URL.createObjectURL,click=HTMLAnchorElement.prototype.click;
    const files=new Map();
    window.adminExports={};
    URL.createObjectURL=function(blob){
      const url=create.call(this,blob);
      if(blob.type==='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')files.set(url,blob);
      return url;
    };
    HTMLAnchorElement.prototype.click=function(){
      if(!files.has(this.href))return click.call(this);
      const reader=new FileReader();
      reader.onload=()=>{window.adminExports[this.download]=reader.result.split(',')[1];};
      reader.readAsDataURL(files.get(this.href));
      files.delete(this.href);
    };
  })()`);
  for(const [button,name] of [['#exportActiveStock','carnival-active-stock.xlsx'],['#exportPurchaseForm','carnival-purchase-form.xlsx']]){
    await click(button);
    const key=JSON.stringify(name);
    await waitFor('Boolean(window.adminExports['+key+'])');
    const content=Buffer.from(await evaluate('window.adminExports['+key+']'),'base64');
    assert.equal(content.readUInt32LE(0),0x04034b50);
    const workbook=content.toString('utf8');
    assert.match(workbook,/DEMO-B01/);
    assert.doesNotMatch(workbook,/TEST-INACTIVE/);
    if(button==='#exportActiveStock'){
      assert.match(workbook,/TEST-HELD/);
      assert.match(workbook,/Opening stock/);
    }else{
      assert.doesNotMatch(workbook,/TEST-HELD/);
      assert.match(workbook,/PROMOTION DISCOUNT/);
      assert.match(workbook,/<name val="Arial"/);
      assert.match(workbook,/<fgColor rgb="FFFFF2CC"/);
      assert.match(workbook,/<alignment horizontal="center" vertical="center"/);
      assert.match(workbook,/<f>IF\(/);
    }
    await writeFile(artifacts+name,content);
  }
  checks.push('Admin exports fresh active stock and a formula-ready purchase form as Excel workbooks');

  await fill({filterStatus:'unpriced'});await evaluate("document.getElementById('filterStatus').dispatchEvent(new Event('change'))");
  assert.equal(await evaluate("document.querySelectorAll('.merch-card').length"),1);
  assert.ok((await evaluate("document.getElementById('adminProducts').textContent")).includes('TEST-HELD'));
  await fill({filterStatus:'inactive'});await evaluate("document.getElementById('filterStatus').dispatchEvent(new Event('change'))");
  assert.ok((await evaluate("document.getElementById('adminProducts').textContent")).includes('TEST-INACTIVE'));
  await fill({filterStatus:'',adminSearch:'Sample scarf'});await evaluate("document.getElementById('filterStatus').dispatchEvent(new Event('change'))");
  assert.equal(await evaluate("document.querySelectorAll('.merch-card').length"),1);
  await fill({adminSearch:''});checks.push('search and active/inactive/pending/unpriced stock filters');

  for(const quantity of [9,7]){
    await click(action('TEST-HELD','edit'));await fill({productStock:String(quantity)});await submit('productForm');
    await waitFor("!document.getElementById('productDialog').open && !document.getElementById('newProduct').disabled");
    const held=await sqlRow('TEST-HELD');assert.equal(held.stock,quantity);assert.equal(held.pending,true);assert.equal(held.price_cents,null);assert.equal(held.cost_cents,null);assert.equal(held.opening_stock,7);
  }
  checks.push('stock can be adjusted while an unpriced item retains its pending hold and unknown cost');

  await click('#newProduct');
  await fill({productCode:'UI-NEW',productName:'New "Local" item',productCategory:'New category',productCollection:'2028',productStock:'2',productReason:'First local item'});
  await pickPhoto('#ab1854');
  await submit('productForm');await waitFor("!document.getElementById('productDialog').open && document.querySelector('[data-product=\"UI-NEW\"]') && !document.getElementById('newProduct').disabled");
  let row=await sqlRow('UI-NEW');assert.equal(row.price_cents,null);assert.equal(row.cost_cents,null);assert.equal(row.opening_stock,2);assert.equal(row.active,false);
  assert.equal(row.photo_revision,1);
  assert.equal(await evaluate("[...document.getElementById('categoryChoices').options].some(option=>option.value==='New category')"),true);
  assert.equal(await evaluate("[...document.getElementById('collectionChoices').options].some(option=>option.value==='2028')"),true);
  await click(action('UI-NEW','edit'));assert.equal(await evaluate("document.getElementById('productCode').readOnly"),false);
  await fill({productName:'Unsaved name'});
  await click('#reloadProduct');
  await evaluate(`new Promise(resolve=>{
    const dialog=document.getElementById('actionDialog');
    dialog.addEventListener('close',()=>resolve(),{once:true});
    dialog.querySelector('[value="cancel"]').click();
  })`);
  assert.equal(await evaluate("document.getElementById('productName').value"),'Unsaved name');
  await click('#reloadProduct');
  await click('#actionDialog [value="accept"]');
  await waitFor(`document.getElementById('productName').value==='New "Local" item'`);
  checks.push('reloading an Admin edit uses an in-app confirmation and keeps unsaved changes on dismissal');
  await fill({productPrice:'6',productCost:'4',productPending:false});await submit('productForm');
  await waitFor("!document.getElementById('productDialog').open && !document.getElementById('newProduct').disabled");
  const toggleAvailability=async reason=>{
    await click(action('UI-NEW','set_active'));await fill({stockReason:reason});await submit('stockForm');
    await waitFor("!document.getElementById('stockDialog').open && !document.getElementById('newProduct').disabled");
  };
  const editStock=async(quantity,reason)=>{
    await click(action('UI-NEW','edit'));await fill({productStock:String(quantity),productReason:reason});await submit('productForm');
    await waitFor("!document.getElementById('productDialog').open && !document.getElementById('newProduct').disabled");
  };
  await toggleAvailability('Ready for sale');assert.equal((await sqlRow('UI-NEW')).active,true);
  await editStock(5,'Fictional shipment');assert.equal((await sqlRow('UI-NEW')).stock,5);
  await editStock(3,'Fictional reduction');assert.equal((await sqlRow('UI-NEW')).stock,3);
  assert.equal((await sqlRow('UI-NEW')).opening_stock,2);
  checks.push('edit saves an absolute stock quantity and preserves opening stock');

  await click(action('UI-NEW','edit'));
  const cashierToken=(await preview.database.rpc('pos_login',{p_pin:preview.credentials.shopPin})).token;
  const sale={p_token:cashierToken,p_id:crypto.randomUUID(),p_day:2,p_cashier:'Concurrent local cashier',p_payment:'Cash',p_promotion:'none',p_items:[{code:'UI-NEW',qty:1}],p_expected_total:600};
  await preview.database.rpc('pos_checkout',sale);
  await fill({productStock:'1',productReason:'Stale fictional adjustment'});await submit('productForm');
  await waitFor("document.getElementById('productError').textContent.includes('Product changed') && !document.getElementById('newProduct').disabled");
  assert.equal((await sqlRow('UI-NEW')).stock,2);await click('#productDialog [data-close]');
  checks.push('cashier sale invalidates an open stale stock form without overwriting inventory');

  let interruptApplied=true;
  preview.faults.afterRpc=async({name,result,response})=>{
    if(name==='pos_admin_mutate'&&result.status==='applied'&&interruptApplied){interruptApplied=false;response.writeHead(200).end('<html>lost JSON response</html>');return true;}
    return false;
  };
  await click(action('UI-NEW','edit'));await fill({productStock:'4',productReason:'Interrupted fictional delivery'});await submit('productForm');
  await waitFor("!document.getElementById('adminPending').classList.contains('hidden') && document.getElementById('adminNotice').textContent.includes('could not be read')");
  const saved=await evaluate("JSON.parse(localStorage.getItem('posAdminPending:'+location.origin)).request");
  assert.equal((await sqlRow('UI-NEW')).stock,4);assert.equal(await evaluate("document.getElementById('newProduct').disabled"),true);
  await browser.reload();await waitFor("!document.getElementById('adminGate').classList.contains('hidden')");await unlock();
  await click('#retryAdmin');await waitFor("document.getElementById('adminPending').classList.contains('hidden') && !document.getElementById('newProduct').disabled");
  assert.equal((await sqlRow('UI-NEW')).stock,4);
  assert.equal((await preview.database.owner.query('select count(*)::int as n from pos_private.product_changes where request_id=$1',[saved.p_id])).rows[0].n,1);
  checks.push('unreadable administrator response after commit; saved ID, page reload, re-verification and exactly-once retry');

  await click(action('UI-NEW','edit'));
  const otherAdmin=(await preview.database.rpc('pos_admin_login',{p_token:cashierToken,p_admin:preview.credentials.adminPin,p_label:'Other local supervisor'})).token;
  row=await sqlRow('UI-NEW');
  await preview.database.rpc('pos_admin_mutate',{p_token:cashierToken,p_admin_token:otherAdmin,p_id:crypto.randomUUID(),p_action:'edit',p_code:'UI-NEW',p_expected_version:row.version,p_data:{note:'Concurrent edit'},p_reason:'Other local supervisor edit'});
  let interruptRejected=true;preview.faults.afterRpc=async({name,result,response})=>{
    if(name==='pos_admin_mutate'&&result.status==='rejected'&&interruptRejected){interruptRejected=false;response.writeHead(200).end('unreadable rejection');return true;}return false;
  };
  await fill({productStock:'1',productReason:'Interrupted stale request'});await submit('productForm');
  await waitFor("!document.getElementById('adminPending').classList.contains('hidden')");
  await waitFor("!document.getElementById('checkAdmin').disabled");await click('#checkAdmin');await waitFor("document.getElementById('adminPending').classList.contains('hidden') && !document.getElementById('newProduct').disabled");
  assert.equal((await sqlRow('UI-NEW')).stock,4);assert.match(await evaluate("document.getElementById('productError').textContent"),/Product changed/);await click('#productDialog [data-close]');
  checks.push('journaled stale rejection is recoverable without discarding an uncertain request');

  await toggleAvailability('Withdraw from sale');
  await assert.rejects(preview.database.rpc('pos_checkout',{...sale,p_id:crypto.randomUUID()}),/Unavailable stock/);
  assert.equal((await preview.database.rpc('pos_checkout',sale)).id,sale.p_id);
  await preview.database.rpc('pos_cancel',{p_token:cashierToken,p_admin:preview.credentials.adminPin,p_id:sale.p_id,p_reason:'Fictional inactive restoration'});
  assert.equal((await sqlRow('UI-NEW')).stock,5);assert.equal((await sqlRow('UI-NEW')).active,false);
  await click(action('UI-NEW','history'));await waitFor("document.getElementById('historyEntries').textContent.includes('Fictional shipment')");
  const history=await evaluate("document.getElementById('historyEntries').textContent");
  assert.match(history,/UTC\+8/);assert.match(history,/Local supervisor <A>/);assert.match(history,/Stock: 2 → 5/);assert.match(history,/Fictional inactive restoration/);
  await click('#historyDialog [data-close]');
  checks.push('inactive checkout rejected by SQL for older sessions; historical retry and cancellation preserved; complete Malaysian-time audit');

  await click('#newProduct');
  await fill({productCode:'UI-EMPTY',productName:'Fictional empty item',productCategory:'Badges',productCollection:'Fictional demo',productPrice:'6',productPending:false,productReason:'Existing category and collection test'});
  await submit('productForm');await waitFor("!document.getElementById('productDialog').open && document.querySelector('[data-product=\"UI-EMPTY\"]') && !document.getElementById('newProduct').disabled");
  assert.equal(await evaluate("document.querySelector('[data-action=add_stock], [data-action=reduce_stock]')"),null);
  assert.ok((await evaluate("document.querySelector('[data-product=\"UI-EMPTY\"]').textContent")).includes('Out of stock'));
  await fill({filterStatus:'out-of-stock'});await evaluate("document.getElementById('filterStatus').dispatchEvent(new Event('change'))");
  assert.equal(await evaluate("document.querySelectorAll('.merch-card').length"),1);
  await fill({filterStatus:''});await evaluate("document.getElementById('filterStatus').dispatchEvent(new Event('change'))");
  checks.push('existing category/year selection, out-of-stock badge/filter and removal of separate stock buttons');

  await click('#openPromotions');
  await fill({promotionCategory:'Badges'});
  await evaluate("document.getElementById('promotionCategory').dispatchEvent(new Event('change'))");
  assert.equal(await evaluate("document.querySelectorAll('#promotionItems .promotion-item').length"),1);
  assert.match(await evaluate("document.getElementById('promotionItems').textContent"),/DEMO-B01.*RM6.00/s);
  assert.match(await evaluate("document.getElementById('promotionItems').textContent"),/Available: 120/);
  await fill({promotionCategory:'',promotionPrice:'600',promotionStockSort:'desc'});
  const redrawPromotions=()=>evaluate("document.getElementById('promotionStockSort').dispatchEvent(new Event('change'))");
  const promotionCodes=()=>evaluate("[...document.querySelectorAll('#promotionItems strong')].map(item=>item.textContent)");
  await redrawPromotions();
  assert.deepEqual(await promotionCodes(),['DEMO-T01','DEMO-B01','DEMO-W01']);
  await fill({promotionStockSort:'asc'});
  await redrawPromotions();
  assert.deepEqual(await promotionCodes(),['DEMO-W01','DEMO-B01','DEMO-T01']);
  await fill({promotionPrice:'',promotionStockSort:''});
  await redrawPromotions();
  checks.push('promotion list filters regular prices and sorts by stock in both directions');
  await fill({promotionCategory:'',specialPrice:'3.50'});
  await evaluate("document.getElementById('promotionCategory').dispatchEvent(new Event('change'))");
  await click('#selectEligible');
  await click('#enablePromotion');
  await waitFor("!document.getElementById('promotionsDialog').open && !document.getElementById('openPromotions').disabled");
  assert.equal((await sqlRow('DEMO-B01')).flash_price_cents,350);
  assert.equal((await sqlRow('DEMO-S01')).flash_price_cents,350);
  assert.equal((await sqlRow('TEST-HELD')).flash_price_cents,null);
  assert.equal((await sqlRow('UI-NEW')).flash_price_cents,null);
  await click('#openPromotions');await click('#selectEnabled');await click('#disablePromotion');
  await waitFor("!document.getElementById('promotionsDialog').open && !document.getElementById('openPromotions').disabled");
  assert.equal((await sqlRow('DEMO-B01')).flash_price_cents,null);
  assert.equal((await sqlRow('DEMO-S01')).flash_price_cents,null);
  await click('#openPromotions');
  await fill({bulkPromotion:'buy5',campaignBuy:'3',campaignFree:'2'});
  await evaluate("document.getElementById('bulkPromotion').dispatchEvent(new Event('change'))");
  await click('#startCampaign');
  await waitFor("document.getElementById('campaignStatus').textContent.includes('Buy 3 Free 2')");
  await click('#promotionsDialog [data-close]');
  await click(action('UI-NEW','edit'));
  assert.equal(await evaluate("document.getElementById('productFlash').disabled"),true);
  await fill({productFlashEnabled:true,productFlash:'3.75',productBuy5:true});
  await fill({productBuyQuantity:'4',productFreeQuantity:'2'});
  await submit('productForm');
  await waitFor("!document.getElementById('productDialog').open && !document.getElementById('newProduct').disabled");
  assert.equal((await sqlRow('UI-NEW')).flash_price_cents,375);
  assert.equal((await sqlRow('UI-NEW')).buy5_enabled,true);
  const editedOffer=await sqlRow('UI-NEW');
  assert.deepEqual([editedOffer.buy_quantity,editedOffer.free_quantity],[4,2]);
  assert.equal((await sqlRow('DEMO-T01')).buy_quantity,null);
  await click('#openPromotions');
  assert.match(await evaluate("document.getElementById('campaignStatus').textContent"),/Buy 3 Free 2/);
  assert.equal(await evaluate("document.getElementById('bulkPromotion').value"),'buy5');
  await click('#endCampaign');
  await waitFor("document.getElementById('campaignStatus').textContent==='Flash Sale is off'");
  await click('#promotionsDialog [data-close]');
  checks.push('item editor saves its own buy and free quantities while campaign defaults remain unchanged');
  await click(action('UI-NEW','edit'));
  assert.equal(await evaluate("document.getElementById('productFlash').value"),'3.75');
  assert.equal(await evaluate("document.getElementById('productBuyQuantity').value"),'4');
  await fill({productFlashEnabled:false,productBuy5:false});
  await submit('productForm');
  await waitFor("!document.getElementById('productDialog').open && !document.getElementById('newProduct').disabled");
  assert.equal((await sqlRow('UI-NEW')).flash_price_cents,null);
  assert.equal((await sqlRow('UI-NEW')).buy5_enabled,false);
  checks.push('merchandise editor saves and removes a special price and per-item Buy X Free Y participation');
  assert.equal((await sqlRow('DEMO-T01')).buy5_enabled,true);
  checks.push('filter Flash Sale products and apply a custom price in bulk while held or inactive items stay unavailable');

  let bulkRequests=0;
  preview.faults.afterRpc=async({name,args,result,response})=>{
    if(name==='pos_admin_mutate'&&result.status==='applied'&&args.p_data?.flash_price_cents!=null&&++bulkRequests===2){
      response.writeHead(200).end('<html>interrupted batch response</html>');
      return true;
    }
    return false;
  };
  await click('#openPromotions');await fill({specialPrice:'3.50'});await click('#selectEligible');await click('#enablePromotion');
  await waitFor("!document.getElementById('promotionsDialog').open && !document.getElementById('retryAdmin').disabled");
  assert.match(await evaluate("document.getElementById('adminNotice').textContent"),/1 of \d+ changes confirmed/);
  assert.equal(bulkRequests,2);
  const beforeRetry=(await preview.database.owner.query("select count(*)::int as count from pos_private.products where flash_price_cents is not null")).rows[0].count;
  assert.equal(beforeRetry,2);
  await click('#retryAdmin');
  await waitFor("document.getElementById('adminPending').classList.contains('hidden') && !document.getElementById('newProduct').disabled");
  const afterRetry=(await preview.database.owner.query("select count(*)::int as count from pos_private.products where flash_price_cents is not null")).rows[0].count;
  assert.equal(afterRetry,2);
  preview.faults.afterRpc=null;
  checks.push('an interrupted bulk change stops the batch and safely retries the same item');

  for(const width of [1440,768,390,320]){
    await browser.viewport(width);await browser.noOverflow('Admin list '+width);await browser.snapshot(width+'-admin-list');
    await click('#openPromotions');await browser.noOverflow('Promotions '+width);await click('#promotionsDialog [data-close]');
    await click(action('UI-NEW','edit'));await browser.noOverflow('Admin editor '+width);await browser.snapshot(width+'-admin-edit');
    await evaluate("document.getElementById('productDialog').scrollTop=document.getElementById('productDialog').scrollHeight");
    assert.equal(await evaluate("(()=>{const button=document.getElementById('saveProduct').getBoundingClientRect(),dialog=document.getElementById('productDialog').getBoundingClientRect();return button.bottom<=dialog.bottom&&button.top>=dialog.top})()"),true);
    await browser.snapshot(width+'-admin-edit-footer');await click('#productDialog [data-close]');
    await click(action('UI-NEW','set_active'));await browser.noOverflow('Admin availability '+width);await click('#stockDialog [data-close]');
    await click(action('UI-NEW','history'));await waitFor("document.getElementById('historyEntries').textContent.includes('Fictional shipment')");await browser.noOverflow('Admin history '+width);await browser.snapshot(width+'-admin-history');await click('#historyDialog [data-close]');
  }
  checks.push('Admin list/editor/stock/history responsive at 1440, 768, 390 and 320 pixels');
  await click(action('DEMO-B01','edit'));await pickPhoto('#205da0');await submit('productForm');
  await waitFor("!document.getElementById('productDialog').open && !document.getElementById('newProduct').disabled");
  await click(action('DEMO-B01','edit'));await pickPhoto('#b65418');await submit('productForm');
  await waitFor("!document.getElementById('productDialog').open && !document.getElementById('newProduct').disabled");
  assert.equal((await sqlRow('DEMO-B01')).photo_revision,2);
  await waitFor("document.querySelector('[data-product=\"DEMO-B01\"] img')?.src.startsWith('data:image/jpeg;base64,')");

  await click(action('UI-NEW','edit'));
  await fill({productCode:'  demo-b01  '});await submit('productForm');
  await waitFor("document.getElementById('productError').textContent.includes('Item code already exists')");
  assert.ok(await sqlRow('UI-NEW'));
  await fill({productCode:'UI-RENAMED'});await submit('productForm');
  await waitFor("!document.getElementById('productDialog').open && document.querySelector('[data-product=\"UI-RENAMED\"]')");
  await click(action('UI-RENAMED','history'));
  await waitFor("document.getElementById('historyEntries').textContent.includes('UI-NEW → UI-RENAMED')");
  await click('#historyDialog [data-close]');
  assert.equal((await sqlRow('UI-RENAMED')).photo_revision,1);
  checks.push('Admin blocks case-insensitive duplicates, renames merchandise and shows the original code in history');

  assert.equal(await evaluate("document.querySelector('[data-code=\"UI-RENAMED\"][data-action=\"delete\"]')"),null);
  await click(action('UI-EMPTY','delete'));
  await waitFor("document.getElementById('actionDialog').open && document.getElementById('actionTitle').textContent.includes('UI-EMPTY')");
  await evaluate(`new Promise(resolve=>{
    const dialog=document.getElementById('actionDialog');
    dialog.addEventListener('close',()=>resolve(),{once:true});
    dialog.querySelector('[value="cancel"]').click();
  })`);
  assert.ok(await sqlRow('UI-EMPTY'));
  preview.faults.afterRpc=async({name,args,result,response})=>{
    if(name==='pos_admin_mutate'&&args.p_action==='delete'&&result.deleted){response.writeHead(200).end('{');return true;}
    return false;
  };
  await click(action('UI-EMPTY','delete'));
  await waitFor("document.getElementById('actionDialog').open");
  await click('#actionDialog [value="accept"]');
  await waitFor("!document.getElementById('checkAdmin').disabled && !document.getElementById('adminPending').classList.contains('hidden')");
  assert.equal(await sqlRow('UI-EMPTY'),undefined);
  preview.faults.afterRpc=null;
  await click('#checkAdmin');
  await waitFor("document.getElementById('adminPending').classList.contains('hidden') && !document.querySelector('[data-product=\"UI-EMPTY\"]')");
  await click('#allHistory');
  await waitFor("document.getElementById('historyEntries').textContent.includes('UI-EMPTY · Deleted')");
  await click('#historyDialog [data-close]');
  checks.push('Admin confirms unused merchandise deletion, preserves the audit trail and recovers a lost response');

  await preview.database.owner.query("update pos_private.admin_sessions set expires_at=now()-interval '1 second'");
  await click('#refreshAdmin');await waitFor("!document.getElementById('adminGate').classList.contains('hidden')");await unlock();
  await click('#lockAdmin');await waitFor("!document.getElementById('adminGate').classList.contains('hidden')");
  await waitFor("document.getElementById('adminApp').classList.contains('hidden')");
  for(let i=0;i<40;i++){if((await preview.database.owner.query('select count(*)::int as n from pos_private.admin_sessions')).rows[0].n===0)break;await new Promise(resolve=>setTimeout(resolve,50));}
  assert.equal((await preview.database.owner.query('select count(*)::int as n from pos_private.admin_sessions')).rows[0].n,0);
  await browser.snapshot('320-admin-locked');checks.push('server expiry and explicit Lock Admin revoke access');
  await browser.navigate('/index.html');await waitFor("document.querySelectorAll('.product').length===6");
  await waitFor("document.querySelector('.product[data-code=\"DEMO-B01\"] img')?.src.startsWith('data:image/jpeg;base64,')");
  await click('.product[data-code="DEMO-B01"]');
  await waitFor("document.querySelector('#cartLines img')?.src.startsWith('data:image/jpeg;base64,')");
  await click('[data-tab="inventory"]');
  await waitFor("document.querySelector('#stockRows img[data-photo-code=\"UI-RENAMED\"]')?.src.startsWith('data:image/jpeg;base64,')");
  checks.push('Admin creates and replaces photos, and checkout, order and inventory load the uploaded JPEG');
  assert.equal(await evaluate("document.querySelector('[data-code=\"UI-RENAMED\"]')===null"),true);
  assert.equal(await evaluate("document.getElementById('promo').value"),'none');
  assert.equal(await evaluate("document.querySelector('#approvePromotion')===null"),true);
  checks.push('cashier still opens normally with simple promotions and hidden inactive inventory');
  const shop=await preview.database.rpc('pos_login',{p_pin:preview.credentials.shopPin});
  const admin=await preview.database.rpc('pos_admin_login',{p_token:shop.token,p_admin:preview.credentials.adminPin});
  const priorSale=await preview.database.rpc('pos_checkout',{p_token:shop.token,p_id:crypto.randomUUID(),p_day:1,
    p_cashier:'Fictional code reuse cashier',p_payment:'Cash',p_promotion:'none',p_expected_total:600,
    p_items:[{code:'DEMO-B01',qty:1}]});
  assert.equal(priorSale.status,'completed');
  await click('[data-tab="sales"]');
  await waitFor("document.getElementById('salesRows').textContent.includes('DEMO-B01')");
  const renameItem=async(code,next)=>{
    const item=await sqlRow(code);
    const result=await preview.database.rpc('pos_admin_mutate',{p_token:shop.token,p_admin_token:admin.token,
      p_id:crypto.randomUUID(),p_action:'edit',p_code:code,p_expected_version:item.version,
      p_data:{code:next,product_id:item.product_id},p_reason:'Fictional item code correction'});
    assert.equal(result.status,'applied',result.error);
  };
  await renameItem('DEMO-B01','DEMO-RECODED');
  await renameItem('DEMO-W01','DEMO-B01');
  await waitFor("document.getElementById('salesRows').textContent.includes('DEMO-RECODED')",12000);
  await click('[data-tab="checkout"]');
  await click('#refresh');
  await waitFor("document.querySelector('#cartLines .line b')?.textContent==='DEMO-RECODED'");
  assert.equal(await evaluate("document.querySelectorAll('#cartLines .line').length"),1);
  await waitFor("document.querySelector('#cartLines img')?.src.startsWith('data:image/jpeg;base64,')");
  assert.equal(await evaluate("document.querySelector('.product[data-code=\"DEMO-B01\"] img')"),null);
  checks.push('an open cart and its photo follow the original product after its old code is reassigned');

  await browser.navigate('/admin.html');
  await waitFor("!document.getElementById('adminGate').classList.contains('hidden')");
  await unlock();
  await click('#openGachaPool');
  await waitFor("document.querySelectorAll('#gachaPoolItems [data-daily-limit]').length>0");
  for(const width of [1440,768,390,320]){
    await browser.viewport(width,900);
    assert.equal(await evaluate("document.getElementById('gachaPoolDialog').scrollWidth<=document.getElementById('gachaPoolDialog').clientWidth+1"),true);
  }
  await fill({gachaPoolSearch:'DEMO-RECODED'});
  assert.equal(await evaluate("document.querySelectorAll('.gacha-pool-item:not([hidden])').length"),1);
  await evaluate(`for(const field of document.querySelectorAll('#gachaOdds input'))field.value=field.dataset.tier==='badge'?'100':'0';
    for(const field of document.querySelectorAll('#gachaPoolItems [data-prize]'))field.value=field.closest('.gacha-pool-item').hidden?'0':'2';
    document.querySelector('.gacha-pool-item:not([hidden]) [data-daily-limit]').value='1';
    document.querySelector('#gachaOdds input').dispatchEvent(new Event('input',{bubbles:true}));`);
  assert.equal(await evaluate("document.getElementById('gachaOddsTotal').textContent"),'Total 100.00%');
  await submit('gachaPoolForm');
  await waitFor("document.getElementById('gachaPoolStatus').textContent.includes('saved for both games')");
  await browser.media([{name:'prefers-reduced-motion',value:'reduce'}]);
  await browser.navigate('/gacha.html');
  await waitFor("document.getElementById('start')?.disabled===false");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#capsules .capsule')].map(item=>item.dataset.code)"),['DEMO-RECODED']);
  preview.faults.afterRpc=async({name,response})=>{
    if(name!=='pos_gacha_draw')return false;
    preview.faults.afterRpc=null;
    response.writeHead(200).end('<html>lost prize response</html>');return true;
  };
  await click('#start');
  await waitFor("document.getElementById('stockStatus').textContent.includes('Draw not confirmed')");
  await browser.navigate('/gacha.html?game=door');
  await waitFor("document.getElementById('result')?.dataset.code==='DEMO-RECODED'");
  await click('#next');
  await waitFor("document.getElementById('start')?.disabled===false");
  await click('#start');
  await waitFor("!document.getElementById('result').hidden && document.getElementById('result').dataset.code==='DEMO-RECODED'");
  assert.equal(await evaluate("document.querySelector('#reelTrack .reel-card[data-code=DEMO-RECODED]')!==null"),true);
  const prize=await sqlRow('DEMO-RECODED');
  const checkoutPrize=()=>preview.database.rpc('pos_checkout',{p_token:shop.token,p_id:crypto.randomUUID(),p_day:1,
    p_cashier:'Fictional Gacha cashier',p_payment:'Cash',p_promotion:'gacha',p_expected_total:500,
    p_items:[{code:prize.code,product_id:prize.product_id,qty:1}]});
  assert.equal((await checkoutPrize()).status,'completed');
  await click('#next');
  await waitFor("document.getElementById('stockStatus').textContent.includes('Daily prize limits reached')");
  await preview.database.owner.query("update pos_private.sales set created_at=clock_timestamp()-interval '1 day' where promotion='gacha'");
  assert.equal((await checkoutPrize()).status,'completed');
  await preview.database.owner.query("update pos_private.sales set created_at=clock_timestamp()-interval '1 day' where promotion='gacha' and created_at>clock_timestamp()-interval '1 hour'");
  await click('#refresh');
  await waitFor("document.getElementById('stockStatus').textContent.includes('Missing prizes: Badge')");
  checks.push('responsive Admin Gacha limits, shared daily usage, award recovery across games, next-day availability and depletion');
  const poolAuth={p_token:shop.token,p_admin_token:admin.token};
  const pool=await preview.database.rpc('pos_admin_gacha_pool',poolAuth);
  await preview.database.rpc('pos_admin_save_gacha_pool',{...poolAuth,p_id:crypto.randomUUID(),p_version:pool.version,
    p_odds:{grand:0,set:0,scarf:100,badge:9900,tattoo:0,wristband:0,bag:0},
    p_items:[{product_id:prize.product_id,remaining:2,daily_limit:1},{product_id:(await sqlRow('DEMO-S01')).product_id,remaining:9}],
    p_reason:'Fictional ten-roll test'});
  await click('#refresh');
  await waitFor("!document.getElementById('startRound').disabled");
  preview.faults.afterRpc=async({name,response})=>{
    if(name!=='pos_gacha_draw_round')return false;
    preview.faults.afterRpc=null;
    response.writeHead(200).end('<html>lost round response</html>');return true;
  };
  await click('#startRound');
  await waitFor("document.getElementById('stockStatus').textContent.includes('Draw not confirmed')");
  await browser.navigate('/gacha.html');
  await waitFor("!document.getElementById('roundResult').hidden && document.querySelectorAll('#roundPrizes li').length===10");
  assert.equal(await evaluate("[...document.querySelectorAll('#roundPrizes code')].filter(item=>item.textContent==='DEMO-RECODED').length"),1);
  for(const width of [1440,768,390,320]){
    await browser.viewport(width,900);
    assert.equal(await evaluate("document.getElementById('roundResult').scrollWidth<=document.getElementById('roundResult').clientWidth+1"),true);
  }
  await click('#next');
  await browser.media([{name:'prefers-reduced-motion',value:'no-preference'}]);
  for(const path of ['/gacha.html','/gacha.html?game=door']){
    await browser.navigate(path);
    await waitFor("document.getElementById('startRound')?.disabled===false");
    for(const width of [1440,768,390,320]){
      await browser.viewport(width,900);
      assert.equal(await evaluate(`(()=>{
        const play=document.getElementById('startRound').getBoundingClientRect();
        const start=document.getElementById('start').getBoundingClientRect();
        const joystick=document.querySelector('.joystick').getBoundingClientRect();
        return play.width>0&&play.right<start.left&&play.top<start.bottom&&play.bottom>start.top&&
          (!joystick.width||start.right<joystick.left);
      })()`),true);
    }
    await evaluate(`(()=>{
      window.roundReveals=[];
      window.roundMotions=0;
      const animate=Element.prototype.animate;
      const animatedElement=${JSON.stringify(path.includes('door')?'.door-leaf':'#claw')};
      Element.prototype.animate=function(...args){
        const animation=animate.apply(this,args);
        if(this.matches(animatedElement))window.roundMotions++;
        animation.playbackRate=50;
        return animation;
      };
      const result=document.getElementById('result');
      new MutationObserver(()=>{
        if(!result.hidden)window.roundReveals.push({code:result.dataset.code,
          nextHidden:document.getElementById('next').hidden});
      }).observe(result,{attributes:true,attributeFilter:['hidden']});
    })()`);
    await click('#startRound');
    await waitFor("!document.getElementById('roundResult').hidden && document.querySelectorAll('#roundPrizes li').length===10",18000);
    const sequence=await evaluate("({reveals:window.roundReveals,motions:window.roundMotions,grid:[...document.querySelectorAll('#roundPrizes code')].map(node=>node.textContent)})");
    assert.deepEqual(sequence.reveals,sequence.grid.map(code=>({code,nextHidden:true})));
    assert.equal(sequence.motions,path.includes('door')?10:30);
    await click('#next');
    await waitFor("document.getElementById('startRound')?.disabled===false");
  }
  checks.push('Play 10 sits left of Start on both games at desktop, tablet and phone widths, with sequential animations and round recovery');
  assert.deepEqual(browser.errors,[]);assert.deepEqual(browser.blocked,[]);
  const report={checks,externalRequests:browser.blocked.length,runtimeErrors:browser.errors.length};await writeFile(artifacts+'results.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}catch(error){if(browser){try{await browser.snapshot('failure')}catch{}}throw error;}
finally{await browser?.close();await preview.close();}
