import { stripEmDashes } from './resume-structure';
import type { ResumeDraft } from './resume-template';

const STUFFED_FILLER =
  /\b(ensuring|ensure output|demonstrating|contributing to|production-grade|data-driven|actionable insights|maintainable architecture|validation and reliability|reliability patterns|observable data|hands-on experience building|cross-functional stakeholder)\b/i;

const AI_VOICE =
  /\b(leverag(?:e|ed|ing)|orchestrat(?:e|ed|ing)|spearhead(?:ed|ing)?|utiliz(?:e|ed|ing)|synerg(?:y|ies)|results-oriented|proven ability|dynamic professional|passionate about|actionable insights|data-driven|turn data into decisions|cross-functionally|consensus trends|draft insights|self-service access|delivered recurring|generated sales leads)\b/i;

const AI_OPENER = /^(delivered|generated|orchestrated|leveraged|spearheaded|utilized)\b/i;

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
  return AI_VOICE.test(t) || AI_OPENER.test(t);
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

/** Shared tailor rule: human work language plus resume craft, without posting costume. */
export const RESUME_VOICE_RULE = `RESUME VOICE (hard, non-negotiable):
Mix two things. Write in the candidate's plain work language, and use resume craft to name the concept clearly enough that a hiring manager pays attention.
- Sound like the person explaining the job. Implied first person. No "I". No ranking voice, jokes, hedges, or "I think".
- Plain verbs: built, raised, ran, wrote, kept, structured, mapped. Skip leveraged, orchestrated, spearheaded, utilized, delivered, and generated when a plain verb fits.
- Keep one distinctive fact in most bullets: a number, a team, a product, a user, or the decision the work supported. A bare "Built reports." is too bland.
- A bullet can be a little broader than the smallest noun. Name the work and who used it or why it existed. Do not shrink every line into a status update.
- The AI help is articulation, not costume. Say customer segmentation, sales reporting, or ingest when that is the real work. Do not copy the posting's sentences.
- ATS terms live in Relevant Skills, plus one honest mention in the bullet where the work happened. Real tools should appear as those names.
- Never add a tool, system, or duty that is not in the source resume, profile, project notes, or Q&A. A posting keyword is not proof. If a tool or duty is missing from the source, leave it as a gap.
- The source resume is a fact library. If it is written in career-center language, keep the facts and rewrite the wording.
- Profile: 2-3 plain sentences. First sentence names the current job and the work. Do not open with data-driven, proven ability, or passionate about. Do not close on the employer's department names.
- Bad AI: "Delivered recurring weekly and monthly CRM reporting to a team of 7 sales representatives."
- Bad bland: "Built dashboards."
- Good mix: "Built weekly Power BI sales reports so a 7-person team could see quoting and win rate."
- Bad AI: "Orchestrated an Anthropic Claude workflow to compose a cited 32-team weekly NFL digest from deduplicated sources."
- Good mix: "Used Claude to write a weekly 32-team NFL recap from the daily beat notes."`;
