import { stripEmDashes } from './resume-structure';
import type { ResumeDraft } from './resume-template';

const STUFFED_FILLER =
  /\b(ensuring|ensure output|demonstrating|contributing to|production-grade|data-driven|actionable insights|maintainable architecture|validation and reliability|reliability patterns|observable data|hands-on experience building|cross-functional stakeholder)\b/i;

const PROFILE_FILLER =
  /\b(data-driven|actionable insights|passionate about|proven ability|results-oriented|dynamic professional)\b/i;

/**
 * Resume bullets are for a hiring manager. Strip implementation internals that
 * leak from project notes: similarity cutoffs, model IDs, and token/ratio jargon.
 */
export function polishResumeCopy(text: string): string {
  let next = stripEmDashes(text ?? '');
  if (!next) return next;

  next = next
    .replace(/\bclaude[- ]sonnet(?:[- ][\d.]+)?\b/gi, 'Claude')
    .replace(/\bclaude-sonnet-[\w.-]+\b/gi, 'Claude')
    .replace(/\(?\s*(?:thefuzz\.)?token_sort_ratio\s*(?:>=|>|=|≤|<=)\s*\d+\s*\)?/gi, '')
    .replace(/\bthefuzz(?:\.token_sort_ratio)?\b/gi, 'fuzzy matching')
    .replace(/\bfuzzy matching(?:\s+matching)+\b/gi, 'fuzzy matching')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+,/g, ',')
    .replace(/\s+-/g, ' -')
    .replace(/-\s+,/g, '-')
    .replace(/\s+\./g, '.')
    .trim();

  return next;
}

function commaCount(text: string): number {
  return (text.replace(/\d,\d/g, '').match(/,/g) ?? []).length;
}

/** True when a bullet is a list, a stacked clause, a long paragraph, or ATS padding. */
export function resumeBulletLooksStuffed(text: string): boolean {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  if (t.length >= 175) return true;
  if (commaCount(t) >= 2) return true;
  if (/[:;]/.test(t)) return true;
  if (STUFFED_FILLER.test(t)) return true;
  if (/\busing\b[^.]{0,80},/i.test(t)) return true;
  if (/,\s+(delivering|providing|reducing|improving|ensuring|demonstrating)\b/i.test(t)) return true;
  return false;
}

/** True when the profile is keyword padding or a department list from the posting. */
export function resumeProfileLooksStuffed(text: string): boolean {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  if (t.length > 480) return true;
  if (PROFILE_FILLER.test(t)) return true;
  if (commaCount(t) >= 6) return true;
  return false;
}

function eachBullet(draft: ResumeDraft): string[] {
  const out: string[] = [];
  for (const job of draft.experience ?? []) {
    for (const role of job.roles ?? []) {
      for (const bullet of role.bullets ?? []) out.push(bullet.text ?? '');
    }
  }
  for (const project of draft.projects ?? []) {
    for (const bullet of project.bullets ?? []) out.push(bullet.text ?? '');
  }
  return out;
}

export function countStuffedBullets(draft: ResumeDraft): number {
  return eachBullet(draft).filter((text) => resumeBulletLooksStuffed(text)).length;
}

export function draftHasStuffedBullets(draft: ResumeDraft): boolean {
  return countStuffedBullets(draft) > 0;
}

export function draftNeedsCopyTighten(draft: ResumeDraft): boolean {
  return draftHasStuffedBullets(draft) || resumeProfileLooksStuffed(draft.profile ?? '');
}
