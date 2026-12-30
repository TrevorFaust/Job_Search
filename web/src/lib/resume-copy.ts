import { stripEmDashes } from './resume-structure';
import type { ResumeDraft } from './resume-template';

const STUFFED_FILLER =
  /\b(ensuring|ensure output|demonstrating|contributing to|production-grade|data-driven|actionable insights|maintainable architecture|validation and reliability|reliability patterns|observable data|hands-on experience building|cross-functional stakeholder)\b/i;

const AI_VOICE =
  /\b(leverag(?:e|ed|ing)|orchestrat(?:e|ed|ing)|spearhead(?:ed|ing)?|utiliz(?:e|ed|ing)|synerg(?:y|ies)|results-oriented|proven ability|dynamic professional|passionate about|actionable insights|data-driven|turn data into decisions|cross-functionally|consensus trends|draft insights)\b/i;

const PROFILE_FILLER =
  /\b(data-driven|actionable insights|passionate about|proven ability|results-oriented|dynamic professional|cross-functionally|turn data into decisions)\b/i;

const BLAND_BULLET =
  /^(built|made|created|did|worked on|helped with)\s+(reports?|dashboards?|tools?|pipelines?|apps?|systems?|analysis|analytics)\.?$/i;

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

/** True when a bullet sounds like resume-template AI instead of the candidate's work. */
export function resumeBulletLooksAi(text: string): boolean {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  return AI_VOICE.test(t);
}

/** True when a bullet is so thin it will not hold a hiring manager's attention. */
export function resumeBulletLooksBland(text: string): boolean {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  if (BLAND_BULLET.test(t)) return true;
  const words = t.split(' ').filter(Boolean);
  return words.length <= 4 && !/\d/.test(t);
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

export function countAiBullets(draft: ResumeDraft): number {
  return eachBullet(draft).filter((text) => resumeBulletLooksAi(text)).length;
}

export function countBlandBullets(draft: ResumeDraft): number {
  return eachBullet(draft).filter((text) => resumeBulletLooksBland(text)).length;
}

export function draftHasStuffedBullets(draft: ResumeDraft): boolean {
  return countStuffedBullets(draft) > 0;
}

export function draftNeedsCopyTighten(draft: ResumeDraft): boolean {
  return (
    draftHasStuffedBullets(draft) ||
    countAiBullets(draft) > 0 ||
    countBlandBullets(draft) > 0 ||
    resumeProfileLooksStuffed(draft.profile ?? '')
  );
}

/** Shared tailor rule: human work language, resume craft, and ATS terms only when they fit. */
export const RESUME_VOICE_RULE = `RESUME VOICE (hard, non-negotiable):
Mix three things. Write in the candidate's plain work language, use resume craft to name the concept clearly, and dress the page enough for ATS when the posting language actually fits.
- Sound like the person explaining the job. Implied first person. No "I". No ranking voice, jokes, hedges, or "I think".
- Prefer plain verbs: built, raised, ran, wrote, kept, structured, mapped. Resume verbs such as delivered, conducted, or performed are fine when they name real work. Skip leveraged, orchestrated, spearheaded, and utilized.
- Keep one distinctive fact in most bullets: a number, a team, a product, a user, or the decision the work supported. A bare "Built reports." is too bland.
- A bullet can be a little broader than the smallest noun. Name the work and who used it or why it existed.
- Dress it up for ATS. If the job description names a skill, duty, or tool and the candidate's real work maps to it, use that posting language once in Skills or in the matching bullet. Customer segmentation, sales reporting, ETL, ingest, and similar terms belong on the page when they are applicable.
- If a gap analysis item is only partly covered, mention the adjacent real work that covers it. If nothing in the source maps, leave the gap. Do not invent Salesforce administration, a named CRM, or a tool the candidate never used.
- Do not copy a whole posting sentence into a bullet. Use the applicable term, then the candidate's own fact.
- The master resume is still a useful source. Keep wording from it when it already names the work clearly. Rewrite packed lists and empty filler. Do not throw the master resume out.
- Newer tailored resumes are also a wording source. Keep good incorporation of jobs and projects, and keep lines that already sound specific. Do not reuse inflated claims, implementation internals, or posting costume from those drafts.
- Profile: 2-3 sentences. First sentence names the current job and the work. A later sentence can use an applicable posting term. Do not open with data-driven, proven ability, or passionate about. Do not close on a list of the employer's departments.
- Bad AI: "Leveraged actionable insights to drive cross-functional CRM transformation."
- Bad bland: "Built dashboards."
- Good mix: "Built weekly Power BI sales reports and customer segmentation so a 7-person team could see quoting and win rate."
- Bad AI: "Orchestrated an Anthropic Claude workflow to compose a cited 32-team weekly NFL digest from deduplicated sources."
- Good mix: "Built a weekly 32-team NFL recap with Claude from the daily beat-note ingest."`;
