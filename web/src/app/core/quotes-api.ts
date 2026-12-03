import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Channel } from './leads-api';

export type Tier = 'basic' | 'standard' | 'premium';

export interface QuoteInput {
  art_type: string;
  tier: Tier;
  currency: string;
  framing: 'headshot' | 'half_body' | 'full_body';
  extra_characters: number;
  background: 'none' | 'simple' | 'detailed';
  source_file: boolean;
  commercial_percent: number;
  rush_percent: number;
  partner_percent: number;
  referral_percent?: number;
  upfront_percent: number;
}

export interface QuoteLine {
  key: string;
  label: string;
  amount: number;
}

export interface QuoteBuilder {
  input: QuoteInput;
  summary: string;
  size_format: string;
  delivery_date: string;
  client_deadline: string | null;
  art_types: { key: string; label: string; production_days: number }[];
  currencies: string[];
  framing: Record<string, number>;
  background_percent: Record<string, number>;
  commercial_range: { min: number; max: number };
  rush_range: { min: number; max: number };
  partner: { name: string; percent: number } | null;
  referral: { kind: 'discount' | 'reward'; percent: number; code: string; note: string } | null;
  policy_version: number;
  shopify_ready: boolean;
  design_cleared: boolean;
  stage: string;
}

export interface QuotePreview {
  currency: string;
  lines: QuoteLine[];
  total: number;
  upfront_percent: number;
  upfront_amount: number;
  production_days: number;
  art_label: string;
  upfront_options: number[];
  warnings: string[];
  total_text: string;
  upfront_text: string;
}

export interface PaymentCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface PaymentRow {
  id: string;
  method: string;
  amount: string;
  currency: string | null;
  reference: string | null;
  paid_on: string | null;
  status: 'PENDING' | 'VERIFIED' | 'REJECTED';
  checks_json: { checks?: PaymentCheck[]; ai?: { amount: number | null; reference: string | null; date: string | null } | null };
  reject_reason: string | null;
  submitted_via: string | null;
  proof_file_id: string | null;
  created_at: string;
}

export interface QuoteRow {
  id: string;
  lead_id: string;
  status: 'SENT' | 'AGREED' | 'PAID' | 'CANCELLED';
  summary: string;
  line_items_json: QuoteLine[];
  total: string;
  currency: string;
  upfront_percent: number;
  upfront_amount: string;
  valid_until: string;
  delivery_date: string | null;
  public_token: string | null;
  invoice_url: string | null;
  agreed_at: string | null;
  agreed_via: string | null;
  created_at: string;
  payments: PaymentRow[];
  order: { id: string; shopify_order_id: string | null } | null;
}

export interface PendingPayment extends PaymentRow {
  quote: QuoteRow & { lead: { id: string; name: string | null; handle: string | null; channel: Channel; stage: string } };
}

export interface QuoteListRow extends Omit<QuoteRow, 'payments' | 'order'> {
  lead: { id: string; name: string | null; handle: string | null; channel: Channel; stage: string };
  payments: { id: string; status: string; amount: string; method: string }[];
}

export interface PortalQuote {
  brand: string;
  client_name: string | null;
  status: 'SENT' | 'AGREED' | 'PAID' | 'CANCELLED' | 'EXPIRED';
  stage: string;
  summary: string;
  lines: QuoteLine[];
  total: number;
  currency: string;
  upfront_percent: number;
  upfront_amount: number;
  valid_until: string;
  delivery_date: string | null;
  size_format: string | null;
  revisions: string | null;
  license: string;
  agreed_at: string | null;
  policy_version: number;
  policies: { title: string; body: string }[];
  pay_online_url: string | null;
  payment_instructions: string | null;
  payments: { id: string; status: string; amount: number; currency: string | null; created_at: string; reject_reason: string | null; method: string }[];
  production: PortalProduction | null;
}

export interface PortalProduction {
  step: string;
  balance: number;
  delivered_at: string | null;
  accepted_at: string | null;
  revisions: { sketch: { used: number; included: number }; colour: { used: number; included: number } };
  files: { id: string; kind: 'sketch' | 'colour' | 'final'; version: number; status: string; client_note: string | null; decided_by: string | null }[];
  downloads: { type: string; name: string }[];
  final_file_id: string | null;
}

export interface ShopifyStatus {
  enabled: boolean;
  ready: boolean;
  shop_domain: string;
  api_version: string;
  client_id: string;
  has_client_secret: boolean;
  has_admin_token: boolean;
  last_ok_at: string | null;
  last_error: string | null;
  last_webhook_at: string | null;
  webhook_path: string;
}

/** Shows money the same way as the API: no cents for PKR. */
export function money(amount: number | string, currency: string) {
  const whole = ['PKR', 'JPY', 'KRW', 'IDR', 'VND', 'CLP'].includes(currency);
  return `${currency} ${Number(amount).toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

export const METHOD_LABEL: Record<string, string> = {
  BANK_TRANSFER: 'bank transfer',
  EASYPAISA: 'Easypaisa or JazzCash',
  PAYPAL: 'PayPal',
  GATEWAY: 'Shopify online',
  CRYPTO: 'crypto wallet',
  OTHER: 'screenshot in chat',
};

export const QUOTE_STATUS: Record<string, { label: string; tone: string }> = {
  SENT: { label: 'Sent', tone: 'chip' },
  AGREED: { label: 'Agreed', tone: 'chip chip-warning' },
  PAID: { label: 'Paid', tone: 'chip chip-success' },
  CANCELLED: { label: 'Cancelled', tone: 'chip chip-neutral' },
  EXPIRED: { label: 'Expired', tone: 'chip chip-neutral' },
};

@Injectable({ providedIn: 'root' })
export class QuotesApi {
  private readonly http = inject(HttpClient);

  list(leadId: string) {
    return this.http.get<QuoteRow[]>(`/api/leads/${leadId}/quotes`);
  }
  builder(leadId: string) {
    return this.http.get<QuoteBuilder>(`/api/leads/${leadId}/quote-builder`);
  }
  preview(leadId: string, input: QuoteInput) {
    return this.http.post<QuotePreview>(`/api/leads/${leadId}/quote-preview`, input);
  }
  send(leadId: string, body: QuoteInput & { summary: string; size_format: string; delivery_date: string }) {
    return this.http.post<QuoteRow[]>(`/api/leads/${leadId}/quotes`, body);
  }
  cancel(quoteId: string) {
    return this.http.post(`/api/quotes/${quoteId}/cancel`, {});
  }
  checkPayment(quoteId: string) {
    return this.http.post<{ paid: boolean }>(`/api/quotes/${quoteId}/check-payment`, {});
  }
  recent() {
    return this.http.get<QuoteListRow[]>('/api/quotes');
  }
  pending() {
    return this.http.get<PendingPayment[]>('/api/payments/pending');
  }
  proof(paymentId: string) {
    return this.http.get(`/api/payments/${paymentId}/proof`, { responseType: 'blob' });
  }
  verify(paymentId: string) {
    return this.http.post(`/api/payments/${paymentId}/verify`, {});
  }
  reject(paymentId: string, reason: string) {
    return this.http.post(`/api/payments/${paymentId}/reject`, { reason });
  }
  portal(token: string) {
    return this.http.get<PortalQuote>(`/api/public/quotes/${token}`);
  }
  agree(token: string) {
    return this.http.post<PortalQuote>(`/api/public/quotes/${token}/agree`, {});
  }
  uploadProof(token: string, body: FormData) {
    return this.http.post<PortalQuote>(`/api/public/quotes/${token}/payments`, body);
  }
  shopify() {
    return this.http.get<ShopifyStatus>('/api/admin/shopify');
  }
  saveShopify(body: unknown) {
    return this.http.put<ShopifyStatus>('/api/admin/shopify', body);
  }
  testShopify() {
    return this.http.post<{ name: string; currencyCode: string }>('/api/admin/shopify/test', {});
  }
}
