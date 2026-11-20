import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

export type Step = 'brief' | 'sketch' | 'colour' | 'final' | 'delivered' | 'accepted';

export interface OrderSummary {
  id: string;
  lead_id: string;
  client: string | null;
  stage: string;
  step: Step;
  summary: string;
  delivery_date: string | null;
  pm: { id: string; name: string } | null;
  artist: { id: string; name: string } | null;
  qc_points: number;
  latest_file: { kind: string; version: number; status: string } | null;
  balance: number;
  currency: string;
  created_at: string;
  late: boolean;
}

export interface OrderFileRow {
  id: string;
  kind: 'sketch' | 'colour' | 'final';
  version: number;
  status: 'PENDING_QC' | 'QC_FAILED' | 'AWAITING_CLIENT' | 'APPROVED' | 'REVISION_REQUESTED';
  client_note: string | null;
  decided_by: string | null;
  created_at: string;
  meta_json: { png?: { width: number; height: number; dpi: number | null }; jpg?: { width: number; height: number } };
  has_original: boolean;
  has_jpg: boolean;
  has_source: boolean;
}

export interface GateItem {
  key: string;
  label: string;
  auto: boolean;
}

export interface QcCheckRow {
  id: string;
  gate: number;
  passed: boolean;
  notes: string | null;
  created_at: string;
  checker: { name: string } | null;
}

export interface OrderDetail extends OrderSummary {
  quote: { summary: string; lines: { key: string; label: string; amount: number }[]; total: number; currency: string; size_format: string | null; license: string; source_file: boolean };
  brief: { art_type: string | null; purpose: string | null; style: string | null; recipient: string | null; occasion: string | null; deadline: string | null; notes: string | null } | null;
  references: { id: string; reading: { plain_reading?: string; style?: string; framing?: string }; ip_risk: string; policy_flag: string }[];
  files: OrderFileRow[];
  checks: QcCheckRow[];
  revisions: { sketch: { used: number; included: number }; colour: { used: number; included: number } };
  late_reason: string | null;
  gate: { gate: number; title: string; can_check: boolean; auto: Record<string, { ok: boolean; detail?: string }>; items: GateItem[] } | null;
  can_upload: 'sketch' | 'colour' | 'final' | null;
  can_assign: boolean;
}

export interface ArtistScore {
  artist_id: string;
  name: string;
  orders: number;
  average: number;
  needs_review: boolean;
}

export const STEP_LABEL: Record<string, string> = {
  brief: 'Brief check',
  sketch: 'Sketch',
  colour: 'Colour',
  final: 'Final',
  delivered: 'Delivered',
  accepted: 'Accepted',
};

export const FILE_STATUS: Record<string, { label: string; tone: string }> = {
  PENDING_QC: { label: 'Waiting for QC', tone: 'chip chip-warning' },
  QC_FAILED: { label: 'QC failed', tone: 'chip chip-danger' },
  AWAITING_CLIENT: { label: 'With the client', tone: 'chip' },
  APPROVED: { label: 'Approved', tone: 'chip chip-success' },
  REVISION_REQUESTED: { label: 'Revision asked', tone: 'chip chip-warning' },
};

@Injectable({ providedIn: 'root' })
export class ProductionApi {
  private readonly http = inject(HttpClient);

  list() {
    return this.http.get<OrderSummary[]>('/api/orders');
  }
  detail(id: string) {
    return this.http.get<OrderDetail>(`/api/orders/${id}`);
  }
  people() {
    return this.http.get<{ id: string; name: string; role: string }[]>('/api/orders/people');
  }
  scores() {
    return this.http.get<ArtistScore[]>('/api/orders/scores');
  }
  assign(id: string, body: { pm_id?: string | null; artist_id?: string | null }) {
    return this.http.post<OrderDetail>(`/api/orders/${id}/assign`, body);
  }
  lateReason(id: string, reason: string) {
    return this.http.post<OrderDetail>(`/api/orders/${id}/late-reason`, { reason });
  }
  upload(id: string, kind: string, body: FormData) {
    return this.http.post<OrderDetail>(`/api/orders/${id}/upload/${kind}`, body);
  }
  gate(id: string, gate: number, body: { pass: boolean; ticked: Record<string, boolean>; notes?: string }) {
    return this.http.post<OrderDetail>(`/api/orders/${id}/gates/${gate}`, body);
  }
  file(id: string, fileId: string, part: 'preview' | 'original' | 'jpg' | 'source') {
    return this.http.get(`/api/orders/${id}/files/${fileId}/${part}`, { responseType: 'blob' });
  }
  reference(id: string, reportId: string) {
    return this.http.get(`/api/orders/${id}/references/${reportId}`, { responseType: 'blob' });
  }
  decide(token: string, fileId: string, approve: boolean, note?: string) {
    return this.http.post(`/api/public/quotes/${token}/files/${fileId}/decision`, { approve, note });
  }
  accept(token: string) {
    return this.http.post(`/api/public/quotes/${token}/accept`, {});
  }
}

/**
 * Makes the low resolution, watermarked preview in the browser, so the full file never has to
 * be shown to the client before payment. Long edge 1200 px, repeated diagonal text, JPEG.
 */
export async function watermarkedPreview(file: File, brand: string): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot make the preview.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const text = `${brand.toUpperCase()}  PREVIEW`;
  const size = Math.max(18, Math.round(canvas.width / 18));
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(-Math.PI / 6);
  ctx.font = `700 ${size}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
  ctx.lineWidth = Math.max(1, size / 18);
  const span = Math.hypot(canvas.width, canvas.height);
  for (let y = -span; y < span; y += size * 3.2) {
    for (let x = -span; x < span; x += ctx.measureText(text).width + size * 2) {
      ctx.strokeText(text, x, y);
      ctx.fillText(text, x, y);
    }
  }
  ctx.restore();
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Preview failed.'))), 'image/jpeg', 0.75));
}
