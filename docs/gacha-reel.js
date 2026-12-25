const scrollTime=5000;

export function createReel(items,winner,random,previous=[]){
  const decoys=items.filter(item=>item.code!==winner.code);
  const stop=24+random(5);
  const cards=[];
  for(let index=0;index<stop+5;index++){
    const previousCard=cards.at(-1);
    const unrepeatable=decoys.filter(item=>item.code!==previousCard?.code);
    const choices=unrepeatable.length?unrepeatable:decoys;
    cards.push(index===stop||!choices.length?winner:choices[random(choices.length)]);
  }
  if(cards.length===previous.length&&cards.every((card,index)=>card.code===previous[index])){
    const alternative=decoys.find(item=>[2,3,4].every(index=>cards[index].code!==item.code));
    if(alternative)cards[3]=alternative;
  }
  return {cards,stop};
}

export function createDoorGame({stage,reel,track,artwork,random,reducedMotion}){
  const camera=stage.querySelector('.door-camera');
  const leaf=stage.querySelector('.door-leaf');
  let previous=[];
  let winnerCard;

  function writeCard(card,item){
    card.dataset.code=item.code;
    card.dataset.category=item.category;
    const image=document.createElement('span');
    image.className='reel-card-art';
    image.append(artwork(item));
    const code=document.createElement('strong');
    code.textContent=item.code;
    card.replaceChildren(image,code);
  }

  async function roll(pool,winner,speed=1){
    const {cards,stop}=createReel([...pool.values()].flat(),winner,random,previous);
    previous=cards.map(item=>item.code);
    track.replaceChildren(...cards.map(item=>{
      const card=document.createElement('div');
      card.className='reel-card';
      writeCard(card,item);
      return card;
    }));
    const center=index=>'translateX(calc(50cqw - var(--card-width)/2 - '+index+' * (var(--card-width) + var(--card-gap))))';
    track.style.transform=center(2);
    if(!reducedMotion.matches){
      await leaf.animate([{transform:'rotateY(0)'},{transform:'rotateY(-102deg)'}],
        {duration:500*speed,easing:'ease-in-out',fill:'forwards'}).finished;
      await camera.animate([{transform:'scale(1)'},{transform:'scale(3.4)'}],
        {duration:530*speed,easing:'ease-in',fill:'forwards'}).finished;
    }
    stage.hidden=true;
    reel.hidden=false;
    if(!reducedMotion.matches){
      await track.animate([{transform:center(2)},{transform:center(stop)}],
        {duration:scrollTime*speed,easing:'cubic-bezier(.12,.72,.2,1)'}).finished;
    }
    track.style.transform=center(stop);
    winnerCard=track.children[stop];
    winnerCard.classList.add('is-winner');
  }

  function reset(){
    stage.hidden=false;
    reel.hidden=true;
    winnerCard=undefined;
    for(const element of [leaf,camera,track]) for(const animation of element.getAnimations()) animation.cancel();
    track.replaceChildren();
  }

  return {roll,reset,updateWinner:item=>{if(winnerCard)writeCard(winnerCard,item);}};
}
