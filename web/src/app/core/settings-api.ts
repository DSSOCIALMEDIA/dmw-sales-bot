import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  AuditRow,
  BotSettings,
  Role,
  StaffUser,
  VersionRow,
  VersionSummary,
} from './models';

export type VersionedKind = 'rate-card' | 'policies';

@Injectable({ providedIn: 'root' })
export class SettingsApi {
  private readonly http = inject(HttpClient);
  private readonly base = '/api/admin';

  active<T>(kind: VersionedKind) {
    return this.http.get<VersionRow<T>>(`${this.base}/${kind}`);
  }

  versions(kind: VersionedKind) {
    return this.http.get<VersionSummary[]>(`${this.base}/${kind}/versions`);
  }

  publish<T>(kind: VersionedKind, base_version: number, data: T, note: string) {
    return this.http.post<VersionRow<T>>(`${this.base}/${kind}`, {
      base_version,
      data,
      note: note.trim() || undefined,
    });
  }

  restore<T>(kind: VersionedKind, version: number, base_version: number) {
    return this.http.post<VersionRow<T>>(`${this.base}/${kind}/versions/${version}/restore`, {
      base_version,
    });
  }

  botSettings() {
    return this.http.get<{ data: BotSettings }>(`${this.base}/bot-settings`);
  }

  saveBotSettings(data: BotSettings) {
    return this.http.put<{ data: BotSettings }>(`${this.base}/bot-settings`, data);
  }

  users() {
    return this.http.get<StaffUser[]>(`${this.base}/users`);
  }

  createUser(body: { name: string; email: string; password: string; role: Role }) {
    return this.http.post<StaffUser>(`${this.base}/users`, body);
  }

  updateUser(id: string, body: Partial<{ role: Role; is_active: boolean; password: string }>) {
    return this.http.patch<StaffUser>(`${this.base}/users/${id}`, body);
  }

  auditLog() {
    return this.http.get<AuditRow[]>(`${this.base}/audit-log`);
  }
}

export function toKey(text: string): string {
  return text.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 50);
}
