import { LeadStage as S } from '@prisma/client';
import { botText, checkHardRules, replyProblem } from './bot-rules';
import { missingFields, scoreLead, ScoreBrief } from './scoring';
import { transitionError, TransitionFacts } from './state-machine';

const facts = (extra: Partial<TransitionFacts> = {}): TransitionFacts => ({
  mustHavesComplete: false, designCleared: false, termsAgreed: false, paymentVerified: false, briefLocked: false, qcPassed: false, ...extra,
});

describe('state machine', () => {
  it('needs all brief answers before the design check', () => {
    expect(transitionError(S.QUALIFYING, S.ANALYSING, facts())).toBeTruthy();
    expect(transitionError(S.QUALIFYING, S.ANALYSING, facts({ mustHavesComplete: true }))).toBeNull();
  });
  it('never books without a verified payment', () => {
    expect(transitionError(S.AWAITING_PAYMENT, S.BOOKED, facts({ termsAgreed: true }))).toBeTruthy();
    expect(transitionError(S.AWAITING_PAYMENT, S.BOOKED, facts({ paymentVerified: true }))).toBeNull();
  });
  it('needs agreed terms before awaiting payment', () => {
    expect(transitionError(S.QUOTED, S.AWAITING_PAYMENT, facts())).toBeTruthy();
  });
  it('blocks skipped stages', () => {
    expect(transitionError(S.NEW, S.BOOKED, facts({ paymentVerified: true }))).toBeTruthy();
  });
  it('needs a reason to lose a lead', () => {
    expect(transitionError(S.QUALIFYING, S.LOST, facts())).toBeTruthy();
    expect(transitionError(S.QUALIFYING, S.LOST, facts({ reason: 'Budget' }))).toBeNull();
  });
  it('returns a handover only to its earlier stage', () => {
    expect(transitionError(S.HANDOVER, S.QUALIFYING, facts({ previousStage: S.QUALIFYING }))).toBeNull();
    expect(transitionError(S.HANDOVER, S.QUOTED, facts({ previousStage: S.QUALIFYING }))).toBeTruthy();
  });
});

const now = new Date('2026-11-18T00:00:00Z');
const types = [{ key: 'portrait', label: 'Portrait', production_days: 5, prices: { USD: { basic: 40, standard: 70, premium: 120 } } }];
const full = (extra: Partial<ScoreBrief> = {}): ScoreBrief => ({
  art_type: 'Portrait', purpose: 'Gift', style: 'Realistic', deadline: new Date('2026-12-01T00:00:00Z'), budget_tier: 'standard', has_references: true, ...extra,
});
const base = { artTypes: types, replyMinutes: 10, isRepeatOrPartner: false, riskFlag: false, now };

describe('scoring', () => {
  it('adds every signal', () => {
    const result = scoreLead({ ...base, brief: full({ commercial_use: true }), isRepeatOrPartner: true });
    expect(result.score).toBe(100);
    expect(result.temperature).toBe('HOT');
    expect(result.qualified).toBe(true);
  });
  it('is not qualified with a missing answer even at a high score', () => {
    const result = scoreLead({ ...base, brief: full({ style: null, commercial_use: true }), isRepeatOrPartner: true });
    expect(result.score).toBeGreaterThanOrEqual(60);
    expect(result.qualified).toBe(false);
    expect(result.missing).toEqual(['style']);
  });
  it('scores budget by the rate card', () => {
    const score = (amount: number) => scoreLead({ ...base, brief: full({ budget_tier: null, budget_amount: amount, budget_currency: 'USD' }) }).breakdown.budget;
    expect([score(40), score(33), score(20)]).toEqual([25, 10, 0]);
  });
  it('scores timelines', () => {
    const score = (date: string) => scoreLead({ ...base, brief: full({ deadline: new Date(date) }) }).breakdown.timeline;
    expect([score('2026-11-25T00:00:00Z'), score('2026-11-21T00:00:00Z'), score('2026-11-19T00:00:00Z')]).toEqual([15, 5, 0]);
  });
  it('lists missing fields in order', () => {
    expect(missingFields({ has_references: false })).toEqual(['art_type', 'purpose', 'references', 'deadline', 'budget_tier', 'style']);
  });
});

describe('hard rules', () => {
  it.each([
    ['I want a nude portrait', 'decline'],
    ['I need a refund', 'handover'],
    ['this is a scam', 'handover'],
    ['can I talk to a real person', 'handover'],
    ['Naruto for my shop', 'handover'],
    ['not interested', 'stop'],
    ['mujhe nahi chahiye', 'stop'],
  ])('%s', (text, type) => expect(checkHardRules(text)?.type).toBe(type));
  it('lets ordinary messages through', () => {
    expect(checkHardRules('I want a portrait of my mother')).toBeNull();
    expect(checkHardRules('a gift for my manager, fir batana')).toBeNull();
  });
});

describe('reply guard', () => {
  it.each(['It costs $50', 'Price is Rs 5000', '5000 rupees only', 'Your payment is confirmed', 'We will refund you'])('blocks: %s', (text) => {
    expect(replyProblem(text)).toBeTruthy();
  });
  it('allows a normal question and dates', () => {
    expect(replyProblem('What date do you need it by? We work with 2 revisions.')).toBeNull();
  });
  it('fills bot text', () => {
    expect(botText('handover', 'en', { hours: 2 })).toContain('2 hours');
  });
});
