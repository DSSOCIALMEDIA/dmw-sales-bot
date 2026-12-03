import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

export interface BrandAccount {
  id: string;
  channel: 'INSTAGRAM' | 'MESSENGER';
  label: string;
  external_id: string;
  username: string | null;
  enabled: boolean;
  campaign_id: string | null;
  seller_id: string | null;
  last_event_at: string | null;
  last_error: string | null;
  clients: number;
}

export interface Brand {
  id: string;
  name: string;
  color: string;
  website_url: string | null;
  bot_notes: string | null;
  is_default: boolean;
  active: boolean;
  /** Phase 12: the brand brain. */
  sells: BrandSells;
  tone: BrandTone;
  reply_language: BrandLanguage;
  greeting: string | null;
  order_fields: string | null;
  knowledge: number;
  /** Phase 13: cash on delivery. */
  currency: string;
  delivery_fee: number;
  free_delivery_over: number | null;
  products: number;
  created_at: string;
  clients: number;
  campaigns: number;
  accounts: BrandAccount[];
  main_accounts: { channel: 'INSTAGRAM' | 'MESSENGER'; external_id: string; enabled: boolean }[];
}

export type BrandSells = 'ART' | 'GOODS';
export type BrandTone = 'friendly' | 'professional' | 'short';
export type BrandLanguage = 'auto' | 'en' | 'ur' | 'roman_ur';

export const SELLS_LABELS: Record<BrandSells, string> = { ART: 'Custom artwork', GOODS: 'Products and services' };
export const TONE_LABELS: Record<BrandTone, string> = { friendly: 'Friendly', professional: 'Professional', short: 'Short and casual' };
export const LANGUAGE_LABELS: Record<BrandLanguage, string> = { auto: 'Same as the client', en: 'English', ur: 'Urdu', roman_ur: 'Roman Urdu' };

export interface BrandForm {
  name: string;
  color: string;
  website_url: string;
  bot_notes: string;
  active: boolean;
  sells: BrandSells;
  tone: BrandTone;
  reply_language: BrandLanguage;
  greeting: string;
  order_fields: string;
  currency?: string;
  delivery_fee?: number;
  free_delivery_over?: number | null;
}

/** Phase 13: the full form of a saved brand, for small changes such as pause or delivery charges. */
export function brandFormOf(b: Brand): BrandForm {
  return {
    name: b.name,
    color: b.color,
    website_url: b.website_url ?? '',
    bot_notes: b.bot_notes ?? '',
    active: b.active,
    sells: b.sells,
    tone: b.tone,
    reply_language: b.reply_language,
    greeting: b.greeting ?? '',
    order_fields: b.order_fields ?? '',
    currency: b.currency,
    delivery_fee: b.delivery_fee,
    free_delivery_over: b.free_delivery_over,
  };
}

export interface AccountForm {
  channel: 'INSTAGRAM' | 'MESSENGER';
  label: string;
  external_id: string;
  access_token: string;
  campaign_id: string | null;
  seller_id: string | null;
}

export interface AccountPatch {
  label: string;
  enabled: boolean;
  campaign_id: string | null;
  seller_id: string | null;
  access_token?: string | null;
}

export interface ConnectSettings {
  app_id: string;
  config_id: string;
  has_app_secret: boolean;
  redirect_url: string | null;
}

/** Phase 11: brands and their connected Instagram accounts and Facebook Pages. */
@Injectable({ providedIn: 'root' })
export class BrandsApi {
  private readonly http = inject(HttpClient);

  list() {
    return this.http.get<Brand[]>('/api/brands');
  }
  create(form: BrandForm) {
    return this.http.post<Brand>('/api/brands', form);
  }
  update(id: string, form: BrandForm) {
    return this.http.put<Brand>(`/api/brands/${id}`, form);
  }
  remove(id: string) {
    return this.http.delete<{ ok: boolean }>(`/api/brands/${id}`);
  }
  addAccount(brandId: string, form: AccountForm) {
    return this.http.post<{ id: string; username: string | null }>(`/api/brands/${brandId}/accounts`, form);
  }
  updateAccount(id: string, patch: AccountPatch) {
    return this.http.put<{ ok: boolean }>(`/api/brands/accounts/${id}`, patch);
  }
  testAccount(id: string) {
    return this.http.post<{ ok: boolean; username: string | null }>(`/api/brands/accounts/${id}/test`, {});
  }
  removeAccount(id: string) {
    return this.http.delete<{ ok: boolean }>(`/api/brands/accounts/${id}`);
  }
  connectSettings() {
    return this.http.get<ConnectSettings>('/api/brands/connect/settings');
  }
  saveConnectSettings(body: { app_id: string; config_id: string }) {
    return this.http.put<ConnectSettings>('/api/brands/connect/settings', body);
  }
  connect(brandId: string, label: string) {
    return this.http.post<{ url: string }>(`/api/brands/${brandId}/connect`, { label });
  }
}
