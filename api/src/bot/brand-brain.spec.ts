import { brainLanguage, brainOf, brandBlock, DEFAULT_ORDER_FIELDS, goodsPrompt, writtenPrices } from './brand-brain';

const row = {
  id: 'b1',
  name: 'Noor Kolhu',
  is_default: false,
  website_url: 'https://noorkolhu.com.pk',
  bot_notes: 'Hair oil 200 ml Rs 1,500',
  sells: 'GOODS',
  tone: 'professional',
  reply_language: 'roman_ur',
  greeting: null,
  order_fields: null,
};

describe('brand brain', () => {
  it('falls back safely', () => {
    const brain = brainOf(null, 'Digital Maker World');
    expect(brain).toMatchObject({ id: null, name: 'Digital Maker World', sells: 'ART', tone: 'friendly', reply_language: 'auto' });
    expect(brainOf({ ...row, sells: 'x', tone: 'y', reply_language: 'z' }, 'A')).toMatchObject({ sells: 'ART', tone: 'friendly', reply_language: 'auto' });
  });

  it('picks the reply language', () => {
    expect(brainLanguage(brainOf(row, 'A'), 'en')).toBe('ur-Latn');
    expect(brainLanguage({ reply_language: 'auto' }, 'ur')).toBe('ur');
    expect(brainLanguage({ reply_language: 'en' }, 'ur')).toBe('en');
  });

  it('builds the brand block and the products prompt', () => {
    const brain = brainOf(row, 'A');
    expect(brain.order_fields).toBe(DEFAULT_ORDER_FIELDS);
    const block = brandBlock(brain);
    expect(block).toContain('BRAND: Noor Kolhu');
    expect(block).toContain('Roman Urdu');
    expect(block).toContain('No emojis');
    const prompt = goodsPrompt({ brand_name: 'Noor Kolhu', order_fields: 'name, phone' });
    expect(prompt).toContain('virtual sales assistant for Noor Kolhu');
    expect(prompt).toContain('collect these details: name, phone');
  });

  it('reads written prices', () => {
    expect(writtenPrices(['Rs 1,500 for 200 ml', null, '2.5 kg'])).toEqual([1500, 200, 2.5]);
  });
});
