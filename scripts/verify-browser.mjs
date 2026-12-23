import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {access,mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPreviewServer} from './serve.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
function parseCsv(text){
  const rows=[];let row=[],field='',quoted=false;
  text=text.replace(/^\uFEFF/,'');
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(ch==='"'){
      if(quoted&&text[i+1]==='"'){field+='"';i++;}else quoted=!quoted;
    }else if(ch===','&&!quoted){row.push(field);field='';}
    else if((ch==='\r'||ch==='\n')&&!quoted){
      if(ch==='\r'&&text[i+1]==='\n')i++;
      row.push(field);rows.push(row);row=[];field='';
    }else field+=ch;
  }
  assert.equal(quoted,false,'CSV contains an unterminated quoted field');
  if(field||row.length){row.push(field);rows.push(row);}
  const [headers,...data]=rows;
  return {headers,rows:data.map(values=>{assert.equal(values.length,headers.length);return Object.fromEntries(headers.map((header,i)=>[header,values[i]]))})};
}
const candidates=[process.env.POS_CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean);
let executable;
for(const candidate of candidates){try{await access(candidate);executable=candidate;break}catch{}}
if(!executable)throw Error('Chrome was not found. Set POS_CHROME_PATH to an installed Chrome/Chromium executable.');
const profile=await mkdtemp(join(tmpdir(),'carnival-pos-browser-'));
const artifacts=join(root,'artifacts','browser');await mkdir(artifacts,{recursive:true});
const server=createPreviewServer({demo:true});server.listen(0,'127.0.0.1');await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
const browser=spawn(executable,['--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions',
  '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
let ws,send;
const checks=[],errors=[],blocked=[],downloads=new Map();
try{
  let active;
  for(let i=0;i<100;i++){
    try{active=await readFile(join(profile,'DevToolsActivePort'),'utf8');break}catch{}
    if(browser.exitCode!==null)throw Error('Headless Chrome exited before starting.');
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(!active)throw Error('Headless Chrome did not expose its debugging endpoint.');
  const [port,endpoint]=active.trim().split(/\r?\n/);
  ws=new WebSocket('ws://127.0.0.1:'+port+endpoint);await once(ws,'open');
  const pending=new Map();let sequence=0;
  send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
    const id=++sequence,timeout=setTimeout(()=>{pending.delete(id);reject(Error('Timed out: '+method))},10000);
    pending.set(id,{resolve,reject,timeout});ws.send(JSON.stringify({id,method,params,sessionId}));
  });
  ws.addEventListener('message',event=>{
    const message=JSON.parse(event.data),waiter=pending.get(message.id);
    if(waiter){clearTimeout(waiter.timeout);pending.delete(message.id);message.error?waiter.reject(Error(JSON.stringify(message.error))):waiter.resolve(message.result);}
    if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.text+' '+(message.params.exceptionDetails.exception?.description||''));
    if(message.method==='Browser.downloadWillBegin')downloads.set(message.params.guid,{name:message.params.suggestedFilename,state:'starting'});
    if(message.method==='Browser.downloadProgress'&&downloads.has(message.params.guid))downloads.get(message.params.guid).state=message.params.state;
    if(message.method==='Fetch.requestPaused'){
      const allowed=message.params.request.url.startsWith(base+'/')||message.params.request.url.startsWith('blob:'+base+'/');
      if(!allowed)blocked.push(message.params.request.url);
      send(allowed?'Fetch.continueRequest':'Fetch.failRequest',{requestId:message.params.requestId,...(allowed?{}:{errorReason:'BlockedByClient'})},message.sessionId).catch(error=>errors.push(error.message));
    }
  });
  const {targetId}=await send('Target.createTarget',{url:'about:blank'});
  const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
  await send('Runtime.enable',{},sessionId);await send('Page.enable',{},sessionId);
  // Requests outside this isolated preview are blocked before they leave Chrome.
  await send('Fetch.enable',{patterns:[{urlPattern:'*'}]},sessionId);
  const exportDirectory=await mkdtemp(join(artifacts,'exports-'));
  await send('Browser.setDownloadBehavior',{behavior:'allowAndName',downloadPath:exportDirectory,eventsEnabled:true});
  const evaluate=async expression=>{
    const result=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},sessionId);
    if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor=async expression=>{
    for(let i=0;i<100;i++){if(await evaluate(expression))return;await new Promise(resolve=>setTimeout(resolve,50));}
    throw Error('Browser condition was not met: '+expression);
  };
  const click=async selector=>{await evaluate('document.querySelector('+JSON.stringify(selector)+').click()')};
  const closeAction=async value=>{
    await waitFor("document.getElementById('actionDialog')?.open");
    await evaluate(`new Promise(resolve=>{
      const dialog=document.getElementById('actionDialog');
      dialog.addEventListener('close',()=>resolve(),{once:true});
      dialog.querySelector('[value="'+${JSON.stringify(value)}+'"]').click();
    })`);
  };
  const snapshot=async name=>{
    const {data}=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true},sessionId);
    await writeFile(join(artifacts,name+'.png'),Buffer.from(data,'base64'));
  };
  const download=async(selector,name)=>{
    const previous=new Set(downloads.keys());
    await click(selector);
    for(let i=0;i<100;i++){
      const downloaded=[...downloads].find(([guid,item])=>!previous.has(guid)&&item.name===name&&item.state==='completed');
      if(downloaded){
        const bytes=await readFile(join(exportDirectory,downloaded[0]));
        assert.deepEqual([...bytes.subarray(0,3)],[0xef,0xbb,0xbf],'CSV should include its UTF-8 BOM');
        return parseCsv(bytes.toString('utf8'));
      }
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error('CSV download did not complete: '+name);
  };

  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    const RealDate = Date;
    window.testDate = new URLSearchParams(location.search).has('mock')
      ? sessionStorage.getItem('mockDate') ?? '2026-12-22T15:59:59Z'
      : '2026-12-20T12:00:00Z';
    window.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [window.testDate])); }
    };
  `},sessionId);
  await send('Page.navigate',{url:base+'/?demo=1'},sessionId);
  await waitFor("document.querySelectorAll('.product').length===6");
  assert.equal(await evaluate("document.getElementById('catalogCount').textContent"),'6 of 6 merchandise items');
  await evaluate("document.getElementById('category').value='Badges';document.getElementById('category').dispatchEvent(new Event('change'))");
  assert.equal(await evaluate("document.getElementById('catalogCount').textContent"),'1 of 6 merchandise items');
  await evaluate("document.getElementById('search').value='no matches';document.getElementById('search').dispatchEvent(new Event('input'))");
  assert.equal(await evaluate("document.getElementById('catalogCount').textContent"),'0 of 6 merchandise items');
  await evaluate(`for(const [id,event] of [['search','input'],['category','change']]){
    const field=document.getElementById(id);field.value='';field.dispatchEvent(new Event(event));
  }`);
  assert.equal(await evaluate("document.getElementById('catalogCount').textContent"),'6 of 6 merchandise items');
  checks.push('checkout merchandise count updates with search and filters');
  assert.equal(await evaluate("document.getElementById('orderDate').value"),'2026-12-20');
  await evaluate("document.getElementById('orderDate').value='2026-12-23';document.getElementById('orderDate').dispatchEvent(new Event('change'))");
  assert.match(await evaluate("document.getElementById('connection').textContent"),/DEMO/);
  await click('[data-code="DEMO-B01"]');
  await click('#clear');
  await waitFor("document.getElementById('actionDialog')?.open");
  assert.equal(await evaluate("document.activeElement.textContent"),'Keep basket');
  await closeAction('cancel');
  assert.equal(await evaluate("document.getElementById('cartCount').textContent"),'1');
  await click('#gacha');
  await waitFor("document.getElementById('actionDialog').open");
  assert.equal(await evaluate("document.getElementById('gacha').checked"),false);
  await evaluate("document.getElementById('actionDialog').addEventListener('close',()=>{window.escapeClosed=true},{once:true})");
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
  await waitFor("window.escapeClosed===true");
  assert.equal(await evaluate("document.getElementById('cartCount').textContent"),'1');
  await click('#gacha');
  await closeAction('accept');
  await waitFor("document.getElementById('gacha').checked && document.getElementById('cartCount').textContent==='0'");
  assert.equal(await evaluate("document.getElementById('catalogCount').textContent"),'5 of 6 merchandise items');
  await click('#gacha');
  await click('[data-code="DEMO-B01"]');
  await click('#clear');
  await closeAction('accept');
  await waitFor("document.getElementById('cartCount').textContent==='0'");
  checks.push('clear basket and switch mode dialogs preserve the basket on dismissal and clear only on confirmation');
  await evaluate("document.getElementById('cashier').value='Fictional browser counter'; for(let i=0;i<5;i++)document.querySelector('[data-code=\"DEMO-B01\"]').click()");
  assert.equal(await evaluate("document.getElementById('total').textContent"),'RM27.00');
  assert.equal(await evaluate("document.getElementById('promo').value"),'mix');
  assert.match(await evaluate("document.getElementById('promo').selectedOptions[0].textContent"),/Auto/);
  await evaluate("for(let i=0;i<2;i++)document.querySelector('.product[data-code=\"DEMO-S01\"]').click()");
  assert.equal(await evaluate("document.getElementById('promo').value"),'mix_scarf');
  assert.equal(await evaluate("document.getElementById('total').textContent"),'RM62.00');
  await click('.product[data-code="DEMO-S01"]');
  assert.equal(await evaluate("document.getElementById('promo').value"),'mix_scarf');
  assert.equal(await evaluate("document.getElementById('total').textContent"),'RM75.00');
  assert.match(await evaluate("document.getElementById('promoBreakdown').textContent"),/3 for RM48\.00/);
  await evaluate("for(let i=0;i<3;i++)document.querySelector('#cartLines [data-action=minus][data-code=\"DEMO-S01\"]').click()");
  assert.equal(await evaluate("document.getElementById('promo').value"),'mix');
  assert.equal(await evaluate("document.querySelector('#approvePromotion, #promoApprovalStatus, #useRecommended')"),null);
  assert.equal(await evaluate("document.getElementById('complete').disabled"),false);
  await evaluate("document.getElementById('promo').value='none';document.getElementById('promo').dispatchEvent(new Event('change'));document.querySelector('[data-code=\"DEMO-B01\"]').click()");
  assert.equal(await evaluate("document.getElementById('promo').value"),'none');
  assert.equal(await evaluate("document.getElementById('promoBreakdown').hidden"),true);
  await evaluate("document.getElementById('promo').value='mix';document.getElementById('promo').dispatchEvent(new Event('change'))");
  await click('[data-code="DEMO-B01"]');
  assert.equal(await evaluate("document.getElementById('complete').disabled"),false);
  await click('[data-code="DEMO-B01"]');
  assert.equal(await evaluate("document.getElementById('complete').disabled"),false);
  assert.equal(await evaluate("document.getElementById('promo').value"),'mix');
  assert.equal(await evaluate("document.getElementById('total').textContent"),'RM44.00');
  await evaluate("document.getElementById('promo').value='auto';document.getElementById('promo').dispatchEvent(new Event('change'))");
  assert.equal(await evaluate("document.getElementById('promo').value"),'mix');
  assert.match(await evaluate("document.getElementById('promo').selectedOptions[0].textContent"),/Auto/);
  assert.equal(await evaluate("document.getElementById('total').textContent"),'RM44.00');
  await evaluate("for(let i=0;i<2;i++)document.querySelector('.product[data-code=\"DEMO-S01\"]').click()");
  assert.equal(await evaluate("document.getElementById('promo').value"),'mix_scarf');
  assert.equal(await evaluate("document.getElementById('total').textContent"),'RM79.00');
  assert.doesNotMatch(await evaluate("document.getElementById('checkout').innerText"),/Best saving:|Verify payment before completing a sale/);
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:1000,deviceScaleFactor:1,mobile:true},sessionId);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#promoBreakdown > div')].map(row=>[
    row.querySelector('dt').firstChild.nodeValue,row.querySelector('small').textContent,row.querySelector('dd').textContent
  ])`),[
    ['Mix & Match','5 for RM27.00 · 3 for RM17.00','−RM4.00'],
    ['Scarf bundle','2 for RM35.00','−RM5.00'],
  ]);
  assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"),true);
  await evaluate("document.getElementById('complete').click();document.getElementById('complete').click()");
  assert.equal(await evaluate("document.querySelector('#actionDialog .receipt-total').textContent"),'Total payableRM79.00');
  assert.equal(await evaluate("document.querySelectorAll('#actionDialog .receipt-items li').length"),2);
  assert.match(await evaluate("document.querySelector('#actionDialog .receipt-amounts').textContent"),/DiscountRM9\.00/);
  assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('demoState')||'{}').sales?.length??0"),0);
  assert.equal(await evaluate("document.getElementById('receiptDialog').open"),false);
  await snapshot('320-payment-confirmation');
  await closeAction('cancel');
  assert.equal(await evaluate("document.getElementById('cartCount').textContent"),'10');
  await evaluate("document.getElementById('received').value='80'");
  await click('#complete');
  await closeAction('accept');
  await waitFor("document.getElementById('checkoutStatus').textContent.includes('Sale confirmed')");
  assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('demoState')).sales.length"),1);
  assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('demoState')).sales[0].promotion"),'mix_scarf');
  assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('demoState')).products.find(p=>p.code==='DEMO-B01').stock"),112);
  await waitFor("document.getElementById('receiptDialog').open && document.querySelector('.receipt-items')");
  const receiptAmounts=()=>evaluate("Object.fromEntries([...document.querySelectorAll('#receiptDialog .receipt-amounts div')].map(row=>[row.querySelector('dt').textContent,row.querySelector('dd').textContent]))");
  assert.deepEqual(await receiptAmounts(),{
    Subtotal:'RM88.00',Promotion:'Mix & Match · Scarf bundle',Discount:'RM9.00','Total paid':'RM79.00','Cash received':'RM80.00',Change:'RM1.00',
  });
  assert.equal(await evaluate("document.querySelectorAll('.receipt-items li').length"),2);
  assert.match(await evaluate("document.querySelector('.receipt-meta').textContent"),/CS-01-001.*Cash/);
  assert.equal(await evaluate("document.getElementById('receiptDialog').scrollWidth<=document.getElementById('receiptDialog').clientWidth"),true);
  await snapshot('320-checkout-receipt');
  await click('#closeReceipt');
  await click('#viewReceipt');
  await waitFor("document.getElementById('receiptDialog').open");
  await click('#closeReceipt');
  checks.push('checkout receipt shows line items, discounts, payment, cash received, change and transaction number at 320px');
  checks.push('Confirm payment shows merchandise and the payable total before the sale is submitted');
  checks.push('repeatable Mix & Match, combined scarf bundle, manual selection, automatic mode, repeated clicks');

  for(const width of [1440,768,390,320]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<641},sessionId);
    for(const tab of ['checkout','inventory','sales','reports']){
      await click('[data-tab="'+tab+'"]');
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      const metrics=await evaluate('({viewport:innerWidth,pageWidth:document.documentElement.scrollWidth,visible:!document.getElementById('+JSON.stringify(tab)+').classList.contains("hidden")})');
      assert.ok(metrics.visible);assert.ok(metrics.pageWidth<=metrics.viewport,'Overflow: '+width+' '+tab);
      if([1440,768,390].includes(width)&&['checkout','reports'].includes(tab))await snapshot(width+'-'+tab);
    }
    checks.push('all four tabs at '+width+'px');
  }

  await click('[data-tab="sales"]');
  assert.match(await evaluate("document.querySelector('.sale-card details p').textContent"),/Mix & Match · Scarf bundle/);
  await click('.cancel');
  await waitFor("document.getElementById('cancelSaleDialog').open");
  assert.equal(await evaluate("document.getElementById('cancelSalePin').type"),'password');
  await click('#keepSale');
  await click('.cancel');
  await evaluate("document.getElementById('cancelSaleReason').value='Fictional test only';document.getElementById('cancelSalePin').value='demo-pin'");
  await click('#confirmCancelSale');
  await waitFor("JSON.parse(sessionStorage.getItem('demoState')).sales[0].status==='cancelled'");
  assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('demoState')).products.find(p=>p.code==='DEMO-B01').stock"),120);
  checks.push('fictional demo cancellation restores stock');

  await evaluate(`(()=>{
    const state=JSON.parse(sessionStorage.getItem('demoState'));
    state.products.find(p=>p.code==='DEMO-S01').name='Scarf, "测试"\\nFictional';
    state.products.push({code:'TEST-HELD',name:'Fictional pending, "未知"',category:'Test',collection:'Test',price_cents:null,cost_cents:null,stock:7,opening_stock:7,pending:true});
    state.products.push({code:'TEST-UNKNOWN-COST',name:'Fictional unknown cost',category:'Badges',collection:'Test',price_cents:600,cost_cents:null,stock:2,opening_stock:2});
    sessionStorage.setItem('demoState',JSON.stringify(state));
    document.getElementById('refresh').click();
  })()`);
  await waitFor("document.querySelectorAll('.product').length===7");
  assert.equal(await evaluate("document.querySelector('[data-code=\"TEST-HELD\"]')===null"),true);
  const makeSale=async({day,cashier,payment,items,gacha=false,total})=>{
    await click('[data-tab="checkout"]');
    const previous=await evaluate("JSON.parse(sessionStorage.getItem('demoState')).sales.length");
    await evaluate(`(()=>{
      document.getElementById('orderDate').value=${JSON.stringify('2026-12-'+(22+day))};
      document.getElementById('orderDate').dispatchEvent(new Event('change'));
      document.getElementById('cashier').value=${JSON.stringify(cashier)};
      document.getElementById('payment').value=${JSON.stringify(payment)};
      document.getElementById('payment').dispatchEvent(new Event('change'));
      if(document.getElementById('gacha').checked!==${gacha})document.getElementById('gacha').click();
      for(const [code,qty] of ${JSON.stringify(items)})for(let i=0;i<qty;i++)document.querySelector('[data-code="'+code+'"]').click();
    })()`);
    assert.equal(await evaluate("document.getElementById('total').textContent"),total);
    if(gacha) {
      assert.equal(await evaluate("document.getElementById('promo').value"),'gacha');
      assert.doesNotMatch(await evaluate("document.getElementById('notice').textContent"),/Probabilities:/);
    }
    assert.equal(await evaluate("document.getElementById('complete').disabled"),false);
    await click('#complete');
    await closeAction('accept');
    await waitFor("JSON.parse(sessionStorage.getItem('demoState')).sales.length==="+(previous+1)+" && document.getElementById('cartCount').textContent==='0'");
    await waitFor("document.getElementById('receiptDialog').open");
    await click('#closeReceipt');
  };
  await makeSale({day:2,cashier:'@Counter, "测试"',payment:'Cash',items:[['DEMO-B01',3]],total:'RM17.00'});
  await makeSale({day:3,cashier:'Fictional QR counter',payment:'DuitNow QR',items:[['DEMO-S01',2],['DEMO-F02',1]],total:'RM40.00'});
  await makeSale({day:4,cashier:'Fictional bank counter',payment:'Bank Transfer',gacha:true,items:[['DEMO-B01',1]],total:'RM5.00'});
  await click('[data-tab="reports"]');
  const metrics=await evaluate("Object.fromEntries([...document.querySelectorAll('#metrics .metric')].map(el=>[el.querySelector('small').textContent,el.querySelector('strong').textContent]))");
  assert.deepEqual(metrics,{'Net revenue':'RM62.00','Transactions':'3','Units sold':'7','Available stock':'485',
    'Discounts':'RM7.00','Recorded opening cost only':'RM1710.00','Revenue less partial recorded cost':'RM-1648.00','Gacha sales':'RM5.00'});
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#daily .bar-row b')].map(el=>el.textContent)"),['RM0.00','RM17.00','RM40.00','RM5.00']);
  assert.deepEqual(await evaluate("Object.fromEntries([...document.querySelectorAll('#topItems .top-line')].map(el=>[el.querySelector('span').textContent,el.querySelector('b').textContent]))"),{'DEMO-B01':'4 sold','DEMO-S01':'2 sold','DEMO-F02':'1 sold'});
  await snapshot('320-reports-with-sales');
  checks.push('reports: completed/cancelled totals, all camp days, discounts, gacha, stock, partial cost and top items');

  await click('[data-tab="inventory"]');
  await waitFor("document.querySelectorAll('#stockRows tr').length===8");
  const stockExport=await download('#stockCsv','carnival-stock.csv');
  assert.deepEqual(stockExport.headers,['Code','Item','Category','Opening','Available','Price RM','Pending']);
  assert.equal(stockExport.rows.length,8);
  const held=stockExport.rows.find(row=>row.Code==='TEST-HELD');
  assert.equal(held['Price RM'],'');assert.equal(held.Pending,'true');assert.equal(held.Available,'7');
  assert.equal(stockExport.rows.find(row=>row.Code==='DEMO-S01').Item,'Scarf, "测试"\nFictional');
  assert.equal(stockExport.rows.filter(row=>row.Pending!=='true').reduce((sum,row)=>sum+Number(row.Available),0),485);
  await click('[data-tab="sales"]');
  await evaluate("document.getElementById('historyDay').value='2';document.getElementById('historyDay').dispatchEvent(new Event('change'))");
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),1);
  const filterHistory=async(id,value,event='change')=>evaluate(`(()=>{
    const field=document.getElementById(${JSON.stringify(id)});
    field.value=${JSON.stringify(value)};
    field.dispatchEvent(new Event(${JSON.stringify(event)}));
  })()`);
  await filterHistory('historyPayment','DuitNow QR');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),0);
  await filterHistory('historyDay','3');
  assert.match(await evaluate("document.querySelector('#salesRows .sale-card').textContent"),/DuitNow QR/);
  await filterHistory('historySearch','Fictional bank counter','input');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),0);
  await filterHistory('historyDay','');
  await filterHistory('historyPayment','Bank Transfer');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),1);
  await filterHistory('historySearch','','input');
  await filterHistory('historyPayment','Cash');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),2);
  assert.equal(await evaluate("document.getElementById('historyCompletedTotal').textContent"),'RM17.00');
  assert.equal(await evaluate("document.getElementById('historyCancelledTotal').textContent"),'RM79.00');
  await filterHistory('historyStatus','cancelled');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),1);
  assert.equal(await evaluate("document.getElementById('historyCompletedSummary').hidden"),true);
  assert.equal(await evaluate("document.getElementById('historyCancelledTotal').textContent"),'RM79.00');
  await filterHistory('historyStatus','completed');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),1);
  assert.equal(await evaluate("document.getElementById('historyCancelledSummary').hidden"),true);
  assert.equal(await evaluate("document.getElementById('historyCompletedTotal').textContent"),'RM17.00');
  await filterHistory('historyDay','1');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),0);
  assert.equal(await evaluate("document.getElementById('historyCompletedTotal').textContent"),'RM0.00');
  await filterHistory('historyStatus','');
  await filterHistory('historyDay','2');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),1);
  for(const period of ['morning','afternoon']){
    await filterHistory('historyTime',period);
    assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),0);
    assert.equal(await evaluate("document.getElementById('historyCompletedTotal').textContent"),'RM0.00');
  }
  await filterHistory('historyTime','night');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),1);
  assert.equal(await evaluate("document.getElementById('historyCompletedTotal').textContent"),'RM17.00');
  await filterHistory('historyTime','');
  await filterHistory('historyCategory','Scarves');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),0);
  await filterHistory('historyCategory','Badges');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),1);
  await filterHistory('historyDay','');
  await filterHistory('historyPayment','');
  await filterHistory('historyCategory','Scarves');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),2);
  assert.equal(await evaluate("document.getElementById('historyCompletedTotal').textContent"),'RM40.00');
  assert.equal(await evaluate("document.getElementById('historyCancelledTotal').textContent"),'RM79.00');
  await filterHistory('historyStatus','completed');
  await filterHistory('historyTime','night');
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),1);
  await filterHistory('historyStatus','');
  await filterHistory('historyCategory','');
  await filterHistory('historyTime','');
  await filterHistory('historyDay','2');
  await filterHistory('historyPayment','Cash');
  checks.push('sales history combines merchandise category, payment, status, day, time and search filters and totals matching sales');
  const salesExport=await download('#salesCsv','carnival-sales.csv');
  assert.deepEqual(salesExport.headers,['Transaction','Time','Order date','Camp day','Cashier','Payment','Promotion','Promotion 2','Promotion 3','Status','Subtotal RM','Discount RM','Total RM','Item code','Item name','Qty','Unit price RM']);
  assert.equal(salesExport.rows.length,6);
  assert.equal(new Set(salesExport.rows.map(row=>row.Transaction)).size,4);
  const cancelled=salesExport.rows.filter(row=>row.Status==='cancelled');
  assert.equal(cancelled.length,2);
  assert.ok(cancelled.every(row=>row.Promotion==='Mix & Match'&&row['Promotion 2']==='Scarf bundle'));
  assert.ok(salesExport.rows.every(row=>row.Transaction==='CS-0'+row['Camp day']+'-001'));
  assert.ok(salesExport.rows.every(row=>row.Time==='2026-12-20 20:00'));
  assert.equal(cancelled.find(row=>row['Total RM'])['Total RM'],'79');
  const completed=salesExport.rows.filter(row=>row.Status==='completed');
  assert.equal(completed.reduce((sum,row)=>sum+Number(row['Total RM']),0),62);
  assert.equal(completed.reduce((sum,row)=>sum+Number(row['Discount RM']),0),7);
  assert.equal(completed.reduce((sum,row)=>sum+Number(row['Subtotal RM']),0),69);
  assert.equal(completed.reduce((sum,row)=>sum+Number(row.Qty),0),7);
  assert.equal(salesExport.rows.find(row=>row['Item code']==='DEMO-S01')['Item name'],'Scarf, "测试"\nFictional');
  assert.equal(salesExport.rows.find(row=>row['Camp day']==='2').Cashier,"'@Counter, \"测试\"");
  assert.deepEqual([...new Set(completed.map(row=>row.Payment))].sort(),['Bank Transfer','Cash','DuitNow QR']);
  const qrRows=completed.filter(row=>row.Payment==='DuitNow QR');
  assert.equal(qrRows.length,2);assert.equal(qrRows.filter(row=>row['Total RM']==='').length,1);
  const exportSummary={stockRows:stockExport.rows.length,salesRows:salesExport.rows.length,transactions:4,completedRevenue:62,completedUnits:7};
  checks.push('downloaded stock/sales CSV: totals, cancelled records, all payment methods, quoting, Unicode, multiline fields and blank unknown prices');

  await click('[data-tab="checkout"]');
  await click('#gacha');
  const demoFlash=enabled=>evaluate(`(()=>{
    const state=JSON.parse(sessionStorage.getItem('demoState'));
    state.products.find(p=>p.code==='DEMO-B01').flash_price_cents=${enabled?500:'null'};
    state.products.find(p=>p.code==='DEMO-S01').flash_price_cents=${enabled?1600:'null'};
    sessionStorage.setItem('demoState',JSON.stringify(state));
    document.getElementById('refresh').click();
  })()`);
  await demoFlash(true);
  await waitFor("!document.getElementById('flashMode').hidden");
  await evaluate("for(let i=0;i<3;i++)document.querySelector('[data-code=\"DEMO-B01\"]').click();for(let i=0;i<2;i++)document.querySelector('[data-code=\"DEMO-S01\"]').click()");
  assert.equal(await evaluate("document.getElementById('promo').value"),'flash');
  assert.equal(await evaluate("document.getElementById('total').textContent"),'RM47.00');
  assert.equal(await evaluate("document.querySelectorAll('#promoBreakdown > div').length"),2);
  assert.equal(await evaluate("document.querySelector('#promo option[value=mix_scarf]')"),null);
  await demoFlash(false);
  await waitFor("document.getElementById('promo').value==='mix_scarf'");
  assert.equal(await evaluate("document.getElementById('total').textContent"),'RM52.00');
  checks.push('multiple Flash Sale prices apply in one basket and both bundles resume after Flash Sale ends');

  // Test the online UI using a wholly fictional in-browser RPC adapter. It cannot
  // contact Supabase: all responses below are generated locally, and Fetch blocks other hosts.
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    if(new URLSearchParams(location.search).has('mock')){
      Object.defineProperty(window,'POS_CONFIG',{get:()=>({supabaseUrl:location.origin,publishableKey:'fictional-only'}),set:()=>{}});
      sessionStorage.setItem('posToken','fictional-session');
      const products=[{code:'2018-F02a',name:'Fictional browser set',category:'Badges',collection:'Test',price_cents:600,cost_cents:400,stock:5,opening_stock:5}];
      window.fetch=async(url,options)=>{
        const name=String(url).split('/').pop(),args=JSON.parse(options.body);
        if(name==='pos_stock')return Response.json(products);
        if(name==='pos_flash_campaign')return Response.json({mode:'off',buy_quantity:5,free_quantity:1,version:1});
        if(name==='pos_sales'){
          if(window.mockHoldSales)await new Promise(resolve=>{window.releaseMockSales=resolve;});
          if(window.mockSalesOffline)return Response.json({message:'Fictional sales connection failed'},{status:503});
          return Response.json(JSON.parse(sessionStorage.getItem('mockSales')||'[]'));
        }
        if(name==='pos_checkout_dated'){
          const sales=JSON.parse(sessionStorage.getItem('mockSales')||'[]');
          let sale=sales.find(s=>s.id===args.p_id);
          if(!sale){sale={id:args.p_id,total_cents:args.p_expected_total,status:'completed',camp_day:args.p_day,order_date:args.p_order_date,cashier:args.p_cashier,payment:args.p_payment,promotion:args.p_promotion,subtotal_cents:600,discount_cents:0,created_at:new Date().toISOString(),lines:[{code:'2018-F02a',name:'Fictional browser set',quantity:1,price_cents:600}]};sales.push(sale);sessionStorage.setItem('mockSales',JSON.stringify(sales));}
          sessionStorage.setItem('mockRequests',JSON.stringify([...JSON.parse(sessionStorage.getItem('mockRequests')||'[]'),args.p_id]));
          if(!sessionStorage.getItem('mockLost')){sessionStorage.setItem('mockLost','yes');return new Response('<html>unreadable</html>');}
          return Response.json({id:sale.id,total_cents:sale.total_cents,status:sale.status});
        }
        throw Error('Unexpected fictional RPC: '+name);
      };
    }
  `},sessionId);
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:1000,deviceScaleFactor:1,mobile:true},sessionId);
  await send('Page.navigate',{url:base+'/?mock=1'},sessionId);
  await waitFor("document.querySelectorAll('.product').length===1");
  assert.deepEqual(await evaluate("({date:document.getElementById('orderDate').value,disabled:document.getElementById('orderDate').disabled})"),{date:'2026-12-22',disabled:false});
  await evaluate("window.testDate='2026-12-22T16:00:00Z';window.dispatchEvent(new Event('focus'))");
  assert.deepEqual(await evaluate("({date:document.getElementById('orderDate').value,disabled:document.getElementById('orderDate').disabled})"),{date:'2026-12-23',disabled:false});
  await evaluate("document.getElementById('orderDate').value='2027-01-15';document.getElementById('orderDate').dispatchEvent(new Event('change'))");
  await evaluate("document.getElementById('cashier').value='Fictional recovery counter';document.querySelector('.product').click();document.getElementById('complete').click()");
  await waitFor("document.querySelector('#actionDialog .receipt-items img')?.naturalWidth>0");
  assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('mockRequests')||'[]').length"),0);
  await closeAction('accept');
  await waitFor("document.getElementById('checkoutStatus').textContent.includes('Do not take payment again')");
  assert.equal(await evaluate("document.getElementById('receiptDialog').open"),false);
  const id=await evaluate("JSON.parse(sessionStorage.getItem('mockRequests'))[0]");
  assert.equal(await evaluate("document.getElementById('clear').disabled"),true);
  assert.ok((await evaluate("document.getElementById('checkoutStatus').textContent")).includes(id));
  await waitFor("document.querySelector('.product img')?.naturalWidth > 0 && document.querySelector('#cartLines img')?.naturalWidth > 0");
  assert.equal(await evaluate("document.querySelector('.order-item b').textContent"),'2018-F02a');
  await snapshot('390-uncertain-checkout');
  await evaluate("sessionStorage.setItem('mockDate','2026-12-23T16:00:00Z')");
  await send('Page.reload',{},sessionId);
  await waitFor("document.getElementById('complete').textContent==='Retry same transaction'");
  assert.equal(await evaluate("document.getElementById('cartCount').textContent"),'1');
  assert.deepEqual(await evaluate("({date:document.getElementById('orderDate').value,disabled:document.getElementById('orderDate').disabled})"),{date:'2027-01-15',disabled:true});
  await evaluate('window.mockHoldSales=true');
  await click('#complete');
  await waitFor("document.getElementById('checkoutStatus').textContent.includes('Sale confirmed')");
  await waitFor("document.getElementById('receiptDialog').open && document.getElementById('receiptContent').textContent.includes('Loading receipt details') && typeof window.releaseMockSales==='function'");
  assert.equal((await receiptAmounts())['Total paid'],'RM6.00');
  await evaluate("window.mockHoldSales=false;window.mockSalesOffline=true;window.releaseMockSales()");
  await waitFor("document.getElementById('receiptDialog').open && !document.getElementById('retryReceipt').hidden");
  assert.equal((await receiptAmounts())['Total paid'],'RM6.00');
  await evaluate('window.mockSalesOffline=false');
  await click('#retryReceipt');
  await waitFor("document.querySelector('.receipt-items img')?.naturalWidth>0");
  assert.match(await evaluate("document.querySelector('.receipt-meta').textContent"),/2027-01-15/);
  await click('#closeReceipt');
  assert.deepEqual(await evaluate("JSON.parse(sessionStorage.getItem('mockRequests'))"),[id,id]);
  assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('mockSales')).length"),1);
  assert.deepEqual(await evaluate("JSON.parse(sessionStorage.getItem('mockSales')).map(s=>[s.camp_day,s.order_date])"),[[0,'2027-01-15']]);
  assert.equal(await evaluate("document.getElementById('orderDate').value"),'2026-12-24');
  checks.push('order date follows Malaysian midnight, accepts a manual date and retains it for pending sales');
  checks.push('unreadable online response, frozen saved basket, page reload, same-ID recovery');
  checks.push('a confirmed receipt retains its total while item details are unavailable and reloads the merchandise photo when retried');
  await click('[data-tab="sales"]');
  await waitFor("document.querySelectorAll('.sale-card').length===1");
  await evaluate(`(()=>{
    const sales=JSON.parse(sessionStorage.getItem('mockSales'));
    const oldSale=sales[0];
    oldSale.status='cancelled';
    sales.unshift({...oldSale,id:'fictional-second-counter',status:'completed',cashier:'Second cashier'});
    sessionStorage.setItem('mockSales',JSON.stringify(sales));
    window.mockSalesOffline=true;
  })()`);
  const previousDownloads=downloads.size;
  await click('#salesCsv');
  await waitFor("!document.getElementById('salesExportError').hidden && !document.getElementById('salesCsv').disabled");
  assert.equal(downloads.size,previousDownloads);
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),1);
  await evaluate('window.mockSalesOffline=false');
  const latestExport=await download('#salesCsv','carnival-sales.csv');
  assert.ok(latestExport.rows.every(row=>row['Order date']==='2027-01-15'&&row['Camp day']===''));
  assert.deepEqual(latestExport.rows.map(row=>[row.Transaction,row.Status]),[
    ['fictional-second-counter','completed'],[id,'cancelled'],
  ]);
  assert.equal(await evaluate("document.getElementById('salesExportError').hidden"),true);
  assert.equal(await evaluate("document.querySelectorAll('.sale-card').length"),2);
  checks.push('sales export reads new sales and cancellations from another cashier and blocks stale downloads on refresh failure');
  assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);
  const report={checks,exports:exportSummary,externalRequests:blocked.length,runtimeErrors:errors.length};
  await writeFile(join(artifacts,'results.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
  await send('Browser.close');
}finally{
  ws?.close();browser.kill();await new Promise(resolve=>server.close(resolve));
  if(dirname(resolve(profile))!==resolve(tmpdir())||!basename(profile).startsWith('carnival-pos-browser-'))throw Error('Unsafe browser cleanup path');
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
