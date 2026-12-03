import sharp from 'sharp';

/**
 * A "looks like" fingerprint for payment screenshots (PDF section 10: perceptual hash).
 *
 * A normal hash (sha256) only catches the very same file. This one also survives a re-save,
 * a resize, a WebP/JPEG conversion and a bit of blur, so a screenshot sent again in a new file is noticed.
 *
 * Known limits, measured on test images (see proof-hash.spec.ts):
 *  - A crop of even 3 percent breaks it.
 *  - Two real receipts from the same bank app look alike, so a match is only a HINT for the person who verifies.
 */
const GRID = 16;
const DEAD_ZONE = 8; // Grey-level change that counts as an edge. Keeps JPEG noise in flat areas out of the hash.
export const PROOF_HASH_BITS = GRID * GRID * 2;
/** Hamming distance (out of 512 bits) at or below which two screenshots count as "similar". A first guess from test images: tune it with real receipts (test/proof-hash-calibrate.ts). */
export const SIMILAR_MAX_BITS = 16;

/** 128 hex characters. Throws if the bytes are not a readable image. */
export async function proofHash(image: Buffer): Promise<string> {
  const { data } = await sharp(image, { failOn: 'none' })
    .greyscale()
    .normalise()
    .resize(GRID + 1, GRID, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let bits = '';
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const step = data[y * (GRID + 1) + x + 1] - data[y * (GRID + 1) + x];
      bits += step > DEAD_ZONE ? '1' : '0';
      bits += step < -DEAD_ZONE ? '1' : '0';
    }
  }
  let hex = '';
  for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

const POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/** Number of differing bits between two hashes. Different lengths are never similar. */
export function hashDistance(a: string, b: string): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let distance = 0;
  for (let i = 0; i < a.length; i++) distance += POPCOUNT[parseInt(a[i], 16) ^ parseInt(b[i], 16)] ?? 0;
  return distance;
}

export function isSimilar(a: string, b: string, maxBits = SIMILAR_MAX_BITS): boolean {
  return hashDistance(a, b) <= maxBits;
}
