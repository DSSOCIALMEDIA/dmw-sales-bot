import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

export type AudienceGroup = 'all' | 'buyers' | 'interested' | 'not_bought' | 'cold';
export type ContactNeed = 'any' | 'phone' | 'email' | 'phone_or_email';
export type ExportFormat = 'meta_hashed' | 'meta_plain' | 'team';

export interface AudienceFilters {
  brand_id: string | null;
  group: AudienceGroup;
  channels: string[];
  countries: string[];
  interest: string | null;
  campaign_id: string | null;
  active_days: number | null;
  contact: ContactNeed;
}

export const EMPTY_FILTERS: AudienceFilters = {
  brand_id: null,
  group: 'all',
  channels: [],
  countries: [],
  interest: null,
  campaign_id: null,
  active_days: null,
  contact: 'any',
};

export const GROUP_LABELS: Record<AudienceGroup, string> = {
  all: 'Everyone',
  buyers: 'Bought',
  interested: 'Interested, not bought yet',
  not_bought: 'Did not buy',
  cold: 'Cold or lost',
};

export interface AudiencePerson {
  id: string;
  name: string | null;
  channel: string;
  handle: string | null;
  brand: string | null;
  interest: string | null;
  stage: string;
  temperature: string | null;
  bought: boolean;
  has_phone: boolean;
  has_email: boolean;
  last_message_at: string | null;
}

export interface AudiencePreview {
  filters: AudienceFilters;
  total: number;
  with_phone: number;
  with_email: number;
  uploadable: number;
  social_only: number;
  by_channel: Record<string, number>;
  capped: boolean;
  sample: AudiencePerson[];
}

export interface SavedAudience {
  id: string;
  name: string;
  brand_id: string | null;
  brand: { id: string; name: string; color: string } | null;
  filters: AudienceFilters;
  last_count: number | null;
  last_export_at: string | null;
  created_at: string;
}

/** Phase 14: lists of interested people. */
@Injectable({ providedIn: 'root' })
export class AudienceApi {
  private readonly http = inject(HttpClient);

  preview(filters: AudienceFilters) {
    return this.http.post<AudiencePreview>('/api/audiences/preview', { filters });
  }
  list() {
    return this.http.get<SavedAudience[]>('/api/audiences');
  }
  save(name: string, filters: AudienceFilters, id?: string) {
    return id ? this.http.put<SavedAudience>(`/api/audiences/${id}`, { name, filters }) : this.http.post<SavedAudience>('/api/audiences', { name, filters });
  }
  remove(id: string) {
    return this.http.delete<{ ok: boolean }>(`/api/audiences/${id}`);
  }
  download(filters: AudienceFilters, format: ExportFormat, audienceId?: string) {
    return this.http.post('/api/audiences/export', { filters, format, audience_id: audienceId }, { responseType: 'blob', observe: 'response' });
  }
}
