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
  created_at: string;
  clients: number;
  campaigns: number;
  accounts: BrandAccount[];
  main_accounts: { channel: 'INSTAGRAM' | 'MESSENGER'; external_id: string; enabled: boolean }[];
}

export interface BrandForm {
  name: string;
  color: string;
  website_url: string;
  bot_notes: string;
  active: boolean;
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
