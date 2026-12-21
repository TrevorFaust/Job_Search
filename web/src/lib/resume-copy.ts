import { stripEmDashes } from './resume-structure';
import type { ResumeDraft } from './resume-template';

const STUFFED_FILLER =
  /\b(ensuring|ensure output|demonstrating|production-grade|data-driven|maintainable architecture|validation and reliability|reliability patterns|observable data|hands-on experience building)\b/i;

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

/** True when a bullet is a run-on list, a 3-line paragraph, or ATS padding. */
export function resumeBulletLooksStuffed(text: string): boolean {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  if (t.length >= 190) return true;
  if ((t.match(/,/g) ?? []).length >= 4) return true;
  if (STUFFED_FILLER.test(t)) return true;
  if (/\busing\b[^.]{0,80},[^.]{0,40},[^.]{0,40},/i.test(t)) return true;
  return false;
}

export function draftHasStuffedBullets(draft: ResumeDraft): boolean {
  for (const job of draft.experience ?? []) {
    for (const role of job.roles ?? []) {
      if ((role.bullets ?? []).some((bullet) => resumeBulletLooksStuffed(bullet.text))) return true;
    }
  }
  for (const project of draft.projects ?? []) {
    if ((project.bullets ?? []).some((bullet) => resumeBulletLooksStuffed(bullet.text))) return true;
  }
  return resumeBulletLooksStuffed(draft.profile ?? '');
}
