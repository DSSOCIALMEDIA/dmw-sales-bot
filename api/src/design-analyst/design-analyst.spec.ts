import { PolicyFlag, RiskLevel } from '@prisma/client';
import { designReadingSchema } from '../bot/ai.service';
import { mergeNotes } from '../bot/bot.service';
import { designDecision, reportCleared } from './design-analyst.service';

const clear = { policy_flag: PolicyFlag.CLEAR, ip_risk: RiskLevel.NONE, copy_risk: RiskLevel.NONE };

describe('design decision', () => {
  it('continues for a normal family photo', () => {
    expect(designDecision([clear])).toBe('continue');
    expect(designDecision([])).toBe('continue');
  });

  it('declines when any image is blocked, even next to a clear one', () => {
    expect(designDecision([clear, { ...clear, policy_flag: PolicyFlag.BLOCKED }])).toBe('decline');
  });

  it('sends medium or high IP or copy risk to a human', () => {
    expect(designDecision([{ ...clear, ip_risk: RiskLevel.MEDIUM }])).toBe('human');
    expect(designDecision([{ ...clear, copy_risk: RiskLevel.HIGH }])).toBe('human');
    expect(designDecision([{ ...clear, ip_risk: RiskLevel.LOW }])).toBe('continue');
  });

  it('a report needing review is never clear for a quote', () => {
    expect(reportCleared(clear)).toBe(true);
    expect(reportCleared({ ...clear, policy_flag: PolicyFlag.REVIEW })).toBe(false);
    expect(reportCleared({ ...clear, ip_risk: RiskLevel.MEDIUM })).toBe(false);
    expect(reportCleared({ ...clear, ip_risk: RiskLevel.LOW })).toBe(true);
  });
});

describe('design reading from the AI', () => {
  it('assumes risk when the model returns an unknown value', () => {
    const reading = designReadingSchema.parse({ plain_reading: 'A photo of a woman.', ip_risk: 'maybe', policy_flag: 'unsure' });
    expect(reading.ip_risk).toBe('medium');
    expect(reading.policy_flag).toBe('review');
    expect(reading.complexity).toBe(3);
  });

  it('keeps valid values and limits complexity to 1 to 5', () => {
    const reading = designReadingSchema.parse({ plain_reading: 'Two kids on a beach.', complexity: 9, framing: 'full_body', subjects: ['1 boy', '1 girl'] });
    expect(reading.complexity).toBe(3);
    expect(reading.framing).toBe('full_body');
    expect(reading.subjects).toEqual(['1 boy', '1 girl']);
  });

  it('needs a plain reading for the client', () => {
    expect(() => designReadingSchema.parse({ plain_reading: '' })).toThrow();
  });
});

describe('client notes', () => {
  it('adds new notes and skips repeats', () => {
    expect(mergeNotes(null, 'Blue background')).toBe('Blue background');
    expect(mergeNotes('Blue background', 'blue background')).toBeUndefined();
    expect(mergeNotes('Blue background', 'Add the cat')).toBe('Blue background\nAdd the cat');
    expect(mergeNotes('Blue background', null)).toBeUndefined();
  });
});
