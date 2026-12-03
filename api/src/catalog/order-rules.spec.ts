import { buildOrder, catalogPrompt, isCancel, isYes, missingText, nextCode, NEXT_STATUS, orderSummary, pictureCodes } from './order-rules';

const catalog = [
  { code: 'P1', name: 'Hair oil 200 ml', price: 1500, options: '200 ml', in_stock: true },
  { code: 'P2', name: 'Hair oil 100 ml', price: 900, options: null, in_stock: false },
];
const delivery = { currency: 'PKR', delivery_fee: 200, free_delivery_over: 3000 };
const base = { name: 'Ali Khan', phone: '0300 1234567', city: 'Lahore', address: 'House 5, Street 2, Model Town', notes: null };

describe('order rules', () => {
  it('works out totals from the catalog, never from the chat', () => {
    const r = buildOrder({ ...base, items: [{ code: 'p1', quantity: 1, option: null }] }, catalog, delivery);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.order).toMatchObject({ subtotal: 1500, delivery_fee: 200, total: 1700, phone: '923001234567', currency: 'PKR' });
  });

  it('gives free delivery over the limit and merges the same item', () => {
    const r = buildOrder({ ...base, items: [{ code: 'P1', quantity: 1, option: null }, { code: 'P1', quantity: 1, option: null }] }, catalog, delivery);
    expect(r.ok && r.order.items.length === 1 && r.order.items[0].quantity === 2 && r.order.delivery_fee === 0 && r.order.total === 3000).toBe(true);
  });

  it('lists what is missing and what is sold out', () => {
    const r = buildOrder({ items: [{ code: 'P2', quantity: 1, option: null }, { code: 'P9', quantity: 1, option: null }], name: 'A', phone: '12', city: null, address: null, notes: null }, catalog, delivery);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.missing).toEqual(['product', 'name', 'phone', 'city', 'address']);
    expect(r.sold_out).toEqual(['Hair oil 100 ml']);
    expect(missingText(r.missing, r.sold_out, 'ur-Latn')).toContain('stock mein nahi');
  });

  it('caps quantities', () => {
    const r = buildOrder({ ...base, items: [{ code: 'P1', quantity: 900, option: null }] }, catalog, delivery);
    expect(r.ok && r.order.items[0].quantity).toBe(50);
  });

  it('writes the summary', () => {
    const r = buildOrder({ ...base, items: [{ code: 'P1', quantity: 1, option: '200 ml' }] }, catalog, delivery);
    if (!r.ok) throw new Error('order');
    const text = orderSummary(r.order, 'en');
    expect(text).toContain('1 x Hair oil 200 ml (200 ml): PKR 1,500');
    expect(text).toContain('Total: PKR 1,700, cash on delivery');
    expect(text).toContain('Reply YES');
  });

  it('reads yes and cancel', () => {
    for (const yes of ['yes', 'Haan ji', 'ok', 'Theek hai', 'YES please', 'ji order place kar do', 'جی']) expect(isYes(yes)).toBe(true);
    for (const no of ['no', 'nahi', 'ok but change the size', 'yes 2 bottles please', 'what is the price?', '']) expect(isYes(no)).toBe(false);
    expect(isCancel('cancel kar do')).toBe(true);
    expect(isCancel('nahi chahiye')).toBe(true);
    expect(isCancel('2 bottles')).toBe(false);
  });

  it('finds picture codes and the next code', () => {
    expect(pictureCodes('Here it is [P1] [p2] [P1]')).toEqual({ text: 'Here it is', codes: ['P1', 'P2'] });
    expect(nextCode(['P1', 'P9', 'X'])).toBe('P10');
    expect(nextCode([])).toBe('P1');
  });

  it('has a catalog block and safe status moves', () => {
    const block = catalogPrompt(catalog, delivery);
    expect(block).toContain('[P1] Hair oil 200 ml: PKR 1,500');
    expect(block).toContain('SOLD OUT');
    expect(block).toContain('free when the order is PKR 3,000 or more');
    expect(catalogPrompt([], delivery)).toBe('');
    expect(NEXT_STATUS.DELIVERED).toEqual([]);
    expect(NEXT_STATUS.DRAFT).not.toContain('PLACED');
  });
});
