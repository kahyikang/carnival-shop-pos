let dialog;
let awaitingAnswer = false;

export function confirmAction({title, message = '', confirmLabel, cancelLabel = 'Cancel', amount = '', details, destructive = false}) {
  if(awaitingAnswer)return Promise.resolve(false);
  if(!dialog){
    dialog=document.createElement('dialog');
    dialog.id='actionDialog';
    dialog.className='action-dialog';
    dialog.setAttribute('aria-labelledby','actionTitle');
    dialog.setAttribute('aria-describedby','actionMessage');
    dialog.innerHTML=`
      <form method="dialog">
        <h2 id="actionTitle"></h2>
        <p id="actionMessage" class="dialog-message"></p>
        <p class="dialog-amount"></p>
        <div class="dialog-details"></div>
        <div class="actions">
          <button value="cancel" class="secondary" autofocus></button>
          <button value="accept" class="primary"></button>
        </div>
      </form>`;
    document.body.append(dialog);
  }
  dialog.querySelector('#actionTitle').textContent=title;
  const messageRow=dialog.querySelector('#actionMessage');
  messageRow.textContent=message;
  messageRow.hidden=!message;
  if(message)dialog.setAttribute('aria-describedby','actionMessage');
  else dialog.removeAttribute('aria-describedby');
  const amountRow=dialog.querySelector('.dialog-amount');
  amountRow.textContent=amount;
  amountRow.hidden=!amount;
  const detailRow=dialog.querySelector('.dialog-details');
  detailRow.replaceChildren(...(details?[details]:[]));
  detailRow.hidden=!details;
  dialog.querySelector('[value="cancel"]').textContent=cancelLabel;
  const accept=dialog.querySelector('[value="accept"]');
  accept.textContent=confirmLabel;
  accept.classList.toggle('danger',destructive);
  dialog.returnValue='';
  dialog.showModal();
  awaitingAnswer=true;
  return new Promise(resolve=>dialog.addEventListener('close',()=>{
    awaitingAnswer=false;
    detailRow.replaceChildren();
    detailRow.hidden=true;
    resolve(dialog.returnValue==='accept');
  },{once:true}));
}
