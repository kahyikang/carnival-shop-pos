export const prizes = [
  { id: 'grand', label: 'Complete Badge Set', weight: 50 },
  { id: 'scarf', label: 'Scarf', weight: 100 },
  { id: 'badge', label: 'Badge', weight: 6850 },
  { id: 'tattoo', label: 'Tattoo Sticker', weight: 1000 },
  { id: 'wristband', label: 'Wristband', weight: 1000 },
  { id: 'bag', label: 'Bag', weight: 1000 },
];

// Complete RM30 sets without a folder or poster, approved for the grand prize.
const grandCodes = new Set(['2016-P02', '2018-F02a', '2018-F02b', '2019-B03 SET', '2019-B04 SET']);
const ordinaryCategories = new Map([
  ['Badges', 'badge'], ['Tattoo stickers', 'tattoo'], ['Wristbands', 'wristband'], ['Bags', 'bag'],
]);

export function prizeCategory(product) {
  if (product.active === false || product.pending || !Number.isInteger(product.stock) ||
      product.stock <= 0 || !Number.isInteger(product.price_cents) || product.price_cents <= 0) return null;
  if (grandCodes.has(product.original_code??product.code)) {
    return product.category === 'Sets' && product.price_cents === 3000 ? 'grand' : null;
  }
  if (product.category === 'Scarves') return 'scarf';
  return product.price_cents === 600 ? ordinaryCategories.get(product.category) ?? null : null;
}

export function buildPrizePool(products) {
  if (!Array.isArray(products)) throw Error('Inventory response was unreadable.');
  const pool = new Map(prizes.map(({id}) => [id, []]));
  for (const product of products) {
    const category = prizeCategory(product);
    if (category) pool.get(category).push({code:product.code, name:product.name, category,
      ...(product.product_id?{product_id:product.product_id}:{}),
      ...(product.original_code?{original_code:product.original_code}:{}),
      ...(product.photo_revision?{photo_revision:product.photo_revision}:{})});
  }
  return pool;
}

export function missingPrizes(pool) {
  return prizes.filter(({id}) => !pool.get(id)?.length).map(({label}) => label);
}

export function prizeForTicket(ticket) {
  if (!Number.isInteger(ticket) || ticket < 0 || ticket >= 10000) throw RangeError('Invalid prize ticket.');
  for (const prize of prizes) {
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
  const category = prizeForTicket(random(10000));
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
].map(([code,name,category,price_cents]) => ({code,name,category,price_cents,stock:5}));
