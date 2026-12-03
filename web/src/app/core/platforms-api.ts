import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

export interface CustomPlatform {
  id: string;
  name: string;
  slug: string;
  brand_id: string | null;
  mode: 'AUTO' | 'DRAFT';
  enabled: boolean;
  reply_url: string | null;
  has_reply_header: boolean;
  inbound_secret: string;
  signing_secret: string;
  last_in_at: string | null;
  last_out_at: string | null;
  last_error: string | null;
  inbound_path: string;
  chats?: number;
}

export interface PlatformInput {
  name: string;
  slug?: string;
  brand_id: string | null;
  mode: 'AUTO' | 'DRAFT';
  enabled: boolean;
  reply_url: string | null;
  reply_header?: string;
}

/** Phase 16: other chat apps through a webhook. */
@Injectable({ providedIn: 'root' })
export class PlatformsApi {
  private readonly http = inject(HttpClient);
  list() {
    return this.http.get<CustomPlatform[]>('/api/platforms');
  }
  create(body: PlatformInput) {
    return this.http.post<CustomPlatform>('/api/platforms', body);
  }
  update(id: string, body: PlatformInput) {
    return this.http.put<CustomPlatform>(`/api/platforms/${id}`, body);
  }
  newKeys(id: string) {
    return this.http.post<CustomPlatform>(`/api/platforms/${id}/keys`, {});
  }
  test(id: string) {
    return this.http.post<{ ok: boolean }>(`/api/platforms/${id}/test`, {});
  }
  remove(id: string) {
    return this.http.delete<{ ok: boolean }>(`/api/platforms/${id}`);
  }
}
