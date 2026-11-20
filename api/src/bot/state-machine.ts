import { LeadStage as S } from '@prisma/client';

export interface TransitionFacts {
  mustHavesComplete: boolean;
  designCleared: boolean;
  termsAgreed: boolean;
  paymentVerified: boolean;
  briefLocked: boolean;
  qcPassed: boolean;
  reason?: string | null;
  previousStage?: S | null;
}

type Guard = (facts: TransitionFacts) => string | null;

const need = (ok: (facts: TransitionFacts) => boolean, message: string): Guard => (facts) => (ok(facts) ? null : message);
const reasonNeeded = need((facts) => Boolean(facts.reason?.trim()), 'Please give a reason.');

const FORWARD: Partial<Record<S, Partial<Record<S, Guard>>>> = {
  NEW: { QUALIFYING: () => null },
  QUALIFYING: { ANALYSING: need((f) => f.mustHavesComplete, 'All 6 brief answers are needed first.') },
  ANALYSING: {
    QUALIFYING: () => null,
    QUOTED: need((f) => f.designCleared, 'The design check must be clear first.'),
  },
  QUOTED: {
    ANALYSING: () => null,
    AWAITING_PAYMENT: need((f) => f.termsAgreed, 'The client must agree to the terms first.'),
  },
  AWAITING_PAYMENT: {
    QUOTED: () => null,
    BOOKED: need((f) => f.paymentVerified, 'A verified payment is needed first.'),
  },
  BOOKED: { IN_PRODUCTION: need((f) => f.briefLocked, 'The brief must be locked first.') },
  IN_PRODUCTION: { QC: () => null },
  QC: {
    IN_PRODUCTION: () => null,
    DELIVERED: need((f) => f.qcPassed, 'All QC gates must pass first.'),
  },
  NURTURE: { QUALIFYING: () => null },
  LOST: { QUALIFYING: () => null },
};

const OPEN: S[] = [S.NEW, S.QUALIFYING, S.ANALYSING, S.QUOTED, S.AWAITING_PAYMENT];
const EXITS: Partial<Record<S, Guard>> = {
  [S.NURTURE]: () => null,
  [S.LOST]: reasonNeeded,
  [S.DECLINED]: reasonNeeded,
};

export function transitionError(from: S, to: S, facts: TransitionFacts): string | null {
  if (from === to) return 'The lead is already in this stage.';
  if (to === S.HANDOVER) return from === S.DELIVERED || from === S.DECLINED ? 'This lead is closed.' : null;
  if (from === S.HANDOVER) return to === facts.previousStage ? null : 'A handover can only return to its earlier stage.';
  if (OPEN.includes(from) && EXITS[to]) return EXITS[to](facts);
  if (from === S.NURTURE && (to === S.LOST || to === S.DECLINED)) return reasonNeeded(facts);
  const guard = FORWARD[from]?.[to];
  return guard ? guard(facts) : 'This move is not allowed.';
}
