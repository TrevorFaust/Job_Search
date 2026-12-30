import type { AtsAudit } from './ats-audit';

export type AtsChanceBand = {
  id: 'standout' | 'solid' | 'fair' | 'stretch' | 'long_shot';
  label: string;
};

const LOW_BARRIER_TITLE =
  /\b(janitor|custodian|custodial|cleaner|housekeep(?:er|ing)?|dishwasher|cashier|stocker|bagger|barista|busser|host(?:ess)?|crew member|warehouse(?:\s+associate)?|picker|packer|loader|security guard|valet|groundskeeper|landscap(?:e|er|ing)|laborer|food service|line cook|prep cook|cook|retail associate|sales associate|cart attendant|sanitation|porter)\b/i;

const PROFESSIONAL_TITLE =
  /\b(software|engineer|developer|analyst|scientist|manager|designer|architect|consultant|accountant|attorney|nurse|teacher|principal|director)\b/i;

export const CHANCE_SCALE = 2;

const OVERQUALIFIED_FLOOR = 92;
const OVERQUALIFIED_CAP = 96;
const OVERQUALIFIED_REASON =
  'You can do this job. The leftover risk is that a hiring manager may see you as overqualified.';

/** First screen-chance lift. Kept so already-mapped audits can be inverted. */
const V1_LIFT_POINTS: Array<[number, number]> = [
  [0, 0],
  [32, 32],
  [50, 58],
  [60, 70],
  [72, 80],
  [80, 86],
  [88, 91],
  [100, 96],
];

/**
 * Stretch coverage-style scores into screen chance.
 * Hard gates under 32 stay put. A clear professional match around 80 lands in the 90s.
 * A compressed 72 stays a solid chance, not an automatic standout.
 */
const LIFT_POINTS: Array<[number, number]> = [
  [0, 0],
  [32, 32],
  [50, 60],
  [60, 74],
  [68, 82],
  [72, 86],
  [76, 90],
  [80, 93],
  [86, 95],
  [92, 97],
  [100, 98],
];

function clampPercent(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function interpolate(score: number, points: Array<[number, number]>): number {
  if (score <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i += 1) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    if (score <= x2) {
      const t = (score - x1) / (x2 - x1);
      return y1 + t * (y2 - y1);
    }
  }
  return points[points.length - 1][1];
}

function invertInterpolate(score: number, points: Array<[number, number]>): number {
  if (score <= points[0][1]) return points[0][0];
  for (let i = 1; i < points.length; i += 1) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    if (score <= y2) {
      if (y2 === y1) return x2;
      const t = (score - y1) / (y2 - y1);
      return x1 + t * (x2 - x1);
    }
  }
  return points[points.length - 1][0];
}

/**
 * Stretch a harsh coverage-style score into screen-chance.
 * Hard gates under 32 stay put. A typical compressed 80 becomes 93.
 */
export function liftCompressedAtsScore(raw: number): number {
  return clampPercent(interpolate(clampPercent(raw), LIFT_POINTS));
}

function unliftV1Score(score: number): number {
  return clampPercent(invertInterpolate(clampPercent(score), V1_LIFT_POINTS));
}

export function atsChanceBand(score: number): AtsChanceBand {
  if (score >= 90) return { id: 'standout', label: 'Standout chance' };
  if (score >= 80) return { id: 'solid', label: 'Solid chance' };
  if (score >= 70) return { id: 'fair', label: 'Fair chance' };
  if (score >= 50) return { id: 'stretch', label: 'Stretch' };
  return { id: 'long_shot', label: 'Long shot' };
}

export function atsChanceBandClass(score: number): string {
  const band = atsChanceBand(score).id;
  if (band === 'standout' || band === 'solid') return 'text-emerald-700';
  if (band === 'fair') return 'text-brand';
  if (band === 'stretch') return 'text-orange-700';
  return 'text-rose-700';
}

export function isLowBarrierJob(title: string, description = ''): boolean {
  const heading = title.trim();
  if (!heading) return false;
  if (PROFESSIONAL_TITLE.test(heading) && !LOW_BARRIER_TITLE.test(heading)) return false;
  if (LOW_BARRIER_TITLE.test(heading)) return true;
  const haystack = `${heading}\n${description}`;
  return (
    /\b(entry[\s-]?level|no experience (?:needed|required)|will train)\b/i.test(haystack) &&
    !PROFESSIONAL_TITLE.test(heading)
  );
}

export function candidateCanClearLowBarrier(resumeText: string): boolean {
  const resume = resumeText.trim();
  if (resume.length < 80) return false;
  const yearsHint =
    /\b(20\d{2}|19\d{2})\b/.test(resume) &&
    /\b(present|current|20\d{2})\b/i.test(resume);
  const degree = /\b(b\.?s\.?|b\.?a\.?|bachelor|university|college|master|m\.?s\.?)\b/i.test(resume);
  const work =
    /\b(experience|engineer|analyst|representative|manager|project|built|developed)\b/i.test(resume);
  return (yearsHint && work) || (degree && work);
}

function liftOptional(value: number | undefined): number | undefined {
  return value == null ? undefined : liftCompressedAtsScore(value);
}

function unliftOptional(value: number | undefined): number | undefined {
  return value == null ? undefined : unliftV1Score(value);
}

function withOverqualifiedFloor(
  audit: AtsAudit,
  job: { title: string; description: string },
  resumeText: string
): AtsAudit {
  if (!isLowBarrierJob(job.title, job.description) || !candidateCanClearLowBarrier(resumeText)) {
    return audit;
  }

  const score = Math.min(OVERQUALIFIED_CAP, Math.max(OVERQUALIFIED_FLOOR, audit.score));
  const ceiling = Math.min(OVERQUALIFIED_CAP, Math.max(OVERQUALIFIED_FLOOR, audit.ceiling, score));
  const reasons = audit.ceiling_reasons.filter(
    (reason) => !/overqualified|janitor|custodian/i.test(reason)
  );
  if (!reasons.some((reason) => /overqualified/i.test(reason))) {
    reasons.unshift(OVERQUALIFIED_REASON);
  }

  return {
    ...audit,
    score,
    ceiling,
    ceiling_reasons: reasons.slice(0, 6),
    evidence_notes:
      audit.evidence_notes ||
      'This posting is below your current level. Screen chance stays high because you can do the work.',
  };
}

function remapMentionedScore(text: string, from: number, to: number): string {
  if (!text || from === to) return text;
  return text.replace(new RegExp(`\\b${from}\\b`, 'g'), String(to));
}

function remapPathToTarget(text: string, from: number, to: number): string {
  if (!text) return text;
  let next = remapMentionedScore(text, from, to);
  if (from !== to) {
    next = next.replace(/break above \d{1,3}/gi, `break above ${to}`);
  }
  return next;
}

function markScale(audit: AtsAudit): AtsAudit {
  return {
    ...audit,
    chance_calibrated: true,
    chance_scale: CHANCE_SCALE,
  };
}

/** Convert a raw audit into screen-chance, then lift low-barrier overqualified jobs. */
export function calibrateAtsAudit(
  audit: AtsAudit,
  job: { title: string; description: string },
  resumeText: string
): AtsAudit {
  const lifted: AtsAudit = {
    ...audit,
    score: liftCompressedAtsScore(audit.score),
    ceiling: liftCompressedAtsScore(audit.ceiling),
    score_before_patches: liftOptional(audit.score_before_patches),
    score_before_apply: liftOptional(audit.score_before_apply),
  };
  if (lifted.score > lifted.ceiling) lifted.ceiling = lifted.score;
  const floored = withOverqualifiedFloor(lifted, job, resumeText);
  return markScale({
    ...floored,
    path_to_target: remapPathToTarget(floored.path_to_target, audit.ceiling, floored.ceiling),
  });
}

function recoverPriorScale(audit: AtsAudit): AtsAudit {
  if (!audit.chance_calibrated || (audit.chance_scale ?? 1) >= CHANCE_SCALE) return audit;
  return {
    ...audit,
    score: unliftV1Score(audit.score),
    ceiling: unliftV1Score(audit.ceiling),
    score_before_patches: unliftOptional(audit.score_before_patches),
    score_before_apply: unliftOptional(audit.score_before_apply),
    chance_calibrated: false,
    chance_scale: undefined,
  };
}

/** Show old audits on the current chance scale without rewriting stored notes. */
export function presentAtsAudit(
  audit: AtsAudit,
  job: { title: string; description: string } = { title: '', description: '' },
  resumeText = ''
): AtsAudit {
  if ((audit.chance_scale ?? 0) >= CHANCE_SCALE) {
    return withOverqualifiedFloor(audit, job, resumeText);
  }
  const presented = calibrateAtsAudit(recoverPriorScale(audit), job, resumeText);
  return {
    ...presented,
    path_to_target: remapPathToTarget(presented.path_to_target, audit.ceiling, presented.ceiling),
  };
}

export function overqualifiedBoardFitFloor(
  title: string,
  description: string,
  resumeText: string
): number | null {
  if (!isLowBarrierJob(title, description) || !candidateCanClearLowBarrier(resumeText)) {
    return null;
  }
  return 9.2;
}
