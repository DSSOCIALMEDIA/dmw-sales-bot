export interface ScoreBrief {
  art_type?: string | null;
  purpose?: string | null;
  style?: string | null;
  deadline?: Date | null;
  budget_tier?: string | null;
  budget_amount?: number | null;
  budget_currency?: string | null;
  commercial_use?: boolean | null;
  has_references: boolean;
}

export interface ScoreRateType {
  key: string;
  label: string;
  production_days: number;
  prices: Record<string, { basic: number; standard: number; premium: number }>;
}

export interface ScoreInput {
  brief: ScoreBrief;
  artTypes: ScoreRateType[];
  replyMinutes: number | null;
  sourceTag?: string | null;
  isRepeatOrPartner: boolean;
  riskFlag: boolean;
  now?: Date;
}

export const MUST_HAVES = ['art_type', 'purpose', 'references', 'deadline', 'budget_tier', 'style'] as const;

export function missingFields(brief: ScoreBrief): string[] {
  return MUST_HAVES.filter((field) => {
    if (field === 'references') return !brief.has_references;
    if (field === 'budget_tier') return !brief.budget_tier && brief.budget_amount == null;
    return !brief[field];
  });
}

function findType(types: ScoreRateType[], name?: string | null) {
  const wanted = name?.trim().toLowerCase();
  return wanted ? types.find((type) => type.key === wanted || type.label.toLowerCase() === wanted) : undefined;
}

export function scoreLead(input: ScoreInput) {
  const { brief } = input;
  const now = input.now ?? new Date();
  const type = findType(input.artTypes, brief.art_type);

  let budget = 0;
  if (brief.budget_amount != null && type && brief.budget_currency && type.prices[brief.budget_currency]) {
    const floor = type.prices[brief.budget_currency].basic;
    budget = brief.budget_amount >= floor ? 25 : brief.budget_amount >= floor * 0.8 ? 10 : 0;
  } else if (brief.budget_tier) {
    budget = 25;
  }

  const clearCount = [brief.art_type, brief.purpose, brief.has_references].filter(Boolean).length;
  const clarity = clearCount === 3 ? 20 : clearCount > 0 ? 10 : 0;

  let timeline = 0;
  if (brief.deadline) {
    const days = (brief.deadline.getTime() - now.getTime()) / 86_400_000;
    const production = type?.production_days ?? 7;
    timeline = days >= production + 2 ? 15 : days >= Math.ceil(production / 2) ? 5 : 0;
  }

  const speed = input.replyMinutes == null ? 0 : input.replyMinutes <= 60 ? 10 : input.replyMinutes <= 1440 ? 5 : 0;
  const tag = input.sourceTag?.toLowerCase() ?? '';
  const source = input.isRepeatOrPartner || tag.includes('referral') ? 10 : /(^|[^a-z])ads?([^a-z]|$)/.test(tag) ? 6 : 3;

  const breakdown = {
    budget,
    clear_brief: clarity,
    timeline,
    commercial_use: brief.commercial_use ? 10 : 0,
    reply_speed: speed,
    source,
    policy_safe: input.riskFlag ? 0 : 10,
  };
  const score = Object.values(breakdown).reduce((sum, value) => sum + value, 0);
  const temperature = score >= 80 ? 'HOT' : score >= 60 ? 'WARM' : score >= 40 ? 'NURTURE' : 'COLD';
  const missing = missingFields(brief);
  return { score, breakdown, temperature, missing, qualified: score >= 60 && missing.length === 0 } as const;
}
