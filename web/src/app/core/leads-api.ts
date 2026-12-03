import { HttpClient } from '@angular/common/http';
import { inject, Injectable, NgZone, OnDestroy } from '@angular/core';
import { Subject } from 'rxjs';
import { io, Socket } from 'socket.io-client';
import { AuthService } from './auth';

export type Channel = 'INSTAGRAM' | 'MESSENGER' | 'WHATSAPP' | 'TIKTOK' | 'WEBSITE_CHAT' | 'WEB_FORM' | 'MANUAL';

export const CHANNELS: Record<Channel, { label: string; icon: string }> = {
  WHATSAPP: { label: 'WhatsApp', icon: 'chat' },
  WEB_FORM: { label: 'Web form', icon: 'description' },
  WEBSITE_CHAT: { label: 'Website chat', icon: 'forum' },
  INSTAGRAM: { label: 'Instagram', icon: 'photo_camera' },
  MESSENGER: { label: 'Messenger', icon: 'sms' },
  TIKTOK: { label: 'TikTok', icon: 'music_note' },
  MANUAL: { label: 'Manual', icon: 'edit_note' },
};

export const STAGES: Record<string, string> = {
  NEW: 'New lead',
  QUALIFYING: 'Qualifying',
  ANALYSING: 'Design check',
  QUOTED: 'Quoted',
  AWAITING_PAYMENT: 'Awaiting payment',
  BOOKED: 'Booked',
  IN_PRODUCTION: 'In production',
  QC: 'QC',
  DELIVERED: 'Delivered',
  LOST: 'Lost',
  NURTURE: 'Nurture',
  DECLINED: 'Declined',
  HANDOVER: 'Handover',
};

export interface LeadRow {
  id: string;
  name: string | null;
  channel: Channel;
  handle: string | null;
  phone: string | null;
  email: string | null;
  country: string | null;
  timezone: string | null;
  language: string | null;
  source_tag: string | null;
  stage: string;
  score: number;
  temperature: string | null;
  score_breakdown: Record<string, number>;
  bot_paused: boolean;
  unread: boolean;
  created_at: string;
  last_message_at: string | null;
  last_message_preview: string | null;
  assigned_seller_id: string | null;
  assigned_seller: { id: string; name: string } | null;
  handovers: { id: string; reason: string }[];
  /** Phase 11: brand chip and the account the client wrote to. */
  brand?: { id: string; name: string; color: string } | null;
  account?: { id: string; label: string; username: string | null } | null;
}

export interface LeadDetail extends LeadRow {
  partner: { id: string; name: string } | null;
  brief: {
    art_type: string | null;
    purpose: string | null;
    style: string | null;
    deadline: string | null;
    budget_tier: string | null;
    recipient: string | null;
    occasion: string | null;
    references: string[];
    notes: string | null;
  } | null;
  window: { can_reply: boolean; needs_template: boolean; expires_at: string | null; reason: string | null; route?: string };
  history: { id: string; action: string; created_at: string; actor: { name: string } | null }[];
}

export interface LeadMessage {
  id: string;
  channel: Channel;
  direction: 'IN' | 'OUT';
  sender: 'BOT' | 'HUMAN' | 'CLIENT';
  text: string | null;
  attachments: { kind: string; mime_type?: string; filename?: string; src?: string }[];
  sent_at: string;
  delivery_state: string;
}

export interface WhatsAppStatus {
  enabled: boolean;
  phone_number_id: string;
  business_account_id: string;
  graph_version: string;
  has_access_token: boolean;
  has_app_secret: boolean;
  has_verify_token: boolean;
  last_webhook_at: string | null;
  last_error: string | null;
  webhook_path: string;
}

export interface PipelineCard {
  id: string;
  name: string | null;
  handle: string | null;
  channel: Channel;
  stage: string;
  score: number;
  temperature: string | null;
  lost_reason: string | null;
  brief: { art_type: string | null; deadline: string | null } | null;
  quotes: { total: string; currency: string }[];
}

export interface HandoverRow {
  id: string;
  reason: string;
  kind: string;
  target_role: string;
  due_at: string;
  opened_at: string;
  lead: { id: string; name: string | null; handle: string | null; channel: Channel; stage: string };
  assignee: { id: string; name: string } | null;
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  kind: string;
  body: string;
  tags: string[];
  /** Phase 12: null means every brand. */
  brand_id: string | null;
  indexed_at: string | null;
  chunk_count: number;
}

export interface AiStatus {
  provider: 'claude' | 'gemini' | 'groq';
  enabled: boolean;
  claude_model: string;
  gemini_model: string;
  groq_model: string;
  groq_vision_model: string;
  brand_name: string;
  has_claude_key: boolean;
  has_gemini_key: boolean;
  has_groq_key: boolean;
  last_ok_at: string | null;
  last_error: string | null;
}

export type Risk = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';

export interface DesignReading {
  art_type?: string | null;
  style?: string | null;
  subjects?: string[];
  subject_count?: number;
  framing?: 'headshot' | 'half_body' | 'full_body' | null;
  background?: 'none' | 'simple' | 'detailed' | null;
  complexity?: number;
  photo_quality?: 'good' | 'ok' | 'poor';
  risk_reason?: string | null;
  suggested_tier?: 'basic' | 'standard' | 'premium';
  suggested_days?: number | null;
  text_in_image?: string | null;
  ai_made_signs?: boolean;
  notes?: string;
  plain_reading?: string;
}

export interface DesignReport {
  id: string;
  image_url: string;
  message_id: string | null;
  attachment_index: number | null;
  report_json: DesignReading;
  ip_risk: Risk;
  copy_risk: Risk;
  policy_flag: 'CLEAR' | 'REVIEW' | 'BLOCKED';
  complexity: number | null;
  error: string | null;
  reviewed_at: string | null;
  created_at: string;
}

export type LeadFilters = Partial<Record<'channel' | 'stage' | 'temperature' | 'assigned' | 'unread' | 'handover' | 'q' | 'brand_id', string>>;

@Injectable({ providedIn: 'root' })
export class LeadsApi {
  private readonly http = inject(HttpClient);

  list(filters: LeadFilters) {
    const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
    return this.http.get<LeadRow[]>('/api/leads', { params });
  }
  get(id: string) {
    return this.http.get<LeadDetail>(`/api/leads/${id}`);
  }
  update(id: string, patch: Record<string, unknown>) {
    return this.http.patch<LeadDetail>(`/api/leads/${id}`, patch);
  }
  read(id: string) {
    return this.http.post(`/api/leads/${id}/read`, {});
  }
  pause(id: string, paused: boolean) {
    return this.http.post<LeadDetail>(`/api/leads/${id}/pause`, { paused });
  }
  messages(id: string) {
    return this.http.get<LeadMessage[]>(`/api/leads/${id}/messages`);
  }
  send(id: string, text: string) {
    return this.http.post<LeadMessage>(`/api/leads/${id}/messages`, { text });
  }
  sendTemplate(id: string, name: string, language: string) {
    return this.http.post<LeadMessage>(`/api/leads/${id}/template`, { name, language });
  }
  attachment(id: string, messageId: string, index: number) {
    return this.http.get(`/api/leads/${id}/messages/${messageId}/attachments/${index}`, { responseType: 'blob' });
  }
  sellers() {
    return this.http.get<{ id: string; name: string }[]>('/api/leads/meta/sellers');
  }
  artTypes() {
    return this.http.get<{ key: string; label: string }[]>('/api/public/art-types');
  }
  submitForm(body: FormData) {
    return this.http.post('/api/public/lead-form', body);
  }
  deletePersonalData(id: string) {
    return this.http.post<{ id: string; deleted: boolean }>(`/api/leads/${id}/delete-personal-data`, { confirm: 'DELETE' });
  }

  /** TikTok or a chat pasted from Behance, Fiverr, Reddit or LinkedIn. */
  outsideChat(body: { channel: 'TIKTOK' | 'MANUAL'; source: string; handle: string; name?: string; text: string }) {
    return this.http.post<{ id: string }>('/api/leads/outside-chat', body);
  }

  draft(id: string) {
    return this.http.post<{ text: string }>(`/api/leads/${id}/draft`, {});
  }
  designReports(id: string) {
    return this.http.get<DesignReport[]>(`/api/leads/${id}/design-reports`);
  }
  analyseDesign(id: string) {
    return this.http.post<DesignReport[]>(`/api/leads/${id}/design-reports/analyse`, {});
  }
  updateDesign(id: string, patch: Record<string, unknown>) {
    return this.http.patch<DesignReport>(`/api/design-reports/${id}`, patch);
  }
  pipeline() {
    return this.http.get<PipelineCard[]>('/api/pipeline');
  }
  move(id: string, stage: string, reason?: string) {
    return this.http.post(`/api/leads/${id}/stage`, { stage, reason });
  }
  handovers() {
    return this.http.get<HandoverRow[]>('/api/handovers');
  }
  closeHandover(id: string) {
    return this.http.post(`/api/handovers/${id}/close`, {});
  }
  knowledge(brandId = '') {
    return this.http.get<KnowledgeDoc[]>('/api/knowledge', { params: brandId ? { brand_id: brandId } : {} });
  }
  saveKnowledge(id: string | null, body: Pick<KnowledgeDoc, 'title' | 'kind' | 'body' | 'tags' | 'brand_id'>) {
    return id ? this.http.put(`/api/knowledge/${id}`, body) : this.http.post('/api/knowledge', body);
  }
  deleteKnowledge(id: string) {
    return this.http.delete(`/api/knowledge/${id}`);
  }
  reindexKnowledge() {
    return this.http.post<{ documents: number }>('/api/knowledge/reindex', {});
  }
  aiStatus() {
    return this.http.get<AiStatus>('/api/admin/ai');
  }
  saveAi(body: unknown) {
    return this.http.put<AiStatus>('/api/admin/ai', body);
  }
  testAi() {
    return this.http.post<{ model: string }>('/api/admin/ai/test', {});
  }
  whatsappStatus() {
    return this.http.get<WhatsAppStatus>('/api/admin/channels/whatsapp');
  }
  saveWhatsapp(body: unknown) {
    return this.http.put<WhatsAppStatus>('/api/admin/channels/whatsapp', body);
  }
  testWhatsapp() {
    return this.http.post<{ display_phone_number?: string; verified_name?: string }>('/api/admin/channels/whatsapp/test', {});
  }
}

/** Live "this lead changed" signal for the Inbox and Leads screens. */
@Injectable({ providedIn: 'root' })
export class InboxLive implements OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly zone = inject(NgZone);
  private socket?: Socket;
  readonly changed = new Subject<string>();

  connect() {
    if (this.socket) return;
    this.socket = io({ auth: { token: this.auth.token }, transports: ['websocket', 'polling'] });
    this.socket.on('lead.changed', (event: { lead_id: string }) =>
      this.zone.run(() => this.changed.next(event.lead_id)),
    );
  }

  ngOnDestroy() {
    this.socket?.disconnect();
  }
}

export function isRtl(text: string | null | undefined): boolean {
  return /[؀-ۿ]/.test(text ?? '');
}

export function scriptClass(text: string | null | undefined): string {
  if (!isRtl(text)) return '';
  return /[ٹڈڑںھہےگچپژ]/.test(text ?? '') ? 'text-urdu' : 'text-arabic';
}
