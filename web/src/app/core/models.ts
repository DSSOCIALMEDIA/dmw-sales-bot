export type Role = 'SUPER_ADMIN' | 'FINANCE' | 'SELLER' | 'PM' | 'ARTIST' | 'CLIENT';

export const ROLE_LABELS: Record<Role, string> = {
  SUPER_ADMIN: 'Super admin',
  FINANCE: 'Finance',
  SELLER: 'Seller',
  PM: 'Project manager',
  ARTIST: 'Artist',
  CLIENT: 'Client (portal)',
};

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface VersionRow<T> {
  version: number;
  data: T;
  note: string | null;
  created_at: string;
}

export type VersionSummary = Omit<VersionRow<unknown>, 'data'>;

export interface TierPrices {
  basic: number;
  standard: number;
  premium: number;
}

export interface ArtType {
  key: string;
  label: string;
  production_days: number;
  prices: Record<string, TierPrices>;
}

export interface Range {
  min: number;
  max: number;
}

export interface RateCard {
  currencies: string[];
  default_currency: string;
  country_currency: Record<string, string>;
  art_types: ArtType[];
  framing: { headshot: number; half_body: number; full_body: number };
  extra_character_percent: number;
  background_percent: { none: number; simple: number; detailed: number };
  source_file_percent: number;
  commercial_license_percent: Range;
  rush_percent: Range;
  partner_affiliate_percent: number;
  quote_valid_hours: number;
}

export interface PolicyItem {
  key: string;
  title: string;
  body: string;
}

export interface Policies {
  items: PolicyItem[];
}

export interface BotSettings {
  max_bot_total: Record<string, number>;
  upfront_default_percent: number;
  split_payment_percent: number;
  split_payment_above: Record<string, number>;
  send_window_start: string;
  send_window_end: string;
  max_touches_per_stage: number;
  qualified_min_score: number;
  handover_reply_hours: number;
  payment_instructions?: string;
  followups_auto?: boolean;
  tiktok_enabled?: boolean;
  portfolio_url?: string;
  reviews_url?: string;
  shop_url?: string;
  upsell_enabled?: boolean;
  referral_discount_percent?: number;
  referral_reward_percent?: number;
  occasion_reminder_days?: number;
  checkout_reminder_minutes?: number;
}

export interface StaffUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface AuditRow {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: unknown;
  created_at: string;
  actor: { name: string; email: string } | null;
}
