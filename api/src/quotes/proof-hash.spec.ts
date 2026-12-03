import sharp from 'sharp';
import { hashDistance, isSimilar, PROOF_HASH_BITS, proofHash, SIMILAR_MAX_BITS } from './proof-hash';

/** A fake phone receipt drawn only with shapes, so the test needs no fonts. */
function receipt(opts: { amountW?: number; refW?: number; dateW?: number; nameW?: number; layout?: 'a' | 'd' } = {}) {
  const { amountW = 220, refW = 180, dateW = 150, nameW = 200, layout = 'a' } = opts;
  const bars =
    layout === 'a'
      ? [[40, 300, nameW, 14], [40, 340, dateW, 14], [40, 380, refW, 14], [40, 420, 260, 14], [40, 460, 120, 14], [40, 500, 300, 14]]
      : [[40, 200, 300, 40], [40, 280, 100, 100], [160, 280, 180, 20], [160, 320, 140, 20], [40, 420, 300, 60]];
  const rects = bars.map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#475569"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="800"><rect width="400" height="800" fill="#fff"/><rect width="400" height="90" fill="#16a34a"/><circle cx="200" cy="170" r="40" fill="#16a34a"/><rect x="${200 - amountW / 2}" y="230" width="${amountW}" height="34" rx="6" fill="#0f172a"/>${rects}<rect x="40" y="700" width="320" height="48" rx="10" fill="#16a34a"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

describe('hashDistance', () => {
  it('counts differing bits', () => {
    expect(hashDistance('0000', '0000')).toBe(0);
    expect(hashDistance('f0f0', '0f0f')).toBe(16);
    expect(hashDistance('8000', '0000')).toBe(1);
  });

  it('never treats different lengths as similar', () => {
    expect(isSimilar('00', '0000')).toBe(false);
  });
});

describe('proofHash (PDF section 10)', () => {
  it('is 128 hex characters and the same for the same image', async () => {
    const image = await receipt();
    const hash = await proofHash(image);
    expect(hash).toMatch(/^[0-9a-f]+$/);
    expect(hash).toHaveLength(PROOF_HASH_BITS / 4);
    expect(await proofHash(image)).toBe(hash);
  });

  it('recognises the same screenshot after it is re-saved, resized, converted or blurred', async () => {
    const original = await receipt();
    const hash = await proofHash(original);
    const copies = [
      await sharp(original).jpeg({ quality: 50 }).toBuffer(),
      await sharp(original).resize(240).jpeg({ quality: 60 }).toBuffer(),
      await sharp(original).resize(600).jpeg({ quality: 80 }).toBuffer(),
      await sharp(original).webp({ quality: 60 }).toBuffer(),
      await sharp(original).blur(1.2).modulate({ brightness: 1.15 }).jpeg({ quality: 70 }).toBuffer(),
    ];
    for (const copy of copies) expect(isSimilar(hash, await proofHash(copy))).toBe(true);
  });

  it('does not match a receipt with a different layout or many different details', async () => {
    const hash = await proofHash(await receipt());
    expect(isSimilar(hash, await proofHash(await receipt({ layout: 'd' })))).toBe(false);
    expect(isSimilar(hash, await proofHash(await receipt({ amountW: 120, refW: 120, dateW: 120, nameW: 120 })))).toBe(false);
    expect(isSimilar(hash, await proofHash(await receipt({ amountW: 200, refW: 170, dateW: 140, nameW: 190 })))).toBe(false);
  });

  it('documents the limits: a crop is not recognised', async () => {
    const original = await receipt();
    const cropped = await sharp(original).extract({ left: 12, top: 24, width: 376, height: 752 }).png().toBuffer();
    expect(hashDistance(await proofHash(original), await proofHash(cropped))).toBeGreaterThan(SIMILAR_MAX_BITS);
  });

  it('throws for something that is not an image', async () => {
    await expect(proofHash(Buffer.from('not an image'))).rejects.toThrow();
  });
});
