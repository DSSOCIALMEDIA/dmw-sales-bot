/**
 * PDF section 12. Pure rules, unit tested: the four QC gates, image checks for the final file,
 * revision limits and artist scores.
 */

export type Gate = 1 | 2 | 3 | 4;

export interface GateItem {
  key: string;
  label: string;
  /** Checked by the system. The others are ticked by the person checking. */
  auto: boolean;
}

export const GATES: Record<Gate, { title: string; roles: string[]; items: GateItem[] }> = {
  1: {
    title: 'Brief',
    roles: ['SUPER_ADMIN', 'PM'],
    items: [
      { key: 'six_answers', label: 'All 6 brief answers', auto: true },
      { key: 'references_clear', label: 'Clear references, design check passed', auto: true },
      { key: 'no_ip_flag', label: 'No open IP flag', auto: true },
      { key: 'terms_agreed', label: 'Terms agreed', auto: true },
      { key: 'payment_confirmed', label: 'Payment confirmed', auto: true },
      { key: 'date_fits_queue', label: 'Delivery date fits the artist queue', auto: false },
    ],
  },
  2: {
    title: 'Sketch',
    roles: ['SUPER_ADMIN', 'PM'],
    items: [
      { key: 'pose_count_framing', label: 'Pose, number of people and framing match the brief', auto: false },
      { key: 'likeness', label: 'Likeness matches the reference', auto: false },
      { key: 'composition', label: 'Composition fits the size and use', auto: false },
      { key: 'watermark', label: 'Watermarked preview made', auto: true },
      { key: 'revision_counter', label: 'Revision counter updated', auto: true },
    ],
  },
  3: {
    title: 'Colour',
    roles: ['SUPER_ADMIN'],
    items: [
      { key: 'palette', label: 'Palette matches the notes', auto: false },
      { key: 'anatomy', label: 'Anatomy, hands, eyes and symmetry are right', auto: false },
      { key: 'no_ai_or_stolen', label: 'No AI traces or stolen elements (reverse image search done)', auto: false },
      { key: 'text_spelling', label: 'Any text is spelled as confirmed', auto: false },
      { key: 'watermark', label: 'Watermarked preview made', auto: true },
    ],
  },
  4: {
    title: 'Final',
    roles: ['SUPER_ADMIN'],
    items: [
      { key: 'resolution', label: 'Resolution: 300 DPI for print, or at least 2000 px for web', auto: true },
      { key: 'colour_mode', label: 'Colour mode is RGB', auto: true },
      { key: 'png_and_jpg', label: 'PNG and JPG both uploaded', auto: true },
      { key: 'source_if_bought', label: 'Source file (PSD or AI) included only if bought', auto: true },
      { key: 'naming', label: 'Files named orderid_clientname_final', auto: true },
      { key: 'matches_preview', label: 'Looks the same as the approved colour preview', auto: false },
      { key: 'late_reason', label: 'Late delivery reason logged, if late', auto: true },
    ],
  },
};

export function canCheck(gate: Gate, role: string) {
  return GATES[gate].roles.includes(role);
}

export interface GateResult {
  passed: boolean;
  items: (GateItem & { ok: boolean; detail?: string })[];
}

/** A gate passes only when every item is true. Auto items cannot be ticked by hand. */
export function evaluateGate(gate: Gate, auto: Record<string, { ok: boolean; detail?: string }>, ticked: Record<string, boolean>): GateResult {
  const items = GATES[gate].items.map((item) => {
    if (item.auto) return { ...item, ok: Boolean(auto[item.key]?.ok), detail: auto[item.key]?.detail };
    return { ...item, ok: ticked[item.key] === true };
  });
  return { passed: items.every((item) => item.ok), items };
}

/** Included revisions (policy: 2 at sketch, 1 at colour, small fixes at final). */
export const REVISIONS_INCLUDED = { sketch: 2, colour: 1 } as const;

export function revisionAllowed(kind: 'sketch' | 'colour', used: number) {
  return used < REVISIONS_INCLUDED[kind];
}

/** A failed gate costs the artist QC points. */
export const GATE_FAIL_POINTS = 10;

/** Average QC points per artist. Under 80 in a month is reviewed by the super admin. */
export function artistScores(orders: { artist_id: string | null; qc_points: number }[]) {
  const byArtist = new Map<string, number[]>();
  for (const order of orders) {
    if (!order.artist_id) continue;
    byArtist.set(order.artist_id, [...(byArtist.get(order.artist_id) ?? []), order.qc_points]);
  }
  return [...byArtist.entries()].map(([artist_id, points]) => {
    const average = Math.round(points.reduce((sum, value) => sum + value, 0) / points.length);
    return { artist_id, orders: points.length, average, needs_review: average < 80 };
  });
}

export interface ImageInfo {
  format: 'png' | 'jpeg' | null;
  width: number | null;
  height: number | null;
  dpi: number | null;
  rgb: boolean | null;
}

/** Reads size, DPI and colour mode from a PNG or JPEG without any image library. */
export function imageInfo(data: Buffer): ImageInfo {
  const none: ImageInfo = { format: null, width: null, height: null, dpi: null, rgb: null };
  if (data.length > 33 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    const colourType = data[25];
    let dpi: number | null = null;
    // Walk the chunks to find pHYs (pixels per metre).
    for (let at = 8; at + 12 <= data.length; ) {
      const length = data.readUInt32BE(at);
      const type = data.subarray(at + 4, at + 8).toString('latin1');
      if (type === 'pHYs' && length >= 9 && data[at + 16] === 1) dpi = Math.round(data.readUInt32BE(at + 8) * 0.0254);
      if (type === 'IDAT' || type === 'IEND') break;
      at += 12 + length;
    }
    return { format: 'png', width, height, dpi, rgb: colourType === 2 || colourType === 6 };
  }
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    const info: ImageInfo = { ...none, format: 'jpeg' };
    for (let at = 2; at + 4 <= data.length; ) {
      if (data[at] !== 0xff) break;
      const marker = data[at + 1];
      const length = data.readUInt16BE(at + 2);
      // APP0 JFIF: units 1 = dots per inch, 2 = dots per cm.
      if (marker === 0xe0 && data.subarray(at + 4, at + 9).toString('latin1') === 'JFIF\0') {
        const units = data[at + 11];
        const density = data.readUInt16BE(at + 12);
        if (units === 1) info.dpi = density;
        if (units === 2) info.dpi = Math.round(density * 2.54);
      }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        info.height = data.readUInt16BE(at + 5);
        info.width = data.readUInt16BE(at + 7);
        info.rgb = data[at + 9] === 3;
        break;
      }
      at += 2 + length;
    }
    return info;
  }
  return none;
}

/** Print needs 300 DPI. A web file needs a long edge of at least 2000 px. */
export function resolutionOk(info: ImageInfo) {
  const longEdge = Math.max(info.width ?? 0, info.height ?? 0);
  return (info.dpi !== null && info.dpi >= 300 && longEdge >= 1200) || longEdge >= 2000;
}

/** orderid_clientname_final.png, safe for every file system. */
export function finalName(orderId: string, clientName: string | null, extension: string) {
  const client = (clientName || 'client')
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s-]+/g, '_')
    .toLowerCase()
    .slice(0, 40) || 'client';
  return `${orderId.slice(0, 8)}_${client}_final.${extension}`;
}
