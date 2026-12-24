import {prizes} from './gacha-pool.js?v=custom-pool';

export function bindGachaAdmin({rpc,access,esc,productPhoto,images,handleError}) {
  const $=id=>document.getElementById(id);
  const dialog=$('gachaPoolDialog');
  const form=$('gachaPoolForm');
  const status=$('gachaPoolStatus');
  const items=$('gachaPoolItems');
  const odds=$('gachaOdds');
  let settings;
  let pending;
  let busy=false;

  odds.innerHTML=prizes.map(({id,label})=>'<label>'+esc(label)+'<input data-tier="'+id+
    '" type="number" min="0" max="100" step="0.01" inputmode="decimal" required></label>').join('');
  $('gachaPoolTier').insertAdjacentHTML('beforeend',prizes.map(({id,label})=>
    '<option value="'+id+'">'+esc(label)+'</option>').join(''));

  function showTotal() {
    const sum=[...odds.querySelectorAll('input')].reduce((total,input)=>total+(Math.round(input.valueAsNumber*100)||0),0);
    $('gachaOddsTotal').textContent='Total '+(sum/100).toFixed(2)+'%';
  }

  function filterItems() {
    const query=$('gachaPoolSearch').value.trim().toLowerCase(),tier=$('gachaPoolTier').value;
    for(const row of items.children)row.hidden=(!row.dataset.search.includes(query)||(tier&&row.dataset.tier!==tier));
  }

  function setBusy(next) {
    busy=next;
    $('reloadGachaPool').disabled=busy;
    $('saveGachaPool').disabled=busy||!settings;
    for(const field of form.querySelectorAll('input,select'))field.disabled=busy;
  }

  async function load(message='') {
    settings=undefined;
    $('gachaDailyGuide').hidden=true;
    items.replaceChildren();
    setBusy(true);
    status.textContent='Loading prize pool…';
    try {
      const result=await rpc('pos_admin_gacha_pool',access.auth());
      if(!access.valid())return;
      if(!Number.isSafeInteger(result?.version)||!Array.isArray(result.items))throw Error('Prize pool response was unreadable.');
      settings=result;
      $('gachaPoolGuide').textContent=result.checkout_counts?
        'Both games share these odds and quantities. Gacha checkout uses pool units. Set a quantity to 0 to exclude an item.':
        'Both games share these odds and quantities. Set a quantity to 0 to exclude an item. Each draw uses one pool unit.';
      $('gachaDailyGuide').hidden=result.daily_limits!==true;
      for(const input of odds.querySelectorAll('input')){
        input.value=(result.odds?.[input.dataset.tier]??prizes.find(prize=>prize.id===input.dataset.tier).weight)/100;
      }
      items.innerHTML=result.items.map(item=>{
        const quantity=result.odds?item.remaining:Math.min(item.stock,1000000);
        const max=item.assignable?Math.min(item.stock,1000000):0;
        const caption=item.assignable?'Stock '+item.stock:'Unavailable · set quantity to 0';
        const limit=result.daily_limits?'<label>Daily limit<input type="number" data-daily-limit min="1" max="1000000" step="1"'+
          ' aria-label="Daily limit for '+esc(item.code)+'" placeholder="No cap" value="'+(item.daily_limit??'')+'">'+
          '<small>'+(result.checkout_counts?'Checked out today: ':'Awarded today: ')+item.awarded_today+'</small></label>':'';
        return '<div class="gacha-pool-item" data-search="'+esc((item.code+' '+item.name).toLowerCase())+
          '" data-tier="'+esc(item.category)+'">'+productPhoto(item)+'<span><strong>'+esc(item.code)+'</strong><small>'+
          esc(caption)+'</small></span><label>Pool quantity<input type="number" data-prize="'+esc(item.product_id)+
          '" aria-label="Pool quantity for '+esc(item.code)+'" min="0" max="'+max+'" step="1" required value="'+quantity+'"></label>'+limit+'</div>';
      }).join('');
      images.hydrate(items);
      filterItems();
      showTotal();
      status.textContent=message||(!result.odds?'Review the quantities and save to activate this pool.':'');
    } catch(error) {
      status.textContent=/schema cache|could not find|does not exist/i.test(error.message)?
        'Prize pool settings require database migration 020.':error.message;
      if(/access expired/i.test(error.message))handleError(error);
    } finally {setBusy(false);}
  }

  $('openGachaPool').onclick=()=>{
    if(!access.valid()||busy)return;
    dialog.showModal();
    load();
  };
  $('reloadGachaPool').onclick=()=>load();
  $('gachaPoolSearch').oninput=filterItems;
  $('gachaPoolTier').onchange=filterItems;
  odds.oninput=showTotal;
  form.onsubmit=async event=>{
    event.preventDefault();
    if(busy||!settings||!access.valid())return;
    if(!form.checkValidity()){
      $('gachaPoolSearch').value='';
      $('gachaPoolTier').value='';
      filterItems();
      form.reportValidity();
      return;
    }
    const p_odds=Object.fromEntries([...odds.querySelectorAll('input')].map(input=>[input.dataset.tier,Math.round(input.valueAsNumber*100)]));
    if(Object.values(p_odds).reduce((total,weight)=>total+weight,0)!==10000){
      status.textContent='Prize probabilities must total 100%.';
      return;
    }
    const p_items=[...items.querySelectorAll('[data-prize]')].filter(input=>input.valueAsNumber>0).map(input=>{
      const item={product_id:input.dataset.prize,remaining:input.valueAsNumber};
      const limit=input.closest('.gacha-pool-item').querySelector('[data-daily-limit]');
      if(limit)item.daily_limit=limit.value===''?null:limit.valueAsNumber;
      return item;
    });
    const request={p_version:settings.version,p_odds,p_items,p_reason:$('gachaPoolReason').value.trim()||'Gacha prize pool updated'};
    const signature=JSON.stringify(request);
    if(pending?.signature!==signature)pending={signature,id:crypto.randomUUID()};
    setBusy(true);
    status.textContent='Saving prize pool…';
    try {
      const response=await rpc('pos_admin_save_gacha_pool',{...access.auth(),...request,p_id:pending.id});
      if(response?.id!==pending.id||!Number.isSafeInteger(response.version))throw Error('Save response was unreadable. Retry the same settings or reload to check.');
      pending=undefined;
      $('gachaPoolReason').value='';
      if(access.valid())await load('Prize pool saved for both games.');
    } catch(error){
      status.textContent=error.message;
      if(/access expired/i.test(error.message))handleError(error);
    } finally {setBusy(false);}
  };
}
