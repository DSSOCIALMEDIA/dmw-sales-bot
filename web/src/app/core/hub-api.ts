import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

/** Phase 18 and 19: Platforms, reply drafts, Listings and Client requests. */

export type Mode = 'AUTO' | 'APPROVE' | 'ASSIST' | 'WATCH' | 'OFF';

export const MODE_LABELS: Record<string, string> = {
  AUTO: 'Bot answers',
  APPROVE: 'Bot drafts, you press Send',
  ASSIST: 'Bot drafts, you copy and send there',
  WATCH: 'Only watch',
  OFF: 'Off',
};

export const ABILITY_LABELS: Record<string, string> = { INBOX: 'Inbox', REPLY: 'Reply', WATCH: 'Watch', PUBLISH: 'Publish', COMMENTS: 'Comments' };

export interface CatalogEntry {
  slug: string;
  title: string;
  icon: string;
  kind: 'TELEGRAM' | 'EMAIL' | 'FEED' | 'MANUAL' | 'BUILTIN' | 'WEBHOOK' | 'WATCHLIST' | 'UNAVAILABLE';
  abilities: string[];
  modes: Mode[];
  default_mode: Mode;
  note: string;
  open_url?: string;
  sender_filter?: string;
  page?: string;
}

export interface ConnectorConfig {
  channel_id?: string | null;
  bot_username?: string | null;
  host?: string | null;
  port?: number | null;
  secure?: boolean;
  user?: string | null;
  folder?: string | null;
  sender_filter?: string | null;
  feed_url?: string | null;
  keywords?: string[];
  exclude?: string[];
  min_score?: number;
  open_url?: string | null;
  webhook_url?: string | null;
}

export interface Connector {
  id: string;
  platform: string;
  slug: string;
  name: string;
  kind: string;
  brand_id: string | null;
  brand: { id: string; name: string; color: string | null } | null;
  abilities: string[];
  mode: Mode;
  modes: Mode[];
  enabled: boolean;
  config: ConnectorConfig;
  has_secret: boolean;
  open_url: string | null;
  note: string | null;
  icon: string;
  last_in_at: string | null;
  last_out_at: string | null;
  last_check_at: string | null;
  last_error: string | null;
  source: 'hub' | 'webhook';
  drafts_waiting: number;
}

export interface ConnectorInput {
  platform: string;
  name: string;
  brand_id: string | null;
  mode: Mode;
  enabled: boolean;
  secret?: string | null;
  config: ConnectorConfig;
}

export interface TestResult {
  ok: boolean;
  message: string;
}

export interface ReplyDraft {
  id: string;
  lead_id: string;
  text: string;
  status: string;
  open_url: string | null;
  error: string | null;
  created_at: string;
  client_text: string | null;
  stale: boolean;
  can_send: boolean;
  lead: { id: string; name: string | null; handle: string | null };
  connector: { id: string; name: string; platform: string; kind: string; mode: string } | null;
}

export interface ListingPost {
  id: string;
  platform: string;
  title: string;
  text: string;
  status: string;
  external_url: string | null;
  last_error: string | null;
  limits: { title: number; text: number; tags: number; style: string };
  open_url: string | null;
}

export interface Listing {
  id: string;
  brand_id: string;
  map_item_id: string | null;
  catalog_item_id: string | null;
  title: string;
  pitch: string;
  description: string;
  category: string | null;
  price: number | null;
  price_from: boolean;
  currency: string | null;
  price_label: string | null;
  delivery_days: number | null;
  included: string[];
  tags: string[];
  countries: string[];
  images: string[];
  url: string | null;
  status: 'DRAFT' | 'READY' | 'PUBLISHED' | 'PAUSED';
  posts: ListingPost[];
  updated_at: string;
  notes?: string[];
}

export interface ListingPlatform {
  slug: string;
  name: string;
  title_limit: number;
  text_limit: number;
  open_url: string | null;
}

export interface ClientRequest {
  id: string;
  brand_id: string;
  brand: { id: string; name: string; color: string | null } | null;
  source: string;
  author: string;
  author_url: string | null;
  title: string | null;
  text: string;
  url: string;
  community: string | null;
  budget_text: string | null;
  countries: string[];
  matched: string[];
  score: number;
  posted_at: string;
  status: string;
  lead_id: string | null;
  deadline: string | null;
  email: string | null;
  draft_reply: string | null;
  matched_listing: { id: string; title: string; url: string | null; price: string | null } | null;
  can_start_chat: boolean;
  open_post: boolean;
}

export interface RequestPage {
  rows: ClientRequest[];
  total: number;
  page: number;
  pages: number;
  counts: Record<string, number>;
  sources: Record<string, number>;
}

@Injectable({ providedIn: 'root' })
export class HubApi {
  private readonly http = inject(HttpClient);

  catalog() {
    return this.http.get<CatalogEntry[]>('/api/connectors/catalog');
  }
  connectors(brandId?: string) {
    return this.http.get<Connector[]>('/api/connectors', { params: brandId ? { brand_id: brandId } : {} });
  }
  createConnector(body: ConnectorInput) {
    return this.http.post<Connector & { test: TestResult | null }>('/api/connectors', body);
  }
  updateConnector(id: string, body: ConnectorInput) {
    return this.http.put<Connector>(`/api/connectors/${id}`, body);
  }
  removeConnector(id: string) {
    return this.http.delete(`/api/connectors/${id}`);
  }
  test(id: string) {
    return this.http.post<TestResult>(`/api/connectors/${id}/test`, {});
  }
  paste(id: string, body: { name: string; handle?: string; text: string; open_url?: string }) {
    return this.http.post<{ lead_id: string }>(`/api/connectors/${id}/paste`, body);
  }
  mail(id: string, body: { from: string; subject: string; text: string }) {
    return this.http.post<{ taken: boolean; reason?: string; lead_id?: string }>(`/api/connectors/${id}/mail`, body);
  }

  drafts(connectorId?: string) {
    return this.http.get<ReplyDraft[]>('/api/reply-drafts', { params: connectorId ? { connector_id: connectorId } : {} });
  }
  draftAction(id: string, action: 'send' | 'copied' | 'discard' | 'regenerate', text?: string) {
    return this.http.post<unknown>(`/api/reply-drafts/${id}/${action}`, text === undefined ? {} : { text });
  }

  listingPlatforms() {
    return this.http.get<ListingPlatform[]>('/api/listings/platforms');
  }
  listings(brandId?: string) {
    return this.http.get<Listing[]>('/api/listings', { params: brandId ? { brand_id: brandId } : {} });
  }
  listing(id: string) {
    return this.http.get<Listing>(`/api/listings/${id}`);
  }
  createListing(body: Partial<Listing> & { brand_id: string; title: string }) {
    return this.http.post<Listing>('/api/listings', body);
  }
  updateListing(id: string, body: Partial<Listing>) {
    return this.http.put<Listing>(`/api/listings/${id}`, body);
  }
  removeListing(id: string) {
    return this.http.delete(`/api/listings/${id}`);
  }
  listingFromMap(itemId: string) {
    return this.http.post<Listing>(`/api/listings/from-map/${itemId}`, {});
  }
  listingFromProduct(productId: string) {
    return this.http.post<Listing>(`/api/listings/from-product/${productId}`, {});
  }
  versions(id: string, platforms: string[], ai: boolean) {
    return this.http.post<Listing>(`/api/listings/${id}/versions`, { platforms, ai });
  }
  updatePost(postId: string, body: { title?: string; text?: string; status?: string; external_url?: string | null }) {
    return this.http.put<Listing>(`/api/listings/posts/${postId}`, body);
  }
  publish(postId: string) {
    return this.http.post<Listing>(`/api/listings/posts/${postId}/publish`, {});
  }

  requests(query: Record<string, string | number>) {
    return this.http.get<RequestPage>('/api/client-requests', { params: query });
  }
  requestStatus(id: string, status: string) {
    return this.http.put(`/api/client-requests/${id}`, { status });
  }
  match(id: string) {
    return this.http.post<{ matched_listing_id: string | null; draft_reply: string }>(`/api/client-requests/${id}/match`, {});
  }
  convert(id: string) {
    return this.http.post<{ lead_id: string }>(`/api/client-requests/${id}/convert`, {});
  }
  manualRequest(body: { brand_id: string; text: string; url?: string; author?: string; platform?: string }) {
    return this.http.post<ClientRequest>('/api/client-requests/manual', body);
  }

  publicBrand(key: string) {
    return this.http.get<{ id: string; name: string; color: string; sells: string }>(`/api/public/requests/${encodeURIComponent(key)}`);
  }
  submitRequest(key: string, body: Record<string, unknown>) {
    return this.http.post<{ ok: boolean; brand: string }>(`/api/public/requests/${encodeURIComponent(key)}`, body);
  }
}
