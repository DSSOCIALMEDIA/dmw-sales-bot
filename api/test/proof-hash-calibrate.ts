/**
 * Helps you choose SIMILAR_MAX_BITS with REAL receipts before switching PROOF_SIMILARITY on.
 *
 * 1. Put 10 to 30 real payment screenshots in a folder (black out names and numbers if you share them).
 *    Include a few you know are the SAME receipt saved or sent twice, and many that are DIFFERENT payments from the same app.
 * 2. From the api folder run:   npx tsx test/proof-hash-calibrate.ts ./path/to/folder
 * 3. Read the list, closest pairs first. Pick a limit that is above your known copies
 *    and below your known different payments, then set SIMILAR_MAX_BITS in src/quotes/proof-hash.ts.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { hashDistance, PROOF_HASH_BITS, proofHash, SIMILAR_MAX_BITS } from '../src/quotes/proof-hash';

async function main() {
  const folder = process.argv[2];
  if (!folder) {
    console.error('Usage: npx tsx test/proof-hash-calibrate.ts ./folder-with-screenshots');
    process.exit(1);
  }
  const files = readdirSync(folder).filter((name) => /\.(png|jpe?g|webp)$/i.test(name));
  const hashes: { name: string; hash: string }[] = [];
  for (const name of files) {
    try {
      hashes.push({ name, hash: await proofHash(readFileSync(join(folder, name))) });
    } catch {
      console.warn(`Skipped (not readable as an image): ${name}`);
    }
  }
  const pairs: { a: string; b: string; bits: number }[] = [];
  for (let i = 0; i < hashes.length; i++) {
    for (let j = i + 1; j < hashes.length; j++) pairs.push({ a: hashes[i].name, b: hashes[j].name, bits: hashDistance(hashes[i].hash, hashes[j].hash) });
  }
  pairs.sort((x, y) => x.bits - y.bits);
  console.log(`${hashes.length} images, ${pairs.length} pairs. Current limit: ${SIMILAR_MAX_BITS} of ${PROOF_HASH_BITS} bits.\n`);
  for (const { a, b, bits } of pairs.slice(0, 40)) console.log(`${String(bits).padStart(4)}  ${bits <= SIMILAR_MAX_BITS ? 'SIMILAR' : '       '}  ${a}  <->  ${b}`);
}

void main();
