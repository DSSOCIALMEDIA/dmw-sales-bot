import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

/** Phase 17: Website Brain. */
export const SITE_SECTIONS = ['About', 'Services', 'Products', 'Pricing', 'Portfolio', 'Process', 'FAQ', 'Contact', 'Policies', 'Other'] as const;
export type SiteSection = (typeof SITE_SECTIONS)[number];

export const SECTION_ICONS: Record<string, string> = {
  About: 'info',
  Services: 'design_services',
  Products: 'inventory_2',
  Pricing: 'sell',
  Portfolio: 'photo_library',
  Process: 'route',
  FAQ: 'quiz',
  Contact: 'call',
  Policies: 'policy',
  Other: 'more_horiz',
};

export const METHOD_LABELS: Record<string, string> = {
  html: 'Page',
  render: 'Browser',
  wordpress: 'WordPress',
  shopify: 'Shopify',
  woocommerce: 'WooCommerce',
};

export type SiteStatus = 'idle' | 'reading' | 'ready' | 'failed';

export interface SiteBrand {
  id: string;
  name: string;
  color: string | null;
}

export interface SiteSource {
  id: string;
  brand_id: string | null;
  brand: SiteBrand | null;
  url: string;
  status: SiteStatus;
  progress: string | null;
  error: string | null;
  pages_found: number;
  auto_refresh: boolean;
  last_read_at: string | null;
  next_read_at: string | null;
  item_count?: number;
  page_count?: number;
  pending_count?: number;
}

export interface SitePage {
  id: string;
  url: string;
  title: string | null;
  method: string;
  words: number;
  status: 'ok' | 'thin' | 'failed' | 'skipped';
  error: string | null;
  read_at: string;
}

export interface SitePending {
  section?: string;
  summary: string;
  facts: string[];
  price: string | null;
  reason: 'price' | 'edited';
}

export interface SiteItem {
  id: string;
  section: string;
  title: string;
  summary: string;
  facts: string[];
  price: string | null;
  source_url: string;
  origin: 'ai' | 'page' | 'store' | 'person';
  hidden: boolean;
  edited: boolean;
  pending_json: SitePending | null;
}

export interface SiteDetail extends SiteSource {
  pages: SitePage[];
  items: SiteItem[];
}

export interface ItemChange {
  section?: string;
  title?: string;
  summary?: string;
  facts?: string[];
  price?: string | null;
  hidden?: boolean;
}

export interface AskResult {
  found: { title: string; text: string }[];
  answer: string | null;
  error: string | null;
}

@Injectable({ providedIn: 'root' })
export class SiteBrainApi {
  private readonly http = inject(HttpClient);

  list(brandId?: string) {
    return this.http.get<SiteSource[]>('/api/site-brain', { params: brandId ? { brand_id: brandId } : {} });
  }

  detail(id: string) {
    return this.http.get<SiteDetail>(`/api/site-brain/${id}`);
  }

  create(url: string, brandId: string | null) {
    return this.http.post<SiteDetail>('/api/site-brain', { url, brand_id: brandId });
  }

  update(id: string, body: { brand_id?: string | null; auto_refresh?: boolean }) {
    return this.http.put<SiteDetail>(`/api/site-brain/${id}`, body);
  }

  remove(id: string) {
    return this.http.delete(`/api/site-brain/${id}`);
  }

  read(id: string) {
    return this.http.post<{ status: string }>(`/api/site-brain/${id}/read`, {});
  }

  ask(id: string, question: string) {
    return this.http.post<AskResult>(`/api/site-brain/${id}/ask`, { question });
  }

  addItem(id: string, body: ItemChange) {
    return this.http.post<SiteItem>(`/api/site-brain/${id}/items`, body);
  }

  updateItem(itemId: string, body: ItemChange) {
    return this.http.put<SiteItem>(`/api/site-brain/items/${itemId}`, body);
  }

  removeItem(itemId: string) {
    return this.http.delete(`/api/site-brain/items/${itemId}`);
  }

  decide(itemId: string, accept: boolean) {
    return this.http.post<SiteItem>(`/api/site-brain/items/${itemId}/${accept ? 'accept' : 'refuse'}`, {});
  }
}
