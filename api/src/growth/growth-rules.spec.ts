import {
  cartPermalink,
  cleanArea,
  codePrefix,
  handleFromInput,
  itemsText,
  nextOccurrence,
  occasionDue,
  occasionFromBrief,
  parseReferralCode,
  samePhone,
  validDay,
} from './growth-rules';

const at = (iso: string) => new Date(iso);

describe('growth rules (PDF Phase 2)', () => {
  it('finds a referral code in a message', () => {
    expect(parseReferralCode('Hi, my friend gave me code dmw-3f9a1c')).toBe('DMW-3F9A1C');
    expect(parseReferralCode('code DMW 3F9A1C please')).toBe('DMW-3F9A1C');
    expect(parseReferralCode('DMW-3F9A1CX')).toBeNull();
    expect(parseReferralCode('no code here')).toBeNull();
    expect(codePrefix('DMW-3F9A1C')).toBe('3f9a1c');
  });

  it('next occurrence is this year or next, and 29 February becomes the 28th', () => {
    expect(nextOccurrence(12, 25, at('2026-11-26T10:00:00Z')).toISOString()).toBe('2026-12-25T12:00:00.000Z');
    expect(nextOccurrence(3, 1, at('2026-11-26T10:00:00Z')).toISOString()).toBe('2027-03-01T12:00:00.000Z');
    expect(nextOccurrence(11, 26, at('2026-11-26T23:00:00Z')).toISOString()).toBe('2026-11-26T12:00:00.000Z');
    expect(nextOccurrence(2, 29, at('2026-11-26T10:00:00Z')).toISOString()).toBe('2027-02-28T12:00:00.000Z');
    expect(nextOccurrence(2, 29, at('2027-03-10T10:00:00Z')).toISOString()).toBe('2028-02-29T12:00:00.000Z');
  });

  it('checks real days', () => {
    expect(validDay(2, 29)).toBe(true);
    expect(validDay(2, 30)).toBe(false);
    expect(validDay(4, 31)).toBe(false);
    expect(validDay(13, 1)).toBe(false);
  });

  it('occasion reminder is due 21 days before, once per year', () => {
    const occasion = { month: 12, day: 25, last_reminded_at: null };
    expect(occasionDue(occasion, at('2026-12-01T10:00:00Z'), 21).due).toBe(false);
    expect(occasionDue(occasion, at('2026-12-04T13:00:00Z'), 21).due).toBe(true);
    expect(occasionDue({ ...occasion, last_reminded_at: at('2026-12-04T13:00:00Z') }, at('2026-12-10T10:00:00Z'), 21).due).toBe(false);
    // Last year's reminder does not block this year's.
    expect(occasionDue({ ...occasion, last_reminded_at: at('2025-12-04T13:00:00Z') }, at('2026-12-05T10:00:00Z'), 21).due).toBe(true);
  });

  it('takes yearly occasions from the brief, not moon dates', () => {
    expect(occasionFromBrief('Birthday', 'my wife', at('2026-03-14T00:00:00Z'))).toEqual({ label: 'Birthday (my wife)', month: 3, day: 14 });
    expect(occasionFromBrief('wedding anniversary', null, at('2026-07-02T00:00:00Z'))).toEqual({ label: 'wedding anniversary', month: 7, day: 2 });
    expect(occasionFromBrief('Eid gift', null, at('2026-03-20T00:00:00Z'))).toBeNull();
    expect(occasionFromBrief('Birthday', null, null)).toBeNull();
  });

  it('reads a product handle from a link', () => {
    expect(handleFromInput('https://digitalmaker.world/products/custom-mug?variant=1')).toBe('custom-mug');
    expect(handleFromInput('https://admin.shopify.com/store/x/products/123')).toBe('123');
    expect(handleFromInput('Custom-Mug')).toBe('custom-mug');
    expect(handleFromInput('not a handle!')).toBeNull();
  });

  it('builds a Shopify cart link with the artwork attributes', () => {
    expect(cartPermalink('dmw.myshopify.com', 'gid://shopify/ProductVariant/4455', { dmw_lead: 'a', dmw_order: 'b c' })).toBe(
      'https://dmw.myshopify.com/cart/4455:1?attributes[dmw_lead]=a&attributes[dmw_order]=b%20c',
    );
    expect(cartPermalink('', 'gid://shopify/ProductVariant/4455', {})).toBeNull();
  });

  it('matches phones by the last 10 digits', () => {
    expect(samePhone('+92 314 0127106', '03140127106')).toBe(true);
    expect(samePhone('+1 332 328 4771', '+92 314 0127106')).toBe(false);
    expect(samePhone('', '123')).toBe(false);
  });

  it('short cart summary and a safe print area', () => {
    expect(itemsText([{ title: 'Mug', quantity: 2 }, { title: 'Poster', quantity: 1 }])).toBe('2 x Mug, Poster');
    expect(cleanArea({ x: 90, y: -5, w: 50, h: 'x' })).toEqual({ x: 90, y: 0, w: 10, h: 40 });
  });
});
