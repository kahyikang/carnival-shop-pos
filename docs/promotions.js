import {options} from './pricing.js?v=flash-sale-mode';

// Selection changes the cashier workflow only. All discounts come from pricing.js.
export class PromotionSelection {
  selected = 'none';
  manual = false;

  quote(lines, gacha = false, flashActive = false) {
    const sub = lines.reduce((sum, line) => sum + line.price_cents * line.qty, 0);
    const count = lines.reduce((sum, line) => sum + line.qty, 0);
    const opts = gacha
      ? [{id:'gacha', label:'Gacha · RM5 per roll', discount:sub - count * 500}]
      : options(lines, flashActive);
    const recommended = opts.reduce((best, option) => option.discount > best.discount ? option : best);
    if (!this.manual || !opts.some(option => option.id === this.selected)) {
      this.selected = recommended.id;
      this.manual = false;
    }
    const choice = opts.find(option => option.id === this.selected);
    return {ls:lines, sub, count, opts, recommended, selected:choice.id,
      disc:choice.discount, total:sub - choice.discount, automatic:!this.manual};
  }

  select(id, lines, gacha = false, flashActive = false) {
    if (id === 'auto') return this.recommend(lines, gacha, flashActive);
    const quote = this.quote(lines, gacha, flashActive);
    if (!quote.opts.some(option => option.id === id)) throw new Error('Promotion is no longer eligible.');
    this.selected = id;
    this.manual = true;
    return this.quote(lines, gacha, flashActive);
  }

  recommend(lines, gacha = false, flashActive = false) {
    this.manual = false;
    return this.quote(lines, gacha, flashActive);
  }
}
