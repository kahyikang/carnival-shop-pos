import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {once} from 'node:events';
import {createPreviewServer} from './serve.mjs';
import {createBrowserSession} from './browser-session.mjs';
import {demoProducts} from '../docs/gacha-pool.js';

const server=createPreviewServer({demo:true});
const serve=server.listeners('request')[0];
const decals=new Set(['doraemon','dorami','suneo','shizuka','gian'].map(name=>'/assets/gacha/'+name+'.png'));
const missingDecals=new Set();
const extraPrizes=144;
let simulateMissingDecals=true;
server.removeListener('request',serve);
server.on('request',(request,response)=>{
  if(decals.has(request.url)&&simulateMissingDecals){
    missingDecals.add(request.url);
    response.writeHead(404).end();
    return;
  }
  if(decals.has(request.url)&&!existsSync(new URL('../docs'+request.url,import.meta.url))){
    response.writeHead(200,{'Content-Type':'image/png'}).end(Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFioAAAAASUVORK5CYII=','base64',
    ));
    return;
  }
  serve(request,response);
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
let browser;
try {
  browser=await createBrowserSession({base,artifacts:'artifacts/gacha-browser'});
  const {navigate,evaluate,click,waitFor,viewport,noOverflow,snapshot}=browser;
  await browser.media([{name:'prefers-reduced-motion',value:'no-preference'}]);
  await browser.init(`
    if (new URLSearchParams(location.search).has('mock')) {
      Object.defineProperty(window,'POS_CONFIG',{get:()=>({supabaseUrl:location.origin,publishableKey:'fictional'}),set:()=>{}});
      sessionStorage.setItem('posToken','fictional-shop');
      window.calls=[];
      window.poolMode='ready';
      window.fetch=async (url,options)=>{
        const name=new URL(url).pathname.split('/').at(-1);
        window.calls.push(name);
        if(JSON.parse(options.body).p_token!=='fictional-shop')throw Error('Unexpected request');
        const photoRevision=window.photoRevision;
        if((name==='pos_item_photo'||name==='pos_item_photo_identified')&&photoRevision){
          const photos=${JSON.stringify(['2016-P02','2014-B04'].map(code=>readFileSync(new URL('../docs/item-photos/'+code+'.jpg',import.meta.url)).toString('base64')))};
          return Response.json(photos[photoRevision-1]);
        }
        if(name!=='pos_stock')throw Error('Unexpected request');
        if(window.poolMode==='offline')throw Error('Fictional network failure');
        const products=${JSON.stringify(demoProducts)}.map(product=>({...product,gacha_prize_tiers:2}));
        if(photoRevision)products[0].photo_revision=photoRevision;
        if(window.prizeIdentity)products[0].product_id=window.prizeIdentity;
        products.push(...Array.from({length:${extraPrizes}},(_,i)=>({
          code:'TEST-GACHA-'+i,name:'Fictional badge '+i,category:'Badges',price_cents:600,stock:2,active:true,
        })));
        if(window.inventoryUpdate){
          Object.assign(products[0],{original_code:'2016-P02',code:window.prizeCodeOverride??'RENAMED-SET',price_cents:4000});
          Object.assign(products[2],{stock:0});
          Object.assign(products[3],{active:false});
          Object.assign(products[${demoProducts.length}],{pending:true});
          Object.assign(products[${demoProducts.length+1}],{price_cents:null});
          products.push({code:'2014-B04',name:'Newly available badge',category:'Badges',price_cents:600,stock:1,active:true});
        }
        return Response.json(window.poolMode==='missing'?products.filter(p=>p.category!=='Scarves'):products);
      };
      crypto.getRandomValues=sample=>{sample[0]=window.gachaTicket??50;return sample;};
    }
  `);
  await navigate('/index.html');
  await waitFor("document.querySelector('#gachaLink')?.getAttribute('href')==='./gacha.html'");
  await navigate('/gacha.html');
  await waitFor("document.getElementById('start')?.disabled===false");
  // Decals load independently of the prize pool.
  for(let attempt=0;attempt<100&&missingDecals.size<decals.size;attempt++){
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.equal(await evaluate("document.querySelectorAll('[data-decal]:not([hidden])').length"),0);
  assert.equal(missingDecals.size,decals.size);
  simulateMissingDecals=false;
  await browser.reload();
  await waitFor("document.getElementById('start')?.disabled===false");
  assert.match(await evaluate("document.getElementById('stockStatus').textContent"),/Demo/);
  assert.equal(await evaluate("document.querySelectorAll('#capsules .capsule').length"),demoProducts.length);
  assert.equal(await evaluate("document.querySelector('.pocket')"),null);
  await waitFor("document.querySelectorAll('#capsules img').length==="+demoProducts.length+" && [...document.querySelectorAll('#capsules img')].every(img=>img.naturalWidth>0)");
  assert.equal(await evaluate("new Set([...document.querySelectorAll('#capsules img')].map(img=>img.src)).size"),demoProducts.length);
  await waitFor("document.querySelectorAll('[data-decal]:not([hidden]) img').length===5");
  await waitFor("document.querySelector('img.portal')?.naturalWidth>0");
  assert.equal(await evaluate("document.querySelector('img.portal').getAttribute('src')"),'./assets/gacha/door.png');
  assert.equal(await evaluate("document.querySelector('[data-decal=\"scout-group\"]')"),null);
  assert.doesNotMatch(await evaluate("document.body.innerText"),/Cashier:/);
  for(const width of [1440,768,390,320]){
    await viewport(width);await noOverflow('Gacha '+width);
    assert.ok(await evaluate(`(() => {
      const glass=document.getElementById('glass');
      const door=glass.querySelector('.portal');
      const doorBounds=door.getBoundingClientRect();
      const cabinetFloor=glass.getBoundingClientRect().top+glass.clientTop+glass.clientHeight;
      const imageHeight=Math.min(doorBounds.height,doorBounds.width*door.naturalHeight/door.naturalWidth);
      const base=doorBounds.bottom-imageHeight*0.0145;
      return imageHeight>glass.clientHeight*0.48 && Math.abs(cabinetFloor-base)<2;
    })()`),'Door should reach the cabinet floor at '+width+'px');
    assert.ok(await evaluate(`(() => {
      const button=document.getElementById('start');
      const buttonBounds=button.getBoundingClientRect();
      const handle=document.querySelector('.joystick');
      const handleBounds=handle.getBoundingClientRect();
      return Math.abs(buttonBounds.width-buttonBounds.height)<1 &&
        getComputedStyle(button).borderRadius==='50%' &&
        buttonBounds.right<handleBounds.left && handle.getAttribute('aria-hidden')==='true';
    })()`),'Round Start button should sit left of the joystick at '+width+'px');
    await snapshot('idle-'+width);
  }
  const smallPoolHeight=await evaluate("document.getElementById('glass').offsetHeight");
  await evaluate("document.getElementById('fullscreen').click()",true);
  await waitFor("document.fullscreenElement?.id==='arcade'");
  await evaluate("document.exitFullscreen()");
  await navigate('/gacha.html?mock=1');
  await waitFor("document.getElementById('start')?.disabled===false");
  assert.equal(await evaluate("document.getElementById('stockStatus').textContent"),'');
  assert.equal(await evaluate("document.getElementById('glass').offsetHeight"),smallPoolHeight);
  assert.deepEqual(await evaluate(`(() => {
    const balls=[...document.querySelectorAll('#capsules .capsule')];
    return balls.map(ball=>ball.dataset.code).sort();
  })()`), [...demoProducts.map(item=>item.code),...Array.from({length:extraPrizes},(_,i)=>'TEST-GACHA-'+i)].sort());
  for(const width of [1440,768,390,320]){
    await viewport(width);
    const packing=await evaluate(`(() => {
      const tray=document.getElementById('capsules').getBoundingClientRect();
      const balls=[...document.querySelectorAll('#capsules .capsule')].map(ball=>{
        const rect=ball.getBoundingClientRect();
        return {rect,x:rect.left+rect.width/2,y:rect.top+rect.height/2};
      });
      const fits=balls.every(({rect})=>rect.width>0&&rect.top>=tray.top-.1&&rect.bottom<=tray.bottom+.1&&
        rect.left>=tray.left-.1&&rect.right<=tray.right+.1);
      const separated=balls.every((ball,index)=>balls.slice(index+1).every(other=>
        Math.hypot(ball.x-other.x,ball.y-other.y)>=(ball.rect.width+other.rect.width)/2-.1));
      const [first]=balls;
      const firstInSecondRow=balls.find(ball=>ball.y>first.y+1);
      const staggered=firstInSecondRow&&firstInSecondRow.x>first.x&&
        firstInSecondRow.x-first.x<first.rect.width;
      return {fits,separated,staggered};
    })()`);
    assert.deepEqual(packing,{fits:true,separated:true,staggered:true},'Every capsule should fit at '+width+'px');
    await noOverflow('All eligible prizes at '+width+'px');
    await snapshot('packed-'+width);
  }
  await evaluate(`window.capsuleSteps = {};
    window.startedAt=performance.now();
    new MutationObserver(() => {
      const carried=document.querySelector('#carried .capsule img');
      const released=document.querySelector('.capsule.released img');
      if(carried)window.capsuleSteps.carried=new URL(carried.src).pathname;
      if(released)window.capsuleSteps.released=new URL(released.src).pathname;
    }).observe(document.getElementById('glass'),{childList:true,subtree:true});`);
  const callsBeforeDraw=await evaluate("(() => {const count=window.calls.length;for(let i=0;i<15;i++)document.getElementById('start').click();return count})()");
  assert.equal(await evaluate("document.getElementById('stockStatus').textContent"),'');
  await waitFor("document.getElementById('claw').dataset.target==='2016-P02'");
  assert.equal(await evaluate("document.getElementById('start').disabled"),true);
  await waitFor("document.getElementById('result')?.hidden===false",14000);
  const elapsed=await evaluate("performance.now()-window.startedAt");
  assert.ok(elapsed>=6800&&elapsed<9500,'Claw should take about seven seconds, observed '+elapsed+' ms');
  assert.equal(await evaluate("document.getElementById('glass').dataset.animationError"),undefined);
  assert.deepEqual(await evaluate('window.capsuleSteps'),{carried:'/item-photos/2016-P02.jpg',released:'/item-photos/2016-P02.jpg'});
  await waitFor("document.querySelector('#prizeImage img')?.naturalWidth>0");
  assert.equal(await evaluate("new URL(document.querySelector('#prizeImage img').src).pathname"),'/item-photos/2016-P02.jpg');
  assert.equal(await evaluate("document.getElementById('prizeCode').textContent"),'2016-P02');
  assert.equal(await evaluate("document.getElementById('prizeTitle').textContent"),'Congratulations!');
  assert.equal(await evaluate("document.getElementById('prizeStars').getAttribute('aria-label')"),'5 stars out of 5');
  assert.deepEqual(await evaluate('window.calls.slice('+callsBeforeDraw+')'),['pos_stock']);
  await snapshot('grand-prize');
  await browser.reload();
  await waitFor("document.getElementById('result')?.hidden===false");
  assert.equal(await evaluate("document.getElementById('prizeCode').textContent"),'2016-P02');
  assert.deepEqual(await evaluate('window.calls'),[]);
  for (const [width,height] of [[320,640],[1280,650],[1366,768],[1440,900]]) {
    await viewport(width,height);
    for (const [path,portrait] of [['./assets/gacha/gian.png',true],['./item-photos/2014-B04.jpg',false]]) {
      await evaluate(`document.querySelector('#prizeImage img').src=${JSON.stringify(path)}`);
      await waitFor("document.querySelector('#prizeImage img').complete && document.querySelector('#prizeImage img').naturalWidth>0");
      const size=await evaluate(`(() => {
        const frame=document.getElementById('prizeImage').getBoundingClientRect();
        const image=document.querySelector('#prizeImage img');
        const bounds=image.getBoundingClientRect();
        return {
          square:Math.abs(frame.width-frame.height)<1,
          fits:bounds.left>=frame.left-1 && bounds.right<=frame.right+1 &&
            bounds.top>=frame.top-1 && bounds.bottom<=frame.bottom+1,
          clearOfTitle:frame.bottom<document.getElementById('prizeTitle').getBoundingClientRect().top,
          fit:getComputedStyle(image).objectFit,
          portrait:image.naturalHeight>image.naturalWidth,
        };
      })()`);
      assert.deepEqual(size,{square:true,fits:true,clearOfTitle:true,fit:'contain',portrait});
    }
    await noOverflow('Prize result '+width);
  }
  await click('#next');
  await waitFor("document.getElementById('start')?.disabled===false");
  assert.equal(await evaluate('window.calls.at(-1)'), 'pos_stock');
  await evaluate("window.poolMode='missing';document.getElementById('start').click()");
  await waitFor("document.getElementById('stockStatus').textContent.includes('Scarf')");
  assert.equal(await evaluate("document.getElementById('start').disabled"),true);
  await evaluate("window.poolMode='offline';document.getElementById('refresh').click()");
  await waitFor("document.getElementById('stockStatus').textContent.includes('Inventory unavailable')");
  assert.equal(await evaluate("document.getElementById('start').disabled"),true);
  assert.equal(await evaluate("document.querySelectorAll('#capsules .capsule').length"),0);
  await evaluate("window.poolMode='ready';window.photoRevision=1;");
  // Recovery and subsequent stock updates happen without clicking Refresh stock.
  await waitFor("document.querySelector('#capsules [data-code=\"2016-P02\"] img')?.src.startsWith('data:image/jpeg;base64,')",12000);
  assert.deepEqual(await evaluate('window.calls.slice(-2)'),['pos_stock','pos_item_photo']);
  const initialImage=await evaluate("document.querySelector('#capsules [data-code=\"2016-P02\"] img').src");
  await evaluate("window.inventoryUpdate=true;window.photoRevision=2;");
  await waitFor("document.querySelector('#capsules [data-code=\"RENAMED-SET\"] img')?.naturalWidth>0",12000);
  assert.notEqual(await evaluate("document.querySelector('#capsules [data-code=\"RENAMED-SET\"] img').src"),initialImage);
  await waitFor("document.querySelector('#capsules [data-code=\"2014-B04\"] img')?.naturalWidth>0");
  for(const unavailable of ['2016-P02','DEMO-B01','DEMO-B02','TEST-GACHA-0','TEST-GACHA-1']){
    assert.equal(await evaluate("document.querySelector('#capsules [data-code=\""+unavailable+"\"]')"),null);
  }
  const steadyReads=await evaluate("window.steadyCapsule=document.querySelector('#capsules [data-code=\"RENAMED-SET\"]');window.calls.length");
  await waitFor('window.calls.length>'+steadyReads,12000);
  assert.equal(await evaluate("window.steadyCapsule===document.querySelector('#capsules [data-code=\"RENAMED-SET\"]')"),true);
  assert.ok(await evaluate("window.calls.every(name=>['pos_stock','pos_item_photo'].includes(name))"));
  await browser.media([{name:'prefers-reduced-motion',value:'reduce'}]);
  await evaluate("window.prizeIdentity='00000000-0000-4000-8000-000000000017';document.getElementById('start').click()");
  await waitFor("document.getElementById('result').dataset.code==='RENAMED-SET'");
  await evaluate("window.prizeCodeOverride='RESTORED-SET'");
  await waitFor("document.getElementById('prizeCode').textContent==='RESTORED-SET'",12000);
  assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('gachaAward:'+location.origin)).product_id"),'00000000-0000-4000-8000-000000000017');
  await click('#next');
  await navigate('/gacha.html?mock=1&game=door');
  await waitFor("document.getElementById('start').disabled===false");
  await browser.media([{name:'prefers-reduced-motion',value:'no-preference'}]);
  assert.equal(await evaluate("document.getElementById('machineTitle').textContent"),'Anywhere Door');
  assert.equal(await evaluate("document.getElementById('doorStage').hidden"),false);
  await evaluate("window.doorStart=performance.now();document.getElementById('start').click()");
  await waitFor("document.querySelector('.door-leaf').getAnimations().length>0");
  await waitFor("document.getElementById('reelTrack').getAnimations().length>0");
  await waitFor("!document.getElementById('result').hidden",11000);
  assert.ok(await evaluate("performance.now()-window.doorStart>=5900"));
  assert.equal(await evaluate("document.getElementById('prizeStars').getAttribute('aria-label')"),'5 stars out of 5');
  assert.equal(await evaluate("document.querySelectorAll('#prizeStars span').length"),5);
  assert.equal(await evaluate("document.getElementById('prizeTitle').textContent"),'Congratulations!');
  assert.equal(await evaluate("document.querySelector('#prizeName,#prizeCategory')"),null);
  const firstReel=await evaluate("[...document.getElementById('reelTrack').children].map(card=>card.dataset.code)");
  for(const [width,height] of [[1440,900],[1366,768],[1280,650],[768,1000],[390,844],[320,640]]){
    await viewport(width,height);
    const centered=await evaluate(`(() => {
      const reel=document.getElementById('reelWindow').getBoundingClientRect();
      const card=document.querySelector('.reel-card.is-winner');
      const bounds=card.getBoundingClientRect();
      return card.dataset.code===document.getElementById('prizeCode').textContent&&
        Math.abs((reel.left+reel.right-bounds.left-bounds.right)/2)<1;
    })()`);
    assert.equal(centered,true,'Prize card should stay centered at '+width+'px');
    assert.equal(await evaluate(`(() => {
      const result=document.getElementById('result').getBoundingClientRect();
      const image=document.querySelector('.reel-card.is-winner .reel-card-art').getBoundingClientRect();
      return image.height>0&&image.bottom<result.top;
    })()`),true,'Prize image should clear the result at '+width+'x'+height);
    await noOverflow('Anywhere Door result '+width);
    await snapshot('door-result-'+width);
  }
  await click('#next');
  await waitFor("document.getElementById('start').disabled===false");
  await browser.media([{name:'prefers-reduced-motion',value:'reduce'}]);
  await click('#start');
  await waitFor("!document.getElementById('result').hidden");
  assert.notDeepEqual(await evaluate("[...document.getElementById('reelTrack').children].map(card=>card.dataset.code)"),firstReel);
  await browser.reload();
  await waitFor("!document.getElementById('result').hidden");
  assert.equal(await evaluate("document.getElementById('prizeCode').textContent"),'2016-P02');
  assert.equal(await evaluate("document.querySelectorAll('#prizeStars span').length"),5);
  await click('#gameLink');
  await waitFor("document.getElementById('machineTitle').textContent==='Gacha Claw' && !document.getElementById('result').hidden");
  assert.equal(await evaluate("document.getElementById('prizeCode').textContent"),'2016-P02');
  await click('#next');
  await waitFor("document.getElementById('start').disabled===false");
  await evaluate("window.gachaTicket=0;document.getElementById('start').click()");
  await waitFor("!document.getElementById('result').hidden");
  assert.equal(await evaluate("document.getElementById('prizeCode').textContent"),'10-F01');
  assert.equal(await evaluate("document.getElementById('result').dataset.category"),'grand');
  assert.deepEqual(browser.blocked,[]);
  assert.deepEqual(browser.errors,[]);
  console.log('Gacha browser passed: stock updates, claw capture, Anywhere Door animation, centered prize cards, stars, responsive layouts and shared award recovery.');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
}
