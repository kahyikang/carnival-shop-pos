const jpegPrefix='data:image/jpeg;base64,';

export async function encodeProductImage(file){
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>20_000_000){
    throw Error('Choose a JPEG, PNG or WebP image up to 20 MB.');
  }
  const bitmap=await createImageBitmap(file);
  try{
    const canvas=document.createElement('canvas');
    const size=Math.min(1,800/Math.max(bitmap.width,bitmap.height));
    canvas.width=Math.max(1,Math.round(bitmap.width*size));
    canvas.height=Math.max(1,Math.round(bitmap.height*size));
    const context=canvas.getContext('2d',{alpha:false});
    context.fillStyle='white';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    for(const quality of [.85,.65,.45,.25]){
      const base64=canvas.toDataURL('image/jpeg',quality).slice(jpegPrefix.length);
      if(base64&&base64.length<=240_000)return base64;
    }
    throw Error('This image is too large after compression. Choose a smaller image.');
  }finally{
    bitmap.close();
  }
}

export const jpegUrl=base64=>jpegPrefix+base64;

export function createProductImages(rpc,token){
  const cache=new Map();
  function load(code,revision){
    if(!revision||!token())return Promise.resolve(null);
    const saved=cache.get(code);
    if(saved?.revision===revision)return saved.result;
    const result=rpc('pos_item_photo',{p_token:token(),p_code:code})
      .then(data=>typeof data==='string'&&data?jpegUrl(data):null)
      .catch(()=>{
        if(cache.get(code)?.result===result)cache.delete(code);
        return null;
      });
    cache.set(code,{revision,result});
    return result;
  }
  function hydrate(root){
    for(const image of root.querySelectorAll('img[data-photo-code]')){
      load(image.dataset.photoCode,Number(image.dataset.photoRevision)).then(url=>{
        if(url&&image.isConnected)image.src=url;
      });
    }
  }
  return {load,hydrate};
}
