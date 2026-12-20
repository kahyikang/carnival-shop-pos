// Expected values for the existing approved rules. Fictional products only.
const line=(qty,{price=600,category='Badges',cost=400,flash=null,buy5=false,code='TEST-A'}={})=>
  ({code,qty,price_cents:price,category,cost_cents:cost,flash_price_cents:flash,buy5_enabled:buy5});
const example=(name,promotion,lines,discount)=>({name,promotion,lines,discount});

export const promotionCases=[
  ...[[1,0],[2,0],[3,100],[4,100],[5,300],[6,300],[8,300],[9,300],[10,1000],[13,1000],[15,1000],[20,1000]]
    .map(([qty,discount])=>example('mix quantity '+qty,'mix',[line(qty)],discount)),
  example('mix spans merchandise categories and product codes','mix',[
    line(1),line(1,{category:'Bags',code:'TEST-B'}),line(1,{category:'Wristbands',code:'TEST-C'}),
    line(2,{category:'Tattoo stickers',code:'TEST-D'}),line(2,{price:500,code:'TEST-E'})],300),
  example('mix excludes other prices','mix',[line(2),line(1,{price:500,code:'TEST-B'})],0),
  ...[[1,0],[2,500],[3,1000],[4,1000],[5,1500],[6,2000]]
    .map(([qty,discount])=>example('scarf quantity '+qty,'scarf',[line(qty,{price:2000,category:'Scarves'})],discount)),
  example('scarf excludes T-shirts','scarf',[line(3,{price:2000,category:'T-shirts'})],0),
  example('scarf excludes other scarf prices','scarf',[line(3,{price:1800,category:'Scarves'})],0),
  example('bulk below RM250','bulk',[line(1,{price:24999})],0),
  example('bulk exactly RM250','bulk',[line(25,{price:1000})],0),
  example('bulk one sen above RM250','bulk',[line(1,{price:25001})],1250),
  example('bulk rounds half sen upwards','bulk',[line(1,{price:25010})],1251),
  example('bulk applies five percent','bulk',[line(26,{price:1000})],1300),
  example('flash approved price and confirmed cost','flash',[line(2,{flash:500})],200),
  example('flash can equal unit cost','flash',[line(2,{flash:500,cost:500})],200),
  example('flash disabled','flash',[line(2)],0),
  example('flash unknown cost','flash',[line(2,{flash:500,cost:null})],0),
  example('flash below cost','flash',[line(2,{flash:500,cost:501})],0),
  example('flash must reduce selling price','flash',[line(2,{flash:600})],0),
  example('buy five needs six units','buy5',[line(5,{buy5:true})],0),
  example('buy five gives one free at six units','buy5',[line(6,{buy5:true})],600),
  example('buy five repeats at twelve units','buy5',[line(12,{buy5:true})],1200),
  example('buy five does not combine different codes','buy5',[line(3,{buy5:true}),line(3,{buy5:true,code:'TEST-B'})],0),
  example('buy five requires product enablement','buy5',[line(6)],0),
  example('buy five cost can equal effective price','buy5',[line(6,{buy5:true,cost:500})],600),
  example('buy five rejects below-cost selling','buy5',[line(6,{buy5:true,cost:501})],0),
  example('buy five requires known cost','buy5',[line(6,{buy5:true,cost:null})],0),
  example('gacha fixed award price','gacha',[line(1),line(1,{price:2000,category:'Scarves',code:'TEST-B'})],1600),
  example('gacha does not stack enabled discounts','gacha',[line(6,{flash:500,buy5:true})],600),
  example('no promotion charges regular price','none',[line(10),line(3,{price:2000,category:'Scarves',code:'TEST-B'})],0),
];

export const combinedBundleCases=[
  ...[[1,0],[2,0],[3,100],[4,100],[5,300],[6,300],[8,400],[9,400],[10,1000],
    [13,1100],[15,1300],[19,1400],[20,2000],[23,2100]]
    .map(([qty,discount])=>example('repeatable mix quantity '+qty,'mix',[line(qty)],discount)),
  ...promotionCases.filter(fixture=>fixture.promotion!=='bulk'&&!fixture.name.startsWith('mix quantity ')),
  example('bulk discount is disabled above RM250','bulk',[line(26,{price:1000})],0),
  example('combined bundles repeat across item codes and do not count a RM20 T-shirt', 'mix_scarf',[
    line(8),line(7,{code:'TEST-B',category:'Bags'}),
    line(2,{code:'TEST-C',price:2000,category:'Scarves'}),line(3,{code:'TEST-D',price:2000,category:'Scarves'}),
    line(1,{code:'TEST-E',price:2000,category:'T-shirts'}),
  ],2800),
  example('combined option needs both bundles','mix_scarf',[line(5),line(1,{price:2000,category:'Scarves',code:'TEST-B'})],0),
  example('combined option needs enough RM6 items','mix_scarf',[line(2),line(3,{price:2000,category:'Scarves',code:'TEST-B'})],0),
];
