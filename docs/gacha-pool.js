export const prizes = [
  { id: 'grand', label: '10-F01 (RM80)', weight: 50 },
  { id: 'set', label: 'RM30 or RM40 badge set', weight: 100 },
  { id: 'scarf', label: 'Scarf', weight: 200 },
  { id: 'badge', label: 'Badge', weight: 6650 },
  { id: 'tattoo', label: 'Tattoo Sticker', weight: 1000 },
  { id: 'wristband', label: 'Wristband', weight: 1000 },
  { id: 'bag', label: 'Bag', weight: 1000 },
];

const legacyPrizes=[
  {id:'grand',label:'Badge set',weight:50},
  {id:'scarf',label:'Scarf',weight:100},
  {id:'badge',label:'Badge',weight:6850},
  ...prizes.slice(4),
];
const oddsFor=pool=>pool.has('set')?prizes:legacyPrizes;

const ordinaryCategories = new Map([
  ['Badges', 'badge'], ['Tattoo stickers', 'tattoo'], ['Wristbands', 'wristband'], ['Bags', 'bag'],
]);

export function prizeCategory(product, newTiers = true) {
  if (product.active !== true || product.pending || !Number.isInteger(product.stock) ||
      product.stock <= 0 || !Number.isInteger(product.price_cents) || product.price_cents <= 0) return null;
  if (newTiers&&product.code.toUpperCase()==='10-F01') return product.price_cents===8000?'grand':null;
  if (product.category === 'Sets') {
    if (!newTiers) return 'grand';
    return [3000,4000].includes(product.price_cents)?'set':null;
  }
  if (product.category === 'Scarves') return 'scarf';
  return product.price_cents === 600 ? ordinaryCategories.get(product.category) ?? null : null;
}

export function buildPrizePool(products, newTiers = true) {
  if (!Array.isArray(products)) throw Error('Inventory response was unreadable.');
  const pool = new Map((newTiers?prizes:legacyPrizes).map(({id}) => [id, []]));
  for (const product of products) {
    const category = prizeCategory(product,newTiers);
    if (category) pool.get(category).push({code:product.code, name:product.name, category,
      ...(product.product_id?{product_id:product.product_id}:{}),
      ...(product.original_code?{original_code:product.original_code}:{}),
      ...(product.photo_revision?{photo_revision:product.photo_revision}:{})});
  }
  return pool;
}

export function missingPrizes(pool) {
  return oddsFor(pool).filter(({id}) => !pool.get(id)?.length).map(({label}) => label);
}

export function buildConfiguredPool(settings) {
  const enabled=prizes.filter(({id})=>(settings.play_odds??settings.odds)[id]>0);
  const pool=new Map(enabled.map(({id})=>[id,[]]));
  for(const item of settings.items) {
    if(item.available>0&&pool.has(item.category)) pool.get(item.category).push(item);
  }
  return {pool,missing:enabled.filter(({id})=>!pool.get(id).length).map(({label})=>label),dailyLimitReached:enabled.length===0};
}

export function prizeForTicket(ticket, odds = prizes) {
  if (!Number.isInteger(ticket) || ticket < 0 || ticket >= 10000) throw RangeError('Invalid prize ticket.');
  for (const prize of odds) {
    if (ticket < prize.weight) return prize;
    ticket -= prize.weight;
  }
}

// Reject the uneven tail of uint32 values to avoid modulo bias.
export function randomBelow(limit) {
  const sample = new Uint32Array(1);
  const bound = 2 ** 32 - (2 ** 32 % limit);
  do { crypto.getRandomValues(sample); } while (sample[0] >= bound);
  return sample[0] % limit;
}

export function drawPrize(pool, random = randomBelow) {
  if (missingPrizes(pool).length) throw Error('Every prize category must have stock.');
  const category = prizeForTicket(random(10000),oddsFor(pool));
  const items = pool.get(category.id);
  return items[random(items.length)];
}

export const demoProducts = [
  ['2016-P02', 'Sample badge set', 'Sets', 3000],
  ['DEMO-S01', 'Sample scarf', 'Scarves', 2000],
  ['DEMO-B01', 'Sample star badge', 'Badges', 600],
  ['DEMO-B02', 'Sample moon badge', 'Badges', 600],
  ['DEMO-T01', 'Sample tattoo sticker', 'Tattoo stickers', 600],
  ['DEMO-W01', 'Sample wristband', 'Wristbands', 600],
  ['DEMO-G01', 'Sample string bag', 'Bags', 600],
  ['10-F01', 'Sample Grand Prize badge set', 'Folders & posters', 8000],
].map(([code,name,category,price_cents]) => ({code,name,category,price_cents,stock:5,active:true}));
