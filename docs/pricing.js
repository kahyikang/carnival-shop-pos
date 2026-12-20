export const money = cents => 'RM'+(cents/100).toFixed(2);
export function bundleDiscount(n, tiers) {
  const dp=Array(n+1).fill(0);
  for(let i=1;i<=n;i++) for(const [q,d] of tiers) if(i>=q) dp[i]=Math.max(dp[i],dp[i-q]+d);
  return dp[n];
}
export function options(lines) {
  const subtotal=lines.reduce((s,l)=>s+l.price_cents*l.qty,0);
  const mix=lines.filter(l=>l.price_cents===600).reduce((s,l)=>s+l.qty,0);
  const mixDiscount = mix >= 10 ? 1000 : mix >= 5 ? 300 : mix >= 3 ? 100 : 0;
  const scarf=lines.filter(l=>l.category==='Scarves'&&l.price_cents===2000).reduce((s,l)=>s+l.qty,0);
  const flash=lines.reduce((s,l)=>s+(l.flash_price_cents!=null&&l.cost_cents!=null&&l.flash_price_cents>=l.cost_cents&&l.flash_price_cents<l.price_cents?(l.price_cents-l.flash_price_cents)*l.qty:0),0);
  const buy5=lines.reduce((s,l)=>s+(l.buy5_enabled&&l.cost_cents!=null&&l.price_cents*5>=l.cost_cents*6?Math.floor(l.qty/6)*l.price_cents:0),0);
  return [
    {id:'none',label:'No promotion',discount:0},
    {id:'mix',label:'Mix & Match',discount:mixDiscount},
    {id:'scarf',label:'Scarf bundle',discount:bundleDiscount(scarf,[[2,500],[3,1000]])},
    {id:'bulk',label:'Bulk purchase (over RM250)',discount:subtotal>25000?Math.round(subtotal*0.05):0},
    {id:'flash',label:'Flash sale',discount:flash},
    {id:'buy5',label:'Buy 5 Free 1 (same code)',discount:buy5},
  ].filter(x=>x.id==='none'||x.discount>0);
}
