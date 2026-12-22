import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {access,mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';

export async function createBrowserSession({base,artifacts}){
  const candidates=[process.env.POS_CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean);
  let executable;for(const candidate of candidates){try{await access(candidate);executable=candidate;break}catch{}}
  if(!executable)throw Error('Chrome not found. Set POS_CHROME_PATH to an installed Chrome/Chromium.');
  const profile=await mkdtemp(join(tmpdir(),'carnival-pos-browser-'));await mkdir(artifacts,{recursive:true});
  const browser=spawn(executable,['--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
  let ws,send,closed=false;const errors=[],blocked=[];
  const close=async()=>{
    if(closed)return;closed=true;
    if(send&&ws?.readyState===1){try{await send('Browser.close')}catch{}}
    ws?.close();browser.kill();
    if(dirname(resolve(profile))!==resolve(tmpdir())||!basename(profile).startsWith('carnival-pos-browser-'))throw Error('Unsafe browser cleanup');
    await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  };
  try{
    let active;
    for(let i=0;i<100;i++){try{active=await readFile(join(profile,'DevToolsActivePort'),'utf8');break}catch{}if(browser.exitCode!==null)throw Error('Chrome exited before startup');await new Promise(resolve=>setTimeout(resolve,100));}
    if(!active)throw Error('Chrome did not start');
    const [port,endpoint]=active.trim().split(/\r?\n/);ws=new WebSocket('ws://127.0.0.1:'+port+endpoint);await once(ws,'open');
    const pending=new Map();let sequence=0;
    send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++sequence,timeout=setTimeout(()=>{pending.delete(id);reject(Error('Timed out: '+method))},10000);pending.set(id,{resolve,reject,timeout});ws.send(JSON.stringify({id,method,params,sessionId}));});
    ws.addEventListener('message',event=>{
      const message=JSON.parse(event.data),waiter=pending.get(message.id);
      if(waiter){clearTimeout(waiter.timeout);pending.delete(message.id);message.error?waiter.reject(Error(JSON.stringify(message.error))):waiter.resolve(message.result);}
      if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description||message.params.exceptionDetails.text);
      if(message.method==='Fetch.requestPaused'){
        const allowed=message.params.request.url.startsWith(base+'/')||message.params.request.url.startsWith('blob:'+base+'/');
        if(!allowed)blocked.push(message.params.request.url);
        send(allowed?'Fetch.continueRequest':'Fetch.failRequest',{requestId:message.params.requestId,...(allowed?{}:{errorReason:'BlockedByClient'})},message.sessionId).catch(error=>{
          // Navigating away can cancel an allowed request before Chrome resumes it.
          if(allowed&&error.message==='{"code":-32602,"message":"Invalid InterceptionId."}')return;
          errors.push(error.message);
        });
      }
    });
    const {targetId}=await send('Target.createTarget',{url:'about:blank'});const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
    await send('Runtime.enable',{},sessionId);await send('Page.enable',{},sessionId);await send('Fetch.enable',{patterns:[{urlPattern:'*'}]},sessionId);
    const evaluate=async (expression,userGesture=false)=>{const result=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture},sessionId);if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
    const waitFor=async (expression,timeoutMs=7500)=>{
      const deadline=Date.now()+timeoutMs;
      do {if(await evaluate(expression))return;await new Promise(resolve=>setTimeout(resolve,50));} while(Date.now()<deadline);
      throw Error('Condition not met: '+expression+'\n'+await evaluate('document.body.innerText.slice(0,2500)'));
    };
    const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
    const viewport=async (width,height=1000)=>{await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<641},sessionId);await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');};
    const noOverflow=async context=>{const size=await evaluate('({viewport:innerWidth,width:document.documentElement.scrollWidth})');assert.ok(size.width<=size.viewport,'Overflow: '+context+' '+JSON.stringify(size));};
    const snapshot=async name=>{const {data}=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true},sessionId);await writeFile(join(artifacts,name+'.png'),Buffer.from(data,'base64'));};
    const media = features => send('Emulation.setEmulatedMedia',{features},sessionId);
    return {evaluate,waitFor,click,viewport,noOverflow,snapshot,media,errors,blocked,close,navigate:path=>send('Page.navigate',{url:base+path},sessionId),reload:()=>send('Page.reload',{},sessionId),init:source=>send('Page.addScriptToEvaluateOnNewDocument',{source},sessionId)};
  }catch(error){await close();throw error;}
}
