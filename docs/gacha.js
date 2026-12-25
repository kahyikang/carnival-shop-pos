import {createRpc} from './checkout.js';
import {itemPhoto} from './item-photos.js?v=merchandise-photos';
import {createProductImages} from './product-images.js?v=reuse-item-codes';
import {buildConfiguredPool, buildPrizePool, demoProducts, drawPrize, missingPrizes, prizes, randomBelow} from './gacha-pool.js?v=daily-limits';
import {createDoorGame} from './gacha-reel.js?v=round-sequence';

const $ = id => document.getElementById(id);
const config = window.POS_CONFIG ?? {};
const page=new URL(location.href);
const demo = config.localDemo === true || page.searchParams.get('demo') === '1';
const door=page.searchParams.get('game')==='door';
const rpc = createRpc(config);
const images = createProductImages(rpc,()=>sessionStorage.getItem('posToken'));
const storageKey = 'gachaAward:' + (demo ? 'demo' : config.supabaseUrl ?? 'unconfigured');
const pendingKey = storageKey + ':pending';
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const demoPhotos = new Map([
  ['DEMO-S01','2018-S02'], ['DEMO-B01','2018-B01'], ['DEMO-B02','2018-B01a'],
  ['DEMO-T01','TS-FLAG'], ['DEMO-W01','2017-W01'], ['DEMO-G01','2019-G01'],
]);
const catchTiming = {sweep:2300, descend:1350, grip:380, lift:2200, release:770};
const roundSpeed = .38;
const stockRefreshMs = 8000;
const starCounts={badge:2,tattoo:3,wristband:3,bag:3,scarf:4,set:5,grand:5};
const icons = {
  grand:'<path fill="#d18b12" d="M4 9h24v20H4z"/><path fill="#ffe082" d="M3 5h26v8H3z"/><path stroke="#a34d2c" stroke-width="3" d="M16 5v24m-12-12h24"/>',
  scarf:'<path fill="#7850bf" d="m6 4 9 3-3 12 6-3 3-12 7 3-5 21-9 1-3-4-8 2z"/><path stroke="#ffc857" stroke-width="3" d="m5 22 7-2m8 4 5-2"/>',
  badge:'<circle cx="16" cy="16" r="13" fill="#c82653"/><path fill="#ffe272" d="m16 5 3 7 8 1-6 5 2 8-7-4-7 4 2-8-6-5 8-1z"/>',
  tattoo:'<rect x="5" y="5" width="22" height="22" rx="4" fill="#fff8cb"/><path fill="#d62a57" d="M16 24 8 15c-3-5 4-8 8-3 5-5 11-2 8 3z"/>',
  wristband:'<ellipse cx="16" cy="16" rx="12" ry="8" fill="none" stroke="#174ba1" stroke-width="6"/><path stroke="#f8d351" stroke-width="3" d="M7 20q8 6 18 0"/>',
  bag:'<path fill="#137966" d="m8 8 16 0 5 19H3z"/><path fill="none" stroke="#ffe27b" stroke-width="2" d="M11 10q5-10 10 0m-8 4h6"/>',
};
let phase = 'loading';
let activeRefresh;
let renderedPool;
let currentAward;
let pendingDraw;
let roundsEnabled=false;
let readingAward = false;
let sound = false;
let audio;

// The new POS tab inherits the existing same-origin tab session. Sever the opener afterward.
window.opener = null;
if (demo) $('posLink').href = './index.html?demo=1';
const doorGame=door?createDoorGame({
  stage:$('doorStage'),reel:$('doorReel'),track:$('reelTrack'),
  artwork,random:randomBelow,reducedMotion,
}):null;
if(door){
  $('arcade').dataset.game='door';
  $('machineTitle').textContent='Anywhere Door';
  document.title='Anywhere Door · Carnival Shop';
  $('unlock').href='./index.html?open=gacha-door';
  $('gameLink').textContent='Gacha Claw';
  page.searchParams.delete('game');
  doorGame.reset();
}else page.searchParams.set('game','door');
$('gameLink').href='./gacha.html'+page.search;
$('fullscreen').disabled = !document.fullscreenEnabled;

function setPhase(next, status = '', error = false) {
  phase = next;
  $('glass').dataset.phase = next;
  $('start').disabled = next !== 'ready';
  $('start').hidden = next === 'result';
  $('startRound').hidden = !roundsEnabled || next === 'result';
  $('startRound').disabled = next !== 'ready';
  $('next').hidden = next !== 'result';
  $('refresh').disabled = ['loading','rolling','result'].includes(next);
  $('stockStatus').textContent = status;
  $('stockStatus').dataset.error = String(error);
  $('unlock').hidden = demo || next !== 'blocked' || !/unlock shop|shop access expired/i.test(status);
}

async function readProducts() {
  if (demo) return demoProducts;
  if (!config.supabaseUrl || !config.publishableKey) throw Error('Inventory connection is not configured.');
  const token = sessionStorage.getItem('posToken');
  if (!token) throw Error('Unlock Shop POS to load live prizes.');
  return rpc('pos_stock', {p_token:token});
}
async function readPool() {
  const products=await readProducts();
  if(!demo&&Array.isArray(products)&&products.some(p=>p.configurable_gacha===true)){
    const settings=await rpc('pos_gacha_pool',{p_token:sessionStorage.getItem('posToken')});
    if(!settings||!Array.isArray(settings.items)||!Object.hasOwn(settings,'odds'))throw Error('Prize pool response was unreadable.');
    if(settings.odds)return {...buildConfiguredPool(settings),configured:true,roundsEnabled:settings.ten_roll_rounds===true};
  }
  const pool=buildPrizePool(products,demo||(Array.isArray(products)&&products.some(p=>p.gacha_prize_tiers===2)));
  return {pool,missing:missingPrizes(pool),configured:false};
}

function prizePhoto(item) {
  const photoCode = (demo && demoPhotos.get(item.code)) || item.original_code || item.code;
  return itemPhoto(photoCode);
}

function artwork(item) {
  const url = prizePhoto(item);
  if (url||item.photo_revision) {
    const image = new Image();
    image.alt = item.name;
    image.addEventListener('error', () => image.replaceWith(illustration(item.category)), {once:true});
    if(item.photo_revision)images.load(item.code,item.photo_revision,item.product_id).then(upload=>{
      if(upload||url)image.src=upload||url;
      else image.replaceWith(illustration(item.category));
    });
    else image.src=url;
    return image;
  }
  return illustration(item.category);
}

function illustration(category) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 32 32');
  svg.setAttribute('aria-hidden','true');
  svg.innerHTML = icons[category==='set'?'grand':category];
  return svg;
}

function capsule(item, showPhoto) {
  const element = document.createElement('div');
  element.className = 'capsule';
  element.dataset.code = item.code;
  element.dataset.category = item.category;
  element.title = item.code + ' · ' + item.name;
  if (showPhoto) {
    element.append(artwork(item));
  } else {
    const code = document.createElement('span');
    code.className = 'capsule-code';
    code.textContent = item.code;
    element.append(code);
  }
  return element;
}

function layoutCapsules() {
  const tray=$('capsules');
  const balls=[...tray.children];
  const {width,height}=tray.getBoundingClientRect();
  if (!balls.length||!width||!height) return;

  const spacing=1.04;
  const rowSpacing=spacing*Math.sqrt(3)/2;
  let best={columns:1,rows:1,size:0};
  // Try alternating full and inset rows, then use the largest capsule diameter that fits.
  for (let columns=Math.min(2,balls.length);columns<=balls.length;columns++) {
    const pairCapacity=2*columns-1;
    const pairs=Math.floor((balls.length-1)/pairCapacity);
    const rows=pairs*2+(balls.length-pairs*pairCapacity>columns?2:1);
    const size=Math.min(66,width/(1+(columns-1)*spacing),height/(1+(rows-1)*rowSpacing));
    if (size>best.size) best={columns,rows,size};
  }
  const {columns,rows,size}=best;
  const step=size*spacing, rowStep=size*rowSpacing;
  const left=(width-(columns-1)*step)/2;
  const top=height-size/2-(rows-1)*rowStep;
  tray.style.setProperty('--capsule-size',size+'px');
  let index=0;
  for (let row=0;row<rows;row++) {
    const inset=row%2;
    const capacity=columns-inset;
    const count=Math.min(capacity,balls.length-index);
    const offset=inset/2+Math.floor((capacity-count)/2);
    for (let column=0;column<count;column++) {
      Object.assign(balls[index++].style,{left:left+(offset+column)*step+'px',top:top+row*rowStep+'px'});
    }
  }
}

function renderCapsules(pool) {
  if (doorGame) return;
  const snapshot = JSON.stringify([...pool.values()]);
  if (snapshot === renderedPool) return;
  renderedPool = snapshot;
  const categories = [...pool.values()].filter(items=>items.length>0);
  const items = [];
  const rounds = Math.max(0,...categories.map(category=>category.length));
  for (let index=0;index<rounds;index++) {
    for (const category of categories) {
      if (category[index]) items.push(category[index]);
    }
  }
  const usedPhotos = new Set();
  $('capsules').replaceChildren(...items.map(item => {
    const photo = item.photo_revision?'upload:'+item.code:prizePhoto(item);
    const element = capsule(item, !photo || !usedPhotos.has(photo));
    if (photo) usedPhotos.add(photo);
    return element;
  }));
  layoutCapsules();
}

function loadCabinetDecals() {
  for (const holder of document.querySelectorAll('[data-decal]')) {
    const image=new Image();
    image.alt='';
    image.decoding='async';
    image.onload=()=>{
      holder.append(image);
      holder.hidden=false;
    };
    image.src='./assets/gacha/'+holder.dataset.decal+'.png';
  }
}

function poolReady(missing,dailyLimitReached) {
  if(dailyLimitReached){
    setPhase('blocked','Daily prize limits reached. Limits reset at midnight Malaysia time.',true);
    return false;
  }
  if (missing.length) {
    setPhase('blocked','Paused. Missing prizes: '+missing.join(', ')+'.',true);
    return false;
  }
  return true;
}

function clearCapsules() {
  renderedPool = undefined;
  $('capsules').replaceChildren();
}

async function refresh(quiet = false) {
  if (activeRefresh||pendingDraw) return;
  if (!quiet) setPhase('loading');
  const request = readPool();
  activeRefresh = request;
  try {
    const {pool,missing,dailyLimitReached,roundsEnabled:canPlayRound} = await request;
    if (activeRefresh !== request) return;
    roundsEnabled=Boolean(canPlayRound);
    renderCapsules(pool);
    if (poolReady(missing,dailyLimitReached)) setPhase('ready',demo ? 'Demo mode' : '');
  } catch (error) {
    if (activeRefresh !== request) return;
    clearCapsules();
    setPhase('blocked','Inventory unavailable. '+error.message,true);
  } finally {
    if (activeRefresh === request) activeRefresh = undefined;
  }
}

function refreshVisibleStock() {
  if (document.hidden) return;
  if (phase === 'ready' || phase === 'blocked') refresh(true);
  if (phase === 'result') refreshAward();
}

function tones(notes) {
  if (!sound || !audio || audio.state !== 'running') return;
  notes.forEach((frequency,index) => {
    const oscillator=audio.createOscillator();
    const gain=audio.createGain();
    const time=audio.currentTime+index*.095;
    oscillator.type='triangle';
    oscillator.frequency.value=frequency;
    gain.gain.setValueAtTime(.075,time);
    gain.gain.exponentialRampToValueAtTime(.001,time+.19);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(time);
    oscillator.stop(time+.2);
  });
}

async function moveClaw(points, duration) {
  const frames = points.map(([x,y]) => ({left:x+'%',top:y+'%'}));
  const claw = $('claw');
  const motion = claw.animate(frames,{duration:reducedMotion.matches?1:duration,easing:'ease-in-out',fill:'forwards'});
  await motion.finished;
  Object.assign(claw.style,frames.at(-1));
  motion.cancel();
}

async function catchCapsule(selected,speed=1) {
  const glass = $('glass');
  const target = [...$('capsules').children].find(ball=>ball.dataset.code===selected.code);
  if (!target) throw Error('Selected capsule is missing.');
  const stage = glass.getBoundingClientRect();
  const ball = target.getBoundingClientRect();
  const x = 100 * (ball.left + ball.width / 2 - stage.left - glass.clientLeft) / glass.clientWidth;
  const y = 100 * (ball.top + ball.height / 2 - stage.top - glass.clientTop) / glass.clientHeight;
  const claw = $('claw');
  const home = 100 * claw.offsetTop / glass.clientHeight;
  claw.dataset.target = selected.code;
  await moveClaw([[50,home],[18,home],[83,home],[x,home]],catchTiming.sweep*speed);
  claw.classList.add('open');
  target.classList.add('target');
  const width = target.offsetWidth;
  const grabHeight = y - 100 * (claw.offsetHeight / 2 + width * .34) / glass.clientHeight;
  await moveClaw([[x,home],[x,grabHeight]],catchTiming.descend*speed);
  claw.classList.remove('open');
  tones([330,523]);
  if (!reducedMotion.matches) {
    await target.animate([
      {transform:'translate(-50%,-50%) scale(1)'},
      {transform:'translate(-50%,-50%) scale(1.13)'},
      {transform:'translate(-50%,-50%) scale(1)'},
    ],{duration:catchTiming.grip*speed}).finished;
  }
  target.classList.remove('target');
  if (target.querySelector('.capsule-code')) target.replaceChildren(artwork(selected));
  target.style.setProperty('--capture-width',width+'px');
  target.style.removeProperty('left');
  target.style.removeProperty('top');
  $('carried').append(target);
  await moveClaw([[x,grabHeight],[x,home],[50,home],[50,39]],catchTiming.lift*speed);
  await releaseCapsule(target,speed);
}

async function releaseCapsule(target,speed) {
  const glass = $('glass');
  const claw = $('claw');
  const start = target.getBoundingClientRect();
  const stage = glass.getBoundingClientRect();
  const x = start.left + start.width / 2 - stage.left - glass.clientLeft;
  const y = start.top + start.height / 2 - stage.top - glass.clientTop;
  claw.classList.add('open');
  target.classList.add('released');
  Object.assign(target.style,{left:x+'px',top:y+'px',width:start.width+'px'});
  glass.append(target);
  try {
    await target.animate([
      {left:x+'px',top:y+'px',transform:'translate(-50%,-50%) scale(1)'},
      {left:'50%',top:'56%',transform:'translate(-50%,-50%) scale(1.45) rotate(12deg)',offset:.72},
      {left:'50%',top:'51%',transform:'translate(-50%,-50%) scale(1.7)'},
    ],{duration:reducedMotion.matches?1:catchTiming.release*speed,easing:'ease-out',fill:'forwards'}).finished;
  } finally {
    target.remove();
  }
}

function celebrate(category) {
  if (reducedMotion.matches) return;
  const count=category==='grand'?56:category==='scarf'?40:26;
  $('confetti').replaceChildren(...Array.from({length:count},(_,index)=>{
    const piece=document.createElement('span');
    const angle=index*(Math.PI*2/count);
    piece.style.setProperty('--x',Math.cos(angle)*(100+(index%7)*32)+'px');
    piece.style.setProperty('--y',Math.sin(angle)*(80+(index%5)*22)+'px');
    piece.style.setProperty('--spin',index*43+'deg');
    piece.style.setProperty('--color',(category==='grand'?['#ffce51','#ff9d26','#fff1ac']:['#ffce51','#ff83ac','#65e7ff','#c49bff'])[index%(category==='grand'?3:4)]);
    piece.style.setProperty('--life',category==='grand'?'2.8s':category==='scarf'?'2.1s':'1.45s');
    return piece;
  }));
}

function showPrize(item,animate) {
  const category=prizes.find(prize=>prize.id===item.category);
  $('result').dataset.category=category.id;
  $('result').dataset.code=item.code;
  $('result').classList.toggle('celebrating',animate);
  $('prizeImage').replaceChildren(artwork(item));
  $('prizeCode').textContent=item.code;
  const stars=$('prizeStars'),count=starCounts[category.id];
  stars.setAttribute('aria-label',count+' stars out of 5');
  stars.replaceChildren(...Array.from({length:count},(_,index)=>{
    const star=document.createElement('span');
    star.textContent='★';
    star.setAttribute('aria-hidden','true');
    star.style.setProperty('--star-delay',index*110+'ms');
    return star;
  }));
  $('result').hidden=false;
  $('carried').replaceChildren();
  if (animate) {
    if (!reducedMotion.matches) {
      $('prizeImage').animate([
        {transform:'scale(.24)',opacity:0},
        {transform:'scale(.95)',opacity:1,offset:.68},
        {transform:'scale(1)',opacity:1},
      ],{duration:category.id==='grand'?1250:category.id==='scarf'?900:620});
    }
    celebrate(category.id);
    tones(category.id==='grand'?[523,659,784,1047,1319]:category.id==='scarf'?[523,659,784,1047]:[659,784,1047]);
  }
}

function reveal(item, animate = true) {
  currentAward=item;
  showPrize(item,animate);
  setPhase('result',demo?'Demo mode':'');
  $('next').focus();
}

function revealRound(awards,animate) {
  currentAward=awards;
  $('roundPrizes').replaceChildren(...awards.map((item,index)=>{
    const card=document.createElement('li');
    const art=document.createElement('span');
    art.className='round-art';
    art.append(artwork(item));
    const code=document.createElement('code');
    code.textContent=item.code;
    const stars=document.createElement('span');
    stars.className='round-stars';
    stars.textContent='★'.repeat(starCounts[item.category]);
    stars.setAttribute('aria-label',starCounts[item.category]+' stars');
    card.append(art,code,stars);
    if(animate&&!reducedMotion.matches)card.animate([{opacity:0,transform:'scale(.85)'},{opacity:1,transform:'scale(1)'}],
      {duration:260,delay:index*65,fill:'backwards'});
    return card;
  }));
  $('roundResult').hidden=false;
  setPhase('result');
  $('next').focus();
}

function showAward(award,animate) {
  if(Array.isArray(award))revealRound(award,animate);
  else reveal(award,animate);
  refreshAward();
}

async function refreshAward() {
  const award=currentAward;
  if (readingAward||!award||(Array.isArray(award)?!award.some(item=>item.product_id):!award.product_id)) return;
  readingAward=true;
  try {
    const products=await readProducts();
    if (currentAward!==award) return;
    if(Array.isArray(award)){
      const updated=award.map(item=>{
        const product=products.find(p=>p.product_id===item.product_id);
        if(!product)throw Error('Prize is unavailable');
        return product.code===item.code&&product.photo_revision===item.photo_revision?item:
          {...item,code:product.code,photo_revision:product.photo_revision,original_code:product.original_code};
      });
      if(updated.some((item,index)=>item!==award[index]))revealRound(updated,false);
      $('stockStatus').textContent='';
      return;
    }
    const product=products.find(p=>p.product_id===award.product_id);
    if (!product) throw Error('Prize is unavailable');
    $('stockStatus').textContent='';
    if (product.code!==award.code||product.photo_revision!==award.photo_revision) {
      const updated={...award,code:product.code,photo_revision:product.photo_revision,original_code:product.original_code};
      $('result').dataset.code=updated.code;
      $('prizeCode').textContent=updated.code;
      $('prizeImage').replaceChildren(artwork(updated));
      doorGame?.updateWinner(updated);
      currentAward=updated;
    }
  } catch {
    if (currentAward===award) $('stockStatus').textContent='Check the prize code before recording this award.';
  } finally {readingAward=false;}
}

function validAward(award) {
  return award&&prizes.some(prize=>prize.id===award.category)&&typeof award.code==='string'&&typeof award.name==='string';
}

async function confirmDraw() {
  const round=pendingDraw.startsWith('round:');
  const id=round?pendingDraw.slice(6):pendingDraw;
  const reply=await rpc(round?'pos_gacha_draw_round':'pos_gacha_draw',{p_token:sessionStorage.getItem('posToken'),p_id:id});
  const award=round?reply?.awards:reply?.award;
  const valid=round?Array.isArray(award)&&award.length===10&&award.every(validAward):validAward(award);
  if(reply?.id!==id||!(reply.status==='unavailable'||(reply.status==='awarded'&&valid))){
    throw Error('Prize response was unreadable.');
  }
  if(reply.status==='awarded')sessionStorage.setItem(storageKey,JSON.stringify(award));
  sessionStorage.removeItem(pendingKey);
  pendingDraw=undefined;
  return reply.status==='awarded'?award:undefined;
}

function drawUncertain(error) {
  setPhase('blocked','Draw not confirmed. Use Retry draw. '+error.message,true);
  $('refresh').textContent='Retry draw';
}

async function retryDraw() {
  if(!pendingDraw||phase==='rolling')return;
  const round=pendingDraw.startsWith('round:');
  setPhase('rolling');
  try {
    const award=await confirmDraw();
    $('refresh').textContent='Refresh stock';
    if(award)showAward(award,false);
    else await refreshUnavailable(round);
  } catch(error){drawUncertain(error);}
}

async function refreshUnavailable(round) {
  await refresh();
  if(round&&phase==='ready')$('stockStatus').textContent='There aren’t 10 available prizes for a round. You can still play one roll.';
}

function resetMachine() {
  doorGame?.reset();
  for (const animation of $('claw').getAnimations()) animation.cancel();
  Object.assign($('claw').style,{left:'',top:''});
  delete $('claw').dataset.target;
  $('claw').classList.remove('open');
  $('carried').replaceChildren();
  $('confetti').replaceChildren();
}

async function animateRoll(pool,award,speed=1) {
  if(!pool.get(award.category)?.some(item=>item.code===award.code)){
    for(const [category,items] of pool)pool.set(category,items.filter(item=>item.code!==award.code));
    pool.set(award.category,[...(pool.get(award.category)??[]),award]);
  }
  tones([392,494,587]);
  if(doorGame)await doorGame.roll(pool,award,speed);
  else{
    renderCapsules(pool);
    renderedPool=undefined; // The animation removes the caught capsule.
    await catchCapsule(award,speed);
  }
}

async function animateRound(pool,awards) {
  try{
    for(const [index,award] of awards.entries()){
      resetMachine();
      $('stockStatus').textContent='Roll '+(index+1)+' of '+awards.length;
      await animateRoll(pool,award,roundSpeed);
      showPrize(award,false);
      await new Promise(resolve=>setTimeout(resolve,reducedMotion.matches?160:500));
      $('result').hidden=true;
    }
  }finally{
    $('result').hidden=true;
    resetMachine();
  }
}

async function start(round=false) {
  if (phase !== 'ready') return;
  activeRefresh = undefined;
  setPhase('rolling');
  if (sound) audio?.resume().catch(()=>{});
  let selected;
  try {
    const {pool,missing,configured,dailyLimitReached,roundsEnabled:canPlayRound} = await readPool();
    if (!poolReady(missing,dailyLimitReached)) {renderCapsules(pool);return;}
    if(round&&!canPlayRound){await refresh();return;}
    if(configured){
      const id=(round?'round:':'')+crypto.randomUUID();
      sessionStorage.setItem(pendingKey,id);
      pendingDraw=id;
      selected=await confirmDraw();
      if(!selected){await refreshUnavailable(round);return;}
    }else{
      const award=drawPrize(pool);
      sessionStorage.setItem(storageKey,JSON.stringify(award));
      selected=award;
    }
    if(Array.isArray(selected))await animateRound(pool,selected);
    else await animateRoll(pool,selected);
  } catch (error) {
    if (!selected) {
      if(pendingDraw){drawUncertain(error);return;}
      clearCapsules();
      setPhase('blocked','Roll paused. '+error.message,true);
      return;
    }
    doorGame?.reset();
    $('glass').dataset.animationError=error.message;
  }
  showAward(selected,true);
}

$('start').onclick = () => start();
$('startRound').onclick = () => start(true);
$('refresh').onclick = () => {
  if(pendingDraw){retryDraw();return;}
  if(phase==='ready'||phase==='blocked')refresh();
};
$('next').onclick = async () => {
  if (phase !== 'result') return;
  try {sessionStorage.removeItem(pendingKey);sessionStorage.removeItem(storageKey);pendingDraw=undefined;}
  catch {$('stockStatus').textContent='Could not clear the current prize. Keep this result for the cashier.';return;}
  currentAward=undefined;
  $('result').hidden=true;
  $('roundResult').hidden=true;
  $('roundPrizes').replaceChildren();
  resetMachine();
  await refresh();
  if (phase==='ready') $('start').focus();
};
$('sound').onclick = async () => {
  if (!sound) {
    try {
      audio ??= new AudioContext();
      await audio.resume();
      sound=true;
    } catch {$('sound').textContent='Sound unavailable';return;}
  } else sound=false;
  $('sound').textContent=sound?'Sound on':'Sound off';
  $('sound').setAttribute('aria-pressed',String(sound));
};
$('fullscreen').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $('arcade').requestFullscreen();
  } catch {$('fullscreen').textContent='Fullscreen unavailable';}
};
document.addEventListener('fullscreenchange',()=>{
  const active=Boolean(document.fullscreenElement);
  $('fullscreen').textContent=active?'Exit fullscreen':'Fullscreen';
  $('fullscreen').setAttribute('aria-pressed',String(active));
});

try {
  loadCabinetDecals();
  if(!doorGame)new ResizeObserver(()=>{if (phase!=='rolling') layoutCapsules();}).observe($('capsules'));
  const saved=JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
  pendingDraw=sessionStorage.getItem(pendingKey)||undefined;
  if (saved) {
    if (!(Array.isArray(saved)?saved.length===10&&saved.every(validAward):validAward(saved))) throw Error();
    showAward(saved,false);
  } else if(pendingDraw)retryDraw();
  else refresh();
  if (!demo) {
    setInterval(refreshVisibleStock, stockRefreshMs);
    document.addEventListener('visibilitychange', refreshVisibleStock);
    window.addEventListener('pageshow', event => {if (event.persisted) refreshVisibleStock();});
  }
} catch {
  setPhase('blocked','Saved prize data is unavailable. Ask the operator to check the last award.',true);
  $('refresh').disabled=true;
}
