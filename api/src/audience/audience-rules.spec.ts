import { createHash } from 'crypto';
import { cell, cleanFilters, metaRow, normEmail, normName, normPhone, splitName, uniqueRows } from './audience-rules';

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

describe('audience rules', () => {
  it('normalises like Meta asks', () => {
    expect(normEmail('  Ali.Khan@Gmail.COM ')).toBe('ali.khan@gmail.com');
    expect(normEmail('not an email')).toBeNull();
    expect(normPhone('+92 300-1234567')).toBe('923001234567');
    expect(normPhone('123')).toBeNull();
    expect(normName("  O'Brien-Smith ")).toBe('obriensmith');
    expect(normName('New York')).toBe('newyork');
    expect(splitName('Ali Raza Khan')).toEqual({ fn: 'ali', ln: 'razakhan' });
    expect(splitName('Website visitor')).toEqual({ fn: null, ln: null });
  });

  it('hashes every value and skips people without contact', () => {
    const row = metaRow({ name: 'Ali Khan', phone: '923001234567', email: 'Ali@x.com', city: 'Lahore', country: 'PK' }, true)!;
    expect(row.email).toBe(sha('ali@x.com'));
    expect(row.phone).toBe(sha('923001234567'));
    expect(row.fn).toBe(sha('ali'));
    expect(row.ct).toBe(sha('lahore'));
    expect(row.country).toBe(sha('pk'));
    expect(metaRow({ name: 'Sara', phone: null, email: null, city: null, country: 'PK' }, true)).toBeNull();
    expect(metaRow({ name: null, phone: '923001234567', email: null, city: null, country: null }, false)).toEqual({ email: '', phone: '923001234567', fn: '', ln: '', ct: '', country: '' });
  });

  it('removes repeats', () => {
    const a = { email: 'a', phone: '1', fn: '', ln: '', ct: '', country: '' };
    expect(uniqueRows([a, { ...a, email: '' }, { ...a, phone: '2', email: 'b' }])).toHaveLength(2);
  });

  it('keeps only known filters', () => {
    expect(cleanFilters({ group: 'hacker' as never, channels: ['INSTAGRAM', 'bad value', 'INSTAGRAM'], countries: ['pk', 'Pakistan'], active_days: -1, contact: 'phone' })).toEqual({
      brand_id: null,
      group: 'all',
      channels: ['INSTAGRAM'],
      countries: ['PK'],
      interest: null,
      campaign_id: null,
      active_days: null,
      contact: 'phone',
    });
  });

  it('makes safe cells', () => {
    expect(cell('+923001234567')).toBe('+923001234567');
    expect(cell('+cmd|calc')).toBe("'+cmd|calc");
    expect(cell('-2+3')).toBe("'-2+3");
    expect(cell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(cell('a, "b"')).toBe('"a, ""b"""');
  });
});
