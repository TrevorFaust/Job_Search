import { stripEmDashes } from './resume-structure';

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
