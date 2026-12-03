import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Channel } from './leads-api';

export interface PrintArea {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ShopProduct {
  id: string;
  kind: 'merch' | 'print';
  title: string;
  handle: string;
  variant_title: string | null;
  price: number;
  price_text: string;
  currency: string;
  image_url: string | null;
  product_url: string | null;
  print_area: PrintArea;
  has_mockup: boolean;
  active: boolean;
  sort: number;
  price_checked_at: string | null;
  last_error: string | null;
  clicks: number;
  updated_at: string;
}

export interface ShopifyProductInfo {
  product_id: string;
  title: string;
  handle: string;
  url: string | null;
  image_url: string | null;
  currency: string;
  active: boolean;
  variants: { id: string; title: string; price: number; available: boolean }[];
}

export interface GrowthStats {
  days: number;
  delivered: number;
  merch_offers_sent: number;
  upsell_clicks: number;
  upsell_click_clients: number;
  upsell_sales: number;
  upsell_rate: number | null;
  referrals_linked: number;
  referrals_converted: number;
  checkouts_started: number;
  checkouts_reminded: number;
  checkouts_recovered: number;
  occasions_saved: number;
}

export interface LeadRef {
  id: string;
  name: string | null;
  handle: string | null;
  stage?: string;
  channel?: Channel;
}

export interface Occasion {
  id: string;
  lead_id: string;
  label: string;
  month: number;
  day: number;
  source: string;
  active: boolean;
  last_reminded_at: string | null;
  next_date: string;
  lead?: LeadRef;
}

export interface Referral {
  id: string;
  code: string;
  status: 'LINKED' | 'CONVERTED';
  discount_percent: number;
  reward_percent: number;
  converted_at: string | null;
  reward_used_at: string | null;
  created_at: string;
  referrer?: LeadRef;
  referred?: LeadRef;
}

export interface CartRow {
  id: string;
  token: string;
  lead: LeadRef | null;
  email: string | null;
  items: string;
  total_text: string;
  started_at: string;
  completed_at: string | null;
  reminded_at: string | null;
  recovered: boolean;
  upsell_product: string | null;
}

export interface PrintCleared {
  id: string;
  resale_decided_at: string | null;
  quote: { summary: string };
  lead: LeadRef;
}

export interface LeadGrowth {
  code: string | null;
  referred_by: Referral | null;
  referrals: Referral[];
  occasions: Occasion[];
  upsell_clicks: number;
  quote_offer: { kind: 'discount' | 'reward'; percent: number; code: string; note: string } | null;
}

export interface OccasionInput {
  label: string;
  month: number;
  day: number;
  active?: boolean;
}

export interface PortalShop {
  available: boolean;
  art_url?: string;
  resale_allowed: boolean | null;
  products: {
    id: string;
    kind: 'merch' | 'print';
    title: string;
    variant_title: string | null;
    price_text: string;
    image_url: string | null;
    mockup_url: string | null;
    print_area: PrintArea;
    buy_url: string;
  }[];
}

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

@Injectable({ providedIn: 'root' })
export class GrowthApi {
  private readonly http = inject(HttpClient);

  stats(days: number) {
    return this.http.get<GrowthStats>(`/api/growth/stats?days=${days}`);
  }
  products() {
    return this.http.get<ShopProduct[]>('/api/growth/products');
  }
  lookup(url: string) {
    return this.http.post<ShopifyProductInfo>('/api/growth/products/lookup', { url });
  }
  addProduct(url: string, variant_id: string, kind: 'merch' | 'print') {
    return this.http.post<ShopProduct>('/api/growth/products', { url, variant_id, kind });
  }
  updateProduct(id: string, patch: Partial<{ kind: 'merch' | 'print'; active: boolean; sort: number; print_area: PrintArea; clear_mockup: boolean }>) {
    return this.http.patch<ShopProduct>(`/api/growth/products/${id}`, patch);
  }
  uploadMockup(id: string, file: File) {
    const body = new FormData();
    body.append('image', file);
    return this.http.post<ShopProduct>(`/api/growth/products/${id}/mockup`, body);
  }
  deleteProduct(id: string) {
    return this.http.delete<{ ok: boolean }>(`/api/growth/products/${id}`);
  }
  refreshPrices() {
    return this.http.post<ShopProduct[]>('/api/growth/products/refresh', {});
  }
  checkouts() {
    return this.http.get<CartRow[]>('/api/growth/checkouts');
  }
  referrals() {
    return this.http.get<Referral[]>('/api/growth/referrals');
  }
  occasions() {
    return this.http.get<Occasion[]>('/api/growth/occasions');
  }
  prints() {
    return this.http.get<PrintCleared[]>('/api/growth/prints');
  }
  forLead(leadId: string) {
    return this.http.get<LeadGrowth>(`/api/leads/${leadId}/growth`);
  }
  addOccasion(leadId: string, input: OccasionInput) {
    return this.http.post<Occasion[]>(`/api/leads/${leadId}/occasions`, input);
  }
  updateOccasion(id: string, input: OccasionInput) {
    return this.http.put<Occasion[]>(`/api/occasions/${id}`, input);
  }
  deleteOccasion(id: string) {
    return this.http.delete<Occasion[]>(`/api/occasions/${id}`);
  }
  portalShop(token: string) {
    return this.http.get<PortalShop>(`/api/public/quotes/${token}/shop`);
  }
  setResale(token: string, allowed: boolean) {
    return this.http.post<PortalShop>(`/api/public/quotes/${token}/resale`, { allowed });
  }
}

/** Draws the artwork into the print area of a product photo. Used on the client page and in the editor preview. */
export async function drawMockup(canvas: HTMLCanvasElement, photoUrl: string, art: HTMLImageElement | HTMLCanvasElement, area: PrintArea) {
  const photo = await loadImage(photoUrl);
  canvas.width = photo.naturalWidth;
  canvas.height = photo.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(photo, 0, 0);
  const box = { x: (area.x / 100) * canvas.width, y: (area.y / 100) * canvas.height, w: (area.w / 100) * canvas.width, h: (area.h / 100) * canvas.height };
  const aw = art instanceof HTMLImageElement ? art.naturalWidth : art.width;
  const ah = art instanceof HTMLImageElement ? art.naturalHeight : art.height;
  if (!aw || !ah) return;
  // Fit the whole artwork inside the area, centred, like a print with its own border.
  const scale = Math.min(box.w / aw, box.h / ah);
  const w = aw * scale;
  const h = ah * scale;
  ctx.drawImage(art, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h);
}

export function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Image did not load'));
    image.src = url;
  });
}
