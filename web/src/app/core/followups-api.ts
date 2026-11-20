import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Channel } from './leads-api';

export interface FollowupRow {
  id: string;
  lead_id: string;
  stage: string;
  touch_no: number;
  template_key: string;
  label: string;
  status: 'scheduled' | 'manual' | 'sent' | 'cancelled';
  mode: 'AUTO' | 'MANUAL_TASK';
  scheduled_at: string;
  anchor_at: string | null;
  sent_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  text: string | null;
  done_by: string | null;
  lead?: { id: string; name: string | null; handle: string | null; channel: Channel; stage: string; timezone: string | null; country: string | null; followups_paused: boolean };
}

export interface LeadFollowups {
  paused: boolean;
  opted_out: boolean;
  touches: FollowupRow[];
}

@Injectable({ providedIn: 'root' })
export class FollowupsApi {
  private readonly http = inject(HttpClient);

  manual() {
    return this.http.get<FollowupRow[]>('/api/followups/manual');
  }
  scheduled() {
    return this.http.get<FollowupRow[]>('/api/followups/scheduled');
  }
  recent() {
    return this.http.get<FollowupRow[]>('/api/followups/recent');
  }
  forLead(leadId: string) {
    return this.http.get<LeadFollowups>(`/api/leads/${leadId}/followups`);
  }
  pause(leadId: string, paused: boolean) {
    return this.http.post<LeadFollowups>(`/api/leads/${leadId}/followups/pause`, { paused });
  }
  done(id: string) {
    return this.http.post(`/api/followups/${id}/done`, {});
  }
  cancel(id: string) {
    return this.http.post(`/api/followups/${id}/cancel`, {});
  }
}

/** "in 3 h", "in 2 days", "5 min ago". */
export function relative(iso: string, now = Date.now()) {
  const diff = new Date(iso).getTime() - now;
  const abs = Math.abs(diff);
  const text = abs < 3_600_000 ? `${Math.max(1, Math.round(abs / 60_000))} min` : abs < 172_800_000 ? `${Math.round(abs / 3_600_000)} h` : `${Math.round(abs / 86_400_000)} days`;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}
