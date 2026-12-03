import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

export type ProspectSource = 'REDDIT' | 'BLUESKY' | 'TUMBLR';
export type ProspectStatus = 'NEW' | 'SENT' | 'IGNORED';

export const SOURCE_LABELS: Record<ProspectSource, string> = { REDDIT: 'Reddit', BLUESKY: 'Bluesky', TUMBLR: 'Tumblr' };
export const STATUS_LABELS: Record<ProspectStatus, string> = { NEW: 'New', SENT: 'In the inbox', IGNORED: 'Ignored' };

export interface ProspectProfile {
  brand_id: string;
  enabled: boolean;
  summary: string | null;
  keywords: string[];
  phrases: string[];
  subreddits: string[];
  tumblr_tags: string[];
  exclude: string[];
  countries: string[];
  sources: ProspectSource[];
  min_score: number;
  last_scan_at: string | null;
  last_found: number | null;
  last_error: string | null;
}

export interface ProfileView {
  brand: { id: string; name: string; sells: string };
  saved: boolean;
  profile: ProspectProfile;
  counts: Record<ProspectStatus, number>;
}

export interface ProfileDraft {
  summary: string;
  keywords: string[];
  phrases: string[];
  subreddits: string[];
  tumblr_tags: string[];
  exclude: string[];
}

export interface Prospect {
  id: string;
  brand_id: string;
  brand: { id: string; name: string; color: string };
  source: ProspectSource;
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
  status: ProspectStatus;
  lead_id: string | null;
  acted_at: string | null;
}

export interface ProspectList {
  rows: Prospect[];
  total: number;
  page: number;
  pages: number;
  counts: Record<ProspectStatus, number>;
  max_age_days: number;
}

export interface SourceStatus {
  ok: boolean;
  at: string;
  error?: string | null;
}

export interface ProspectSettings {
  bluesky_handle: string | null;
  has_bluesky_password: boolean;
  has_tumblr_key: boolean;
  scan_minutes: number;
  source_status: Partial<Record<ProspectSource, SourceStatus>>;
}

export interface ProspectQuery {
  brand_id?: string;
  status?: ProspectStatus;
  source?: ProspectSource | '';
  country?: string;
  min_score?: number;
  q?: string;
  page?: number;
}

/** Phase 15: Interested People. */
@Injectable({ providedIn: 'root' })
export class ProspectsApi {
  private readonly http = inject(HttpClient);

  list(query: ProspectQuery) {
    let params = new HttpParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') params = params.set(key, String(value));
    }
    return this.http.get<ProspectList>('/api/prospects', { params });
  }
  profile(brandId: string) {
    return this.http.get<ProfileView>(`/api/prospects/profiles/${brandId}`);
  }
  saveProfile(brandId: string, profile: Omit<ProspectProfile, 'brand_id' | 'last_scan_at' | 'last_found' | 'last_error'>) {
    return this.http.put<ProfileView>(`/api/prospects/profiles/${brandId}`, profile);
  }
  suggest(brandId: string) {
    return this.http.post<ProfileDraft>(`/api/prospects/profiles/${brandId}/suggest`, {});
  }
  scan(brandId: string) {
    return this.http.post<{ found: number; requests: number; matched: number; added: number; errors: string[]; profile: ProfileView }>(`/api/prospects/profiles/${brandId}/scan`, {});
  }
  send(id: string) {
    return this.http.post<{ lead_id: string }>(`/api/prospects/${id}/send`, {});
  }
  ignore(id: string) {
    return this.http.post<{ ok: boolean }>(`/api/prospects/${id}/ignore`, {});
  }
  restore(id: string) {
    return this.http.post<{ ok: boolean }>(`/api/prospects/${id}/restore`, {});
  }
  settings() {
    return this.http.get<ProspectSettings>('/api/prospects/settings');
  }
  saveSettings(body: { bluesky_handle: string | null; bluesky_password?: string; tumblr_key?: string; scan_minutes: number }) {
    return this.http.put<ProspectSettings>('/api/prospects/settings', body);
  }
}
