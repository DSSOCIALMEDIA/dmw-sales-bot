import { artistScores, canCheck, evaluateGate, finalName, GATES, imageInfo, resolutionOk, revisionAllowed } from './production-rules';

function chunk(type: string, body: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), body, Buffer.alloc(4)]);
}

function png(width: number, height: number, colourType: number, dpi?: number) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (dpi) {
    const phys = Buffer.alloc(9);
    const ppm = Math.round(dpi / 0.0254);
    phys.writeUInt32BE(ppm, 0);
    phys.writeUInt32BE(ppm, 4);
    phys[8] = 1;
    parts.push(chunk('pHYs', phys));
  }
  parts.push(chunk('IDAT', Buffer.alloc(2)), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function jpeg(width: number, height: number, components: number, dpi: number) {
  const app0 = Buffer.alloc(18);
  app0.writeUInt16BE(0xffe0, 0);
  app0.writeUInt16BE(16, 2);
  app0.write('JFIF\0', 4, 'latin1');
  app0[9] = 1;
  app0[10] = 1;
  app0[11] = 1;
  app0.writeUInt16BE(dpi, 12);
  app0.writeUInt16BE(dpi, 14);
  const sof = Buffer.alloc(10);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = components;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(9)]);
}

describe('QC gates (PDF section 12)', () => {
  it('passes only when every item is true', () => {
    const auto = { six_answers: { ok: true }, references_clear: { ok: true }, no_ip_flag: { ok: true }, terms_agreed: { ok: true }, payment_confirmed: { ok: true } };
    expect(evaluateGate(1, auto, { date_fits_queue: true }).passed).toBe(true);
    expect(evaluateGate(1, auto, {}).passed).toBe(false);
    expect(evaluateGate(1, { ...auto, payment_confirmed: { ok: false } }, { date_fits_queue: true }).passed).toBe(false);
  });

  it('auto items cannot be ticked by hand', () => {
    const result = evaluateGate(2, {}, { pose_count_framing: true, likeness: true, composition: true, watermark: true, revision_counter: true });
    expect(result.passed).toBe(false);
    expect(result.items.find((item) => item.key === 'watermark')?.ok).toBe(false);
  });

  it('PM checks gates 1 and 2, only the super admin checks 3 and 4', () => {
    expect(canCheck(1, 'PM')).toBe(true);
    expect(canCheck(2, 'PM')).toBe(true);
    expect(canCheck(3, 'PM')).toBe(false);
    expect(canCheck(4, 'PM')).toBe(false);
    expect(canCheck(4, 'SUPER_ADMIN')).toBe(true);
    expect(canCheck(2, 'ARTIST')).toBe(false);
    expect(Object.keys(GATES)).toEqual(['1', '2', '3', '4']);
  });

  it('revisions: 2 at sketch, 1 at colour', () => {
    expect(revisionAllowed('sketch', 1)).toBe(true);
    expect(revisionAllowed('sketch', 2)).toBe(false);
    expect(revisionAllowed('colour', 0)).toBe(true);
    expect(revisionAllowed('colour', 1)).toBe(false);
  });

  it('artist average under 80 is flagged for review', () => {
    const scores = artistScores([
      { artist_id: 'a', qc_points: 100 },
      { artist_id: 'a', qc_points: 90 },
      { artist_id: 'b', qc_points: 70 },
      { artist_id: null, qc_points: 0 },
    ]);
    expect(scores).toEqual([
      { artist_id: 'a', orders: 2, average: 95, needs_review: false },
      { artist_id: 'b', orders: 1, average: 70, needs_review: true },
    ]);
  });
});

describe('final file checks', () => {
  it('reads PNG size, DPI and colour mode', () => {
    expect(imageInfo(png(3600, 4800, 6, 300))).toEqual({ format: 'png', width: 3600, height: 4800, dpi: 300, rgb: true });
    expect(imageInfo(png(800, 600, 0)).rgb).toBe(false);
    expect(imageInfo(png(800, 600, 2)).dpi).toBeNull();
  });

  it('reads JPEG size, DPI and colour mode', () => {
    expect(imageInfo(jpeg(2400, 3000, 3, 300))).toEqual({ format: 'jpeg', width: 2400, height: 3000, dpi: 300, rgb: true });
    expect(imageInfo(jpeg(2400, 3000, 4, 72)).rgb).toBe(false);
    expect(imageInfo(Buffer.from('not an image')).format).toBeNull();
  });

  it('print needs 300 DPI, web needs 2000 px', () => {
    expect(resolutionOk(imageInfo(png(3600, 4800, 2, 300)))).toBe(true);
    expect(resolutionOk(imageInfo(png(2400, 1600, 2, 72)))).toBe(true);
    expect(resolutionOk(imageInfo(png(1200, 900, 2, 72)))).toBe(false);
  });

  it('names the file orderid_clientname_final', () => {
    expect(finalName('a1b2c3d4-0000-0000-0000-000000000000', 'Ayesha Khan', 'png')).toBe('a1b2c3d4_ayesha_khan_final.png');
    expect(finalName('a1b2c3d4-0000', null, 'jpg')).toBe('a1b2c3d4_client_final.jpg');
    expect(finalName('a1b2c3d4-0000', '../../etc', 'png')).toBe('a1b2c3d4_etc_final.png');
  });
});
