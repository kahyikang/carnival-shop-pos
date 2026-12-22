export const ADMIN_IDLE_MS=15*60*1000;
export function malaysiaTime(value){
  const date=new Date(value);
  return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('en-MY',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(date)+' (UTC+8)':'Not recorded';
}
export function productStatuses(product){
  const result=[product.active===false?'inactive':'active'];
  if(product.pending)result.push('pending');
  if(product.price_cents==null)result.push('unpriced');
  if(product.stock===0)result.push('out-of-stock');
  return result;
}
export function filterMerchandise(products,{query='',category='',collection='',status=''}={}){
  const q=query.trim().toLowerCase();
  return products.filter(product=>(!q||(product.code+' '+product.name+' '+product.category+' '+product.collection).toLowerCase().includes(q))&&
    (!category||product.category===category)&&(!collection||product.collection===collection)&&
    (!status||(status==='available'?product.active!==false&&!product.pending&&product.price_cents!=null&&product.stock>0:productStatuses(product).includes(status))));
}
export function inputCents(raw){
  if(raw==='')return null;
  if(!/^\d+(\.\d{1,2})?$/.test(String(raw)))throw Error('Enter an amount with at most two decimal places.');
  const value=Math.round(Number(raw)*100);
  if(!Number.isSafeInteger(value))throw Error('Amount is too large.');
  return value;
}
export function approvedFlashPrice(product){
  return ({500:400,600:500,800:700,1000:800})[product.price_cents]??(product.price_cents===2000&&product.category==='Scarves'?1600:null);
}
export function promotionEligibility(product){
  return {mix:product.price_cents===600,scarf:product.price_cents===2000&&product.category==='Scarves',
    gacha:(product.price_cents===600&&['Badges','Tattoo stickers','Wristbands','Bags'].includes(product.category))||['Scarves','Sets'].includes(product.category),
    flash:approvedFlashPrice(product),buy5:product.price_cents!=null&&product.cost_cents!=null&&product.price_cents*5>=product.cost_cents*6};
}

export class AdminAccess {
  token='';label='';serverExpiry=0;lastActivity=0;lastTouch=0;timer=null;
  constructor({rpc,shopToken,onLock=()=>{},now=Date.now,setTimer=(callback,delay)=>globalThis.setTimeout(callback,delay),clearTimer=id=>globalThis.clearTimeout(id),idleMs=ADMIN_IDLE_MS}){
    Object.assign(this,{rpc,shopToken,onLock,now,setTimer,clearTimer,idleMs});
  }
  valid(){return !!this.token&&this.now()<Math.min(this.serverExpiry,this.lastActivity+this.idleMs)}
  auth(){if(!this.valid())throw Error('Administrator access expired. Unlock Admin again.');return {p_token:this.shopToken(),p_admin_token:this.token}}
  schedule(){
    this.clearTimer(this.timer);
    if(this.token)this.timer=this.setTimer(()=>{if(!this.valid())this.lock({remote:false,message:'Administrator access expired after inactivity. Unlock Admin again.'});else this.schedule()},Math.max(1,Math.min(this.serverExpiry,this.lastActivity+this.idleMs)-this.now()));
  }
  async unlock(pin,label){
    const result=await this.rpc('pos_admin_login',{p_token:this.shopToken(),p_admin:pin,p_label:label});
    if(!result?.token||!Number.isFinite(Date.parse(result.expires_at)))throw Error('Administrator verification could not be confirmed.');
    this.token=result.token;this.label=result.label;this.serverExpiry=Date.parse(result.expires_at);this.lastActivity=this.now();this.lastTouch=this.now();this.schedule();
    return result;
  }
  async activity(){
    if(!this.token)return;
    if(!this.valid()){await this.lock({remote:false,message:'Administrator access expired. Unlock Admin again.'});return;}
    this.lastActivity=this.now();this.schedule();
    if(this.now()-this.lastTouch<30000)return;
    this.lastTouch=this.now();
    try{
      const result=await this.rpc('pos_admin_keepalive',this.auth());
      if(this.token&&result?.expires_at){this.serverExpiry=Date.parse(result.expires_at);this.schedule();}
    }catch(error){if(/access expired/i.test(error.message))await this.lock({remote:false,message:error.message});}
  }
  async lock({remote=true,message='Admin locked.'}={}){
    const token=this.token;this.token='';this.serverExpiry=0;this.clearTimer(this.timer);this.timer=null;this.onLock(message);
    if(remote&&token){try{await this.rpc('pos_admin_logout',{p_token:this.shopToken(),p_admin_token:token})}catch{this.onLock('Locked on this device. Server access will expire automatically.')}}
  }
}

const validRequest=request=>request&&/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(request.p_id)&&
  ['create','edit','add_stock','reduce_stock','set_active','delete'].includes(request.p_action)&&typeof request.p_code==='string'&&request.p_code===request.p_code.trim()&&request.p_code.length>=1&&request.p_code.length<=120&&
  typeof request.p_reason==='string'&&request.p_reason.trim().length>=1&&request.p_reason.trim().length<=200&&
  (request.p_action==='create'?request.p_expected_version===null:Number.isSafeInteger(request.p_expected_version)&&request.p_expected_version>0)&&
  request.p_data&&typeof request.p_data==='object'&&!Array.isArray(request.p_data);
export class AdminOperation {
  pending=null;busy=false;storageError='';
  constructor({storage,key,send,check}){
    Object.assign(this,{storage,key,send,check});
    try{this.reload()}catch{this.storageError='Saved administrator changes cannot be read. Keep browser data and reconcile the request before starting another change.'}
  }
  reload(){
    const raw=this.storage.getItem(this.key);if(!raw)return;
    const saved=JSON.parse(raw);if(saved.version!==1||!validRequest(saved.request))throw Error('Invalid saved administrator request');this.pending=saved;
  }
  resolve(result){
    const request=this.pending.request;
    try{this.storage.removeItem(this.key)}catch{this.storageError='Outcome confirmed, but recovery data could not be cleared. Restore browser storage and reload before making another change.';return {kind:'storage-error',message:this.storageError,result}}
    this.pending=null;
    return {kind:result.status==='applied'?'applied':'rejected',result,request,message:result.error||'Change saved.'};
  }
  confirmed(result){
    const request=this.pending?.request;
    if(!request||result?.id!==request.p_id)return false;
    if(result.status==='rejected')return typeof result.error==='string'&&result.code==='P0001';
    const expectedCode=request.p_action==='edit'?request.p_data.code??request.p_code:request.p_code;
    const product=result.product;
    return result.status==='applied'&&result.action===request.p_action&&product?.code===expectedCode&&
      (request.p_action!=='delete'||result.deleted===true)&&
      Number.isSafeInteger(product.stock)&&product.stock>=0&&Number.isSafeInteger(product.version)&&product.version>0;
  }
  async run(request){
    if(this.busy)return {kind:'busy'};
    this.busy=true;
    try{
      if(this.storageError)return {kind:'storage-error',message:this.storageError};
      try{this.reload()}catch{this.storageError='Saved administrator changes cannot be read. Do not clear browser data.';return {kind:'storage-error',message:this.storageError}}
      if(this.pending&&request&&request.p_id!==this.pending.request.p_id)return {kind:'uncertain',message:'Another change is pending on this device. Resolve it first.'};
      if(!this.pending){if(!validRequest(request))throw Error('Invalid administrator request.');this.pending={version:1,request:structuredClone(request)};}
      try{this.storage.setItem(this.key,JSON.stringify(this.pending))}catch{this.storageError='Changes could not be saved on this device. No request was sent. Restore browser storage and reload.';return {kind:'storage-error',message:this.storageError}}
      try{
        const result=await this.send(structuredClone(this.pending.request));
        if(this.confirmed(result))return this.resolve(result);
        return {kind:'uncertain',message:'The response did not confirm this change. Retry the same request.'};
      }catch(error){
        if(this.confirmed(error.result))return this.resolve(error.result);
        return {kind:'uncertain',message:error.message};
      }
    }finally{this.busy=false;}
  }
  async reconcile(){
    if(this.busy||!this.pending)return {kind:'busy'};
    this.busy=true;
    try{const result=await this.check(this.pending.request.p_id);return this.confirmed(result)?this.resolve(result):{kind:'uncertain',message:'Outcome still unknown. Keep this request and retry it; do not submit a new adjustment.'}}
    catch(error){return this.confirmed(error.result)?this.resolve(error.result):{kind:'uncertain',message:error.message}}finally{this.busy=false;}
  }
}
