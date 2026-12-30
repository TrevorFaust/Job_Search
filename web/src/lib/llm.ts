import {
  applyLockedStructure,
  countResumeBullets,
  preserveIdentityFields,
  serializeResumeOutput,
} from './resume-draft';
import { fitResumeToPage } from './resume-fit';
import { measureResumeDraft, capSkillGroupsToLines, wrapBulletText } from './resume-pdf';
import {
  countAiBullets,
  countBlandBullets,
  countStuffedBullets,
  draftNeedsCopyTighten,
  RESUME_VOICE_RULE,
  resumeProfileLooksStuffed,
} from './resume-copy';
import { resumeEmphasisRules } from './resume-emphasis';
import {
  addressCandidateDirectly,
  extractResumeStructure,
  type ResumeFormatMeta,
} from './resume-structure';
import { coverLetterDate, normalizeCoverLetterBody } from './cover-letter';
import { FILL_IF_SLACK_PT, type ResumeDraft, type ResumeSessionOutput } from './resume-template';
import { CANDIDATE_FACTS } from './candidate-facts';
import { currentIdentity } from './identity-context';
import { requireLlmRuntime } from './identity-context';
import { completeLlmText } from './llm-runtime';
import { normalizeFitScore } from './fit-level';
import type { FitLevel } from './fit-level';
import type { AtsAudit, AtsFinding, AtsSoftBlocker } from './ats-audit';
import { calibrateAtsAudit } from './ats-score';

export type GapItem = {
  skill: string;
  resume_evidence: string;
};

export type PartialMatch = GapItem & {
  reframe_suggestion: string;
};

export type GapRequirement = {
  requirement: string;
  severity: 'required' | 'preferred';
};

export type GapAnalysis = {
  strong_matches: GapItem[];
  partial_matches: PartialMatch[];
  gaps: GapRequirement[];
  summary: string;
  fit_level?: FitLevel;
  /** Likelihood of getting an interview/offer with a tailored resume (0–10, one decimal). */
  fit_score?: number;
};

export type TailorQuestion = {
  id: string;
  question: string;
  context: string;
  related_requirement: string;
  suggested_answers?: string[];
};

export type TailorAnswer = {
  question_id: string;
  answer: string;
  question?: string;
  related_requirement?: string;
  /** Drafted from Second Brain notes. The candidate can still edit it. */
  from_brain?: boolean;
};

export type GenerateOptions = {
  extraContext?: string;
  pageLength?: 'one' | 'two';
  formatMeta?: ResumeFormatMeta;
  previousDraft?: ResumeDraft | null;
  revisionNotes?: string;
  /** Skip the post-generate expand/fill LLM passes (use for targeted ATS patches). */
  skipFillPasses?: boolean;
  /** Good wording from recent tailored drafts. Facts still come from the master resume. */
  priorWording?: string;
};

const MAX_ATS_QUESTIONS = 5;

export type CoverLetterOptions = {
  extraContext?: string;
  previousBody?: string;
  revisionNotes?: string;
};

export type InterviewQuestionCategory =
  | 'behavioral'
  | 'technical'
  | 'role_specific'
  | 'situational';

export type InterviewQuestion = {
  id: string;
  question: string;
  category: InterviewQuestionCategory;
  why_they_ask: string;
  framing_tips: string;
  sample_answer: string;
  strength_to_highlight?: string;
  weakness_to_address?: string;
};

export type InterviewPrepResult = {
  overview: string;
  questions: InterviewQuestion[];
};

export type InterviewPrepContext = {
  resumeText: string;
  job: { title: string; company: string | null; description: string };
  gapAnalysis?: GapAnalysis | null;
  priorAnswers?: TailorAnswer[];
  extraContext?: string;
};

export type InterviewQuestionAnswerResult = {
  talking_track: string;
  framing: string;
  evidence: string[];
  watch_outs?: string;
};

function getClientRuntime() {
  return requireLlmRuntime();
}

function knownFacts() {
  const identity = currentIdentity();
  return identity?.facts.length ? identity.facts : CANDIDATE_FACTS;
}

function projectGrounding() {
  const identity = currentIdentity();
  const notes = identity?.contextNotes.trim() || '';
  return {
    profile_notes: notes ? notes.slice(0, 20000) : null,
    known_project_details: knownFacts()
      .slice(0, 50)
      .map((f) => ({ topic: f.id, answer: f.answer })),
  };
}

async function claudeText(
  system: string,
  user: string,
  maxTokens = 8192,
  model?: string
): Promise<string> {
  return completeLlmText(getClientRuntime(), system, user, maxTokens, model);
}

function compactGapAnalysis(gap: GapAnalysis) {
  return {
    summary: gap.summary,
    fit_level: gap.fit_level,
    fit_score: gap.fit_score,
    strong_matches: gap.strong_matches.slice(0, 8),
    partial_matches: gap.partial_matches.slice(0, 6).map((m) => ({
      skill: m.skill,
      reframe_suggestion: m.reframe_suggestion,
    })),
    gaps: gap.gaps.slice(0, 8),
  };
}

function parseJsonResponse<T>(text: string): T {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(raw) as T;
}

function guessCandidateName(resumeText: string): string | null {
  const first = resumeText.split('\n').map((l) => l.trim()).find(Boolean);
  if (!first || first.length > 50) return null;
  if (/@|\d{3}/.test(first)) return null;
  if (/^(profile|summary|experience|education|skills)/i.test(first)) return null;
  return first;
}

function directVoice(text: string, resumeText: string) {
  return addressCandidateDirectly(text, guessCandidateName(resumeText));
}

const VOICE_RULES = `
Voice rules (critical):
- Speak directly TO the candidate using "you" and "your" — never "the candidate", "they", or the person's name in third person.
- Questions must address the reader as "you" (e.g. "Do you have experience with…").
- gap_analysis.summary and reframe_suggestion fields: write as if talking to the reader ("You're a strong fit because…", "You could reframe X as…").
- resume_evidence may quote the resume in third person, but surrounding analysis must use "you".`;

const ANALYZE_SYSTEM = `You are an expert resume writer and career strategist with 15+ years of experience tailoring resumes for competitive roles.

PHASE 1 — Discovery (you are in this phase now)

Compare the job posting to the candidate's resume. Do NOT rewrite the resume yet.

Ask clarifying questions only when a fact is missing from the resume AND prior_answers. Default to 0–2 questions. Never more than 3.

Each question must be ONE short sentence (under 140 characters). No preamble, no coaching, no examples, no "walk me through".
Good: "Have you used Figma, even for a mockup or tutorial?"
Bad: a paragraph that explains the job, then asks.

Only ask about this posting's unique gaps (a named tool, license, location constraint, or metric not already covered). Do NOT re-ask career narrative, motivation, "why this role", availability vs current job, or generic data/SQL/pipeline/design questions if prior_answers already touch that topic.

suggested_answers: 2–4 chips, each 1–4 words (Yes, No, Adjacent experience).
Zero questions is the correct output when prior_answers already cover the gaps.
If known_project_details cover a topic, you may still ask a short question; a draft answer will be prefilled for review. Do not contradict those notes.
If second_brain_notes are present, treat them as the candidate's own career and project record. Do not contradict them. If they already name the tool, project, or job duty, do not ask that question.
${VOICE_RULES}

Other rules:
- NEVER invent experience for the candidate.
- Note honest reframing angles even for stretch roles.
- Set fit_level: strong | moderate | stretch | long_shot.
- Set fit_score: a number from 0.0 to 10.0 (one decimal place, any tenth is allowed) for how likely the candidate is to get this job with a well-tailored resume. Rough guide: 0.0 = absurd long shot (e.g. CEO of an unrelated company); ~3–4 = long_shot; ~5–6 = stretch; ~7–8 = moderate / fair chance; ~8–9 = strong; ~9–10 = standout. A missing preferred tool is not a stretch by itself. Align score with fit_level but use the decimal to differentiate within a band. If the resume already shows the core work for this posting, score about 9.0–9.6. If the job is janitor, cashier, warehouse, or similar and the resume shows professional work or a degree, score about 9.2–9.6: they can get hired, with overqualification as the leftover risk.
- If prior_answers are provided, do NOT re-ask similar questions even if the wording would be different.
- Respond with a single JSON object only — no markdown fences.`;

const PUNCTUATION_RULE = `PUNCTUATION (hard, non-negotiable):
- NEVER use em dashes, en dashes, or minus-as-dash characters (—, –, ―, −).
- NEVER use a double hyphen as a dash ( -- ).
- Use a comma, a period, a colon, or the word "to" instead.
- ASCII hyphen is allowed only in dates and compound words (Feb 2021-Present, Power BI, well-known).`;

const RESUME_LANGUAGE_RULE = `RESUME LANGUAGE (hard, non-negotiable):
- Write for a hiring manager, not a code review. Translate project notes into outcomes, methods, and tools.
- Never copy implementation internals onto the resume: similarity cutoffs, ratio scores, token counts, cron expressions, table names, env vars, file paths, or model version IDs.
- Do not write token_sort_ratio, thefuzz thresholds, ">= 72", or numbered match scores.
- If a model name matters, write Claude or Anthropic Claude. Never write Claude Sonnet, claude-sonnet-4-6, or any snapshot/version id.`;

const RESUME_BULLET_RULE = `BULLET WRITING (hard, non-negotiable):
- One action and one object per bullet. Direct and concise. A hiring manager should get the point in one skim.
- Most bullets fit on one line. Two wrapped lines is the maximum. Never write a 3-line bullet.
- No lists. At most two related things, joined with "and" (Excel and VBA). Never write a three-item series such as "A, B, and C". Never put two lists in one bullet.
- No colons, no semicolons, and no stacked clauses that add a second accomplishment.
- The master resume packs several facts into one long sentence. Rewrite that shape. Do not transcribe it.
- If a second fact still matters, make it a second bullet. Extra tools and sources go in Relevant Skills so ATS can still find them.
- Name at most two tools that explain THIS accomplishment.
- If a project has a product, a data store, and an ingest path, those are separate bullets.
- Bad: "Designed automated ingest pipelines pulling from nflverse, Sleeper, and ESPN to keep rosters, scores, and player data current."
- Good: "Built automated ingest so NFL roster and score data stayed current for the draft boards."
- Bad: "Built Power BI dashboards tracking sales performance, partner activity, and product mix."
- Good: "Built Power BI dashboards for sales and partner activity so the team could see which accounts needed attention."
- Cut filler tails: ensuring, demonstrating, contributing to, applying X practices, production-grade, data-driven, actionable insights, validation and reliability patterns, maintainable architecture.
- Use a job-posting phrase when it names work that actually happened or a close adjacent duty. Do not jam unused posting keywords into a bullet just to pass an ATS scan.
- Lead with the result when a real metric exists, then the action. A finished bullet still needs the work, not just the number.`;

function identityJobOutline() {
  const identity = currentIdentity();
  if (!identity?.experience.length) {
    return `- Use only employers, titles, and dates from the master resume. Do not invent jobs.
- Keep the candidate's real company/title strings.`;
  }
  const jobs = identity.experience
    .map((job, index) => {
      const roles = job.roles
        .map((r) => `${r.title}${r.locked ? ' (always include)' : r.includeByDefault === false ? ' (optional)' : ''}`)
        .join('; ');
      return `- Job ${index + 1}: ${job.company}${job.locationDates} — roles: ${roles}`;
    })
    .join('\n');
  const projects = identity.projects.length
    ? identity.projects
        .map(
          (p) =>
            `- ${p.title}${p.locked ? ' (always include)' : p.includeByDefault === false ? ' (include when relevant)' : ''}`
        )
        .join('\n')
    : '- Projects: only those listed on the master resume.';
  const extra = [];
  const blob = JSON.stringify(identity).toLowerCase();
  if (blob.includes('draftdna')) {
    extra.push(
      '- If DraftDNA/NFL platform is in the project list, title it "NFL Data Platform (draftdna.com)". Do not put "Mock Draft Simulator" in the title. It is a Vite SPA (not Next.js). Do not invent 200M records, 400+ badges, user counts, or a funded prize pool. Named archetypes = 100; chaos badges ≈ 28. Community ranks are baseline×100 + signed-in boards×1. Pick Six prize figures are rules constants, not cash on hand.'
    );
  }
  if (blob.includes('scoutdna')) {
    extra.push(
      '- If ScoutDNA is in the project list, title it "ScoutDNA: All 32" with no production URL. Do not invent a Vercel domain, subscriber counts, or live email. Collect is daily; full 32-team Claude compose is Tuesday weekly-first, not every morning. Camp proposals never auto-write battles. Admin routes are unauthenticated. This is not a second DraftDNA product: it shares the paveh Postgres and writes newsletter_* so it does not collide with public.teams. For ingest, applied LLM, or sports-data JDs, prefer ScoutDNA as the second project over Apartment Hunt.'
    );
  }
  if (blob.includes('apartment hunt')) {
    extra.push(
      '- If Apartment Hunt is in the project list, title it "Apartment Hunt" with no public URL. Do not invent a Vercel domain. Do not claim Chicago adapters, geocoding, or radius unless the posting needs scraping/geo, and even then do not imply a production web host or that those pieces are on origin/master.'
    );
  }
  if (
    blob.includes('practice squad') ||
    blob.includes('fantasy-league-blog') ||
    blob.includes('fantasy league blog') ||
    blob.includes('fantasy blog')
  ) {
    extra.push(
      '- If the fantasy league blog is in the project list, title it "Practice Squad Rankings (fantasy-league-blog.vercel.app)". Next.js 16 App Router on Vercel, JSON in git, images on Wix CDN, no database and no sports APIs. 23 posts across 2023–2025. Rankings are commissioner prose parsed by regex, not a scoring engine. Do not invent MAUs, a custom domain, Sleeper/ESPN APIs, or product revenue ($225 is league prize copy). Live Vercel is the Sep 10 card layout; magazine UI, ranking parser, and crop editor are local working-tree unless a later deploy happened outside git. Crop POST is unauthenticated file I/O and not durable on serverless. For Next.js App Router, static generation, or CMS-migration JDs, prefer this as a supporting project over the portfolio brochure.'
    );
  }
  if (blob.includes('trevorfaust.github.io') || blob.includes('trevor faust portfolio')) {
    extra.push(
      '- If the portfolio site is in the project list, title it "Trevor Faust Portfolio (trevorfaust.github.io)". It is a static Astro 7 GitHub Pages brochure. Do not attribute DraftDNA/ScoutDNA pipelines, 200M records, RAG, Playwright, Next.js, or Supabase to this project. Those are other repos. Do not invent pageviews, Lighthouse scores, or a production Node server.'
    );
  }
  return `- Header and education are locked from the candidate profile. Do not emit them in JSON.
- Use this experience skeleton (bullets vary; companies/titles/dates do not):
${jobs}
- Projects section title: ${identity.projectsSectionTitle}
${projects}
${extra.join('\n')}`;
}

function generateSystemPrompt(job: { title: string; company: string | null; description: string }) {
  const identity = currentIdentity();
  const name = identity?.displayName || 'the candidate';
  return `You are an expert resume writer filling ${name}'s locked one-page template. Output JSON only.

${identityJobOutline()}
- Section order: Profile → Education → Professional Experience → ${identity?.projectsSectionTitle || 'PROJECTS'} → Relevant Skills
- Skills: exactly TWO groups, items joined later with " | ", both groups centered

${PUNCTUATION_RULE}

${RESUME_LANGUAGE_RULE}

${RESUME_BULLET_RULE}

${RESUME_VOICE_RULE}

The one-pager must be DENSE. A short resume is a failed draft. Fill leftover space with more short bullets, not longer ones. More than about an inch of empty space under the skills is a failure.

${resumeEmphasisRules(job)}

Default packed page:
- profile: 2-3 sentences wrapping to 4-5 lines. Not 5+ sentences. Implied first person (no "I"). Last sentence can hook the employer in plain language. Do not dump the stack, a list of posting keywords, or the employer's department names into the profile. No "data-driven", "actionable insights", or "passionate about".
- Follow the job emphasis above for how many Kennametal bullets and project bullets to write. Mark the weakest extras cutFirst: true.
- Additional roles/jobs from the skeleton: include Product Data Analyst for reporting, CRM, BI, or analyst roles. Include Process Engineer when operations or process work helps.
- Extra employers: ONLY if they already exist on the master resume or profile and clearly help this job.
- Prefer extra bullets that prove depth for THIS job: one method, stakeholder, scale, or tool-in-context per bullet. Do not invent metrics.
- Project titles are italic AND underlined. Put any URL on the SAME line as the title. Do NOT emit a subtitle field. Do NOT put stack on its own line. If the JD cares about the stack, one short bullet may name the two tools that matter most; the rest go in Skills.
- skills: exactly TWO groups. Each group's items (joined with " | ") must wrap to AT MOST 2 lines. About 6-9 concise tools per group is typical; never a keyword dump. Put leftover tools and data sources here when they matter for the job.
- Put applicable job-description terms into Skills or the matching bullet when the candidate's real work maps to them. Skills are an inventory of tools and methods the candidate actually uses, ordered with the most relevant first. Do not list a posting tool the candidate never used.
- If the page has room, add another short bullet to the section the job emphasis leads with. Never grow skills past 2 lines to fill space.
- Each bullet: NO leading dash. Lead with the quantified result when one exists, then the action. Vary verbs. Never invent employers, titles, dates, degrees, or metrics.

Do NOT write a sparse resume. Empty space under skills means you omitted a real role, project, or short bullets you should have kept. Put cutFirst on extras rather than leaving them out.

Voice: use only metrics from the master resume, profile notes, and Q&A. Keep the mixed resume voice above. No "results-oriented" fluff.

Respond with a single JSON object only. No markdown fences, no resume header/education text.`;
}

function reviseSystemPrompt(job: { title: string; company: string | null; description: string }) {
  return `You revise an existing tailored resume JSON based on the candidate's feedback. Output JSON only.

- Start from current_draft. Apply ONLY the requested changes — do not rewrite from scratch unless they asked.
- Keep bullets, sections, and wording that still work. Preserve the same one-page density unless they ask to shorten.
- Header and education are locked. Do not emit them in JSON.
${identityJobOutline()}
- Keep profile short: 2-3 sentences, at most 4-5 wrapped lines. Prefer experience/project bullets for new evidence — never balloon the profile.
- NEVER invent employers, titles, dates, degrees, metrics, or skills.
- If a requested change would require invented experience, keep the original wording for that part.

${PUNCTUATION_RULE}

${RESUME_LANGUAGE_RULE}

${RESUME_BULLET_RULE}

${RESUME_VOICE_RULE}

${resumeEmphasisRules(job)}

Respond with a single JSON object only. No markdown fences, no resume header/education text.`;
}

function fillSystemPrompt(job: { title: string; company: string | null; description: string }) {
  const identity = currentIdentity();
  const primary =
    identity?.experience[0]?.roles[0]?.title ||
    identity?.experience[0]?.company ||
    'the primary role';
  return `You densify an existing tailored resume JSON so it fills one US Letter page. Output JSON only.

${PUNCTUATION_RULE}

${RESUME_LANGUAGE_RULE}

${RESUME_BULLET_RULE}

${RESUME_VOICE_RULE}

- Keep the same header and education text. Do not rewrite name, contact, or school lines.
- Keep profile at 2-3 sentences wrapping to about 4-5 lines. Do not add a fourth sentence.
- NEVER expand the profile past 4-5 lines. Prefer putting new evidence in experience/project bullets, not the profile.
- No project subtitle.
- Tech stack is not its own line. One short bullet may name two tools if the posting cares; the rest of the stack stays in Skills.
- Do NOT add skills items to fill the page. Each skills group must stay at most 2 wrapped lines. Leave skills as they are unless they already overflow, in which case cut trailing tools.
- ADD 1-2 NEW bullets. Keep existing bullets. Each new bullet should be one idea and wrap to 1-2 lines.
- If Professional Experience has fewer than 6 bullets, add Kennametal bullets first.
- New bullets must increase credibility for THIS job: a method, tool-in-context, stakeholder, scale, or quantified outcome from the master resume that maps to the posting. Follow the job emphasis. Prefer ${primary} on work-history-led jobs and the primary project on project-led jobs. Never invent employers, titles, dates, or metrics.
${resumeEmphasisRules(job)}
- Mark newly added bullets cutFirst: true.
- Return the full draft JSON: profile, experience, projects, skills. Do not return keywordAlignment.

The page currently has leftover space. Add the requested number of new short bullets.`;
}

function coverLetterSystemPrompt(revising: boolean) {
  const name = currentIdentity()?.displayName || 'the candidate';
  if (revising) {
    return `You revise an existing cover letter based on the candidate's feedback.

The candidate already has a draft they mostly like. Apply their revision notes while keeping factual accuracy and first-person voice.

Rules:
- Start from current_draft. Apply ONLY the requested tweaks — do not rewrite from scratch unless they asked.
- Same formatting rules as the original cover letter (no letterhead, no date line, salutation + body + Sincerely/${name}).
- NEVER invent employers, projects, degrees, or skills.
- NEVER use em dashes, en dashes, or " -- " as a dash.
- Output the complete revised letter text only.`;
  }
  return `You are an expert career coach and cover letter writer with 15+ years of experience helping candidates land competitive roles.

Write a concise, professional cover letter tailored to THIS specific job and company.

Tone (critical):
- Confident, forward-looking, and enthusiastic — you are pitching the candidate, not auditing them.
- Lead with what they bring: relevant wins, transferable skills, and genuine interest in the role.
- NEVER apologize, disclaim, or call out missing requirements (e.g. do NOT write "I don't have X", "I will be upfront that I lack…", "While I haven't…", or similar admissions).
- If the fit is a stretch, stay positive: emphasize adjacent experience, learning agility, and motivation — without naming gaps or unmet requirements.
- Gap/mismatch notes in the input are for your awareness only so you do not invent credentials — never surface them in the letter.

Rules:
- Do NOT include letterhead (name, location, email, phone, LinkedIn, GitHub, website). The template already prints those three header lines.
- Do NOT include a date line. Today's date is inserted automatically when the letter is saved as a PDF.
- Start with the company name (optional) and then the salutation (e.g. "Dear Hiring Manager,") on its own line.
- Put a blank line after the salutation, then the body (3–4 short paragraphs with a blank line between each).
- Put a blank line before the closing. Then:
Sincerely,
${name}
- "${name}" goes on the line immediately after "Sincerely,". No blank line between them, and never on the same line.
- NEVER continue the first body sentence on the salutation line.
- ONE PAGE ONLY. Target 250–400 words in the body (3–4 short paragraphs).
- First person throughout — write as the candidate ("I", "my", "me").
- Ground every claim in the resume and Q&A — NEVER invent employers, projects, degrees, or skills.
- Open with a specific hook: why THIS role at THIS company (not generic enthusiasm).
- Highlight 2–3 strongest, most relevant accomplishments that map to the job requirements.
- Mirror key language from the job description where truthful.
- Close with a confident call to action (e.g. look forward to discussing how your experience can contribute).
- Do NOT add markdown, code fences, commentary, or notes after the letter.
- NEVER use em dashes, en dashes, or " -- " as a dash. Use a comma, a period, or "to".
- Output the complete letter text only, ready to copy or print.`;
}

function schemaExperienceExample() {
  const identity = currentIdentity();
  const job = identity?.experience[0];
  const role = job?.roles[0];
  return {
    company: job?.company || 'Employer from profile',
    locationDates: job?.locationDates || ', City, ST  (Dates)',
    roles: [
      {
        title: role?.title || 'Job title from profile',
        bullets: [{ text: 'one idea, one or two lines, no leading dash', cutFirst: false }],
      },
    ],
  };
}

function schemaProjectExample() {
  const identity = currentIdentity();
  const project = identity?.projects[0];
  return {
    title: project?.title || 'Project from profile',
    bullets: [{ text: 'one idea. Name at most two tools if this bullet is about that work.', cutFirst: false }],
  };
}

const MAX_CLARIFYING_QUESTIONS = 3;
const MAX_QUESTION_CHARS = 180;

function compactPriorAnswers(priorAnswers: TailorAnswer[]) {
  return priorAnswers.slice(0, 50).map((a) => ({
    topic: (a.related_requirement || a.question || '').slice(0, 140),
    answer: a.answer.slice(0, 220),
  }));
}

function compactClarifyingQuestion(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length <= MAX_QUESTION_CHARS) return cleaned;

  const sentences = (cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [cleaned])
    .map((s) => s.trim())
    .filter(Boolean);
  const withMark = sentences.filter((s) => s.includes('?'));
  const pick = withMark[withMark.length - 1] ?? sentences[sentences.length - 1] ?? cleaned;
  if (pick.length <= 220) return pick;
  return `${pick.slice(0, 200).replace(/\s+\S*$/, '')}…`;
}

function compactSuggestedAnswers(answers: string[] | undefined): string[] | undefined {
  const chips = (answers ?? [])
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((s) => (s.length > 40 ? `${s.slice(0, 37).trim()}…` : s))
    .slice(0, 4);
  return chips.length ? chips : undefined;
}

export async function analyzeResumeForJob(
  resumeText: string,
  job: { title: string; company: string | null; description: string },
  priorAnswers: TailorAnswer[] = [],
  brainNotes = ''
): Promise<{ gap_analysis: GapAnalysis; questions: TailorQuestion[] }> {
  const userPrompt = JSON.stringify({
    job: {
      title: job.title,
      company: job.company,
      description: job.description.slice(0, 12000),
    },
    resume: resumeText.slice(0, 12000),
    prior_answers: compactPriorAnswers(priorAnswers),
    known_project_details: knownFacts().map((f) => ({
      topic: f.id,
      answer: f.answer,
    })),
    profile_notes: currentIdentity()?.contextNotes.trim().slice(0, 20000) || null,
    second_brain_notes: brainNotes.trim().slice(0, 14000) || null,
    output_schema: {
      gap_analysis: {
        strong_matches: [{ skill: 'string', resume_evidence: 'string' }],
        partial_matches: [
          { skill: 'string', resume_evidence: 'string', reframe_suggestion: 'string (use "you")' },
        ],
        gaps: [{ requirement: 'string', severity: 'required | preferred' }],
        summary: '2-3 sentences speaking directly to the reader as "you"',
        fit_level: 'strong | moderate | stretch | long_shot',
        fit_score: 'number 0.0–10.0 with one decimal (likelihood of landing the job with a tailored resume)',
      },
      questions: [
        {
          id: 'q1',
          question: 'one short sentence, under 140 characters, address reader as "you"',
          context: 'omit or one short clause',
          related_requirement: 'string',
          suggested_answers: ['Yes', 'No'],
        },
      ],
    },
  });

  const raw = await claudeText(
    ANALYZE_SYSTEM,
    `Analyze this resume against the job. Return JSON with gap_analysis and 0–3 short new questions (0 if prior_answers already cover it).\n\n${userPrompt}`
  );

  const parsed = parseJsonResponse<{ gap_analysis: GapAnalysis; questions: TailorQuestion[] }>(raw);
  const gap = parsed.gap_analysis;

  const fitScore = normalizeFitScore(gap.fit_score);

  return {
    gap_analysis: {
      ...gap,
      fit_score: fitScore,
      summary: directVoice(gap.summary, resumeText),
      strong_matches: (gap.strong_matches ?? []).map((m) => ({
        ...m,
        resume_evidence: directVoice(m.resume_evidence, resumeText),
      })),
      partial_matches: (gap.partial_matches ?? []).map((m) => ({
        ...m,
        resume_evidence: directVoice(m.resume_evidence, resumeText),
        reframe_suggestion: directVoice(m.reframe_suggestion, resumeText),
      })),
    },
    questions: (parsed.questions ?? []).slice(0, MAX_CLARIFYING_QUESTIONS).map((q, i) => ({
      ...q,
      id: q.id || `q${i + 1}`,
      question: compactClarifyingQuestion(directVoice(q.question, resumeText)),
      context: '',
      suggested_answers: compactSuggestedAnswers(q.suggested_answers),
    })),
  };
}

export async function generateTailoredResume(
  resumeText: string,
  job: { title: string; company: string | null; description: string },
  gapAnalysis: GapAnalysis,
  answers: TailorAnswer[],
  options: GenerateOptions = {}
): Promise<string> {
  const formatMeta = options.formatMeta ?? extractResumeStructure(resumeText);
  const pageLength = options.pageLength ?? 'one';
  const revising = !!(options.revisionNotes?.trim() && options.previousDraft);

  const user = [
    `Job title: ${job.title}`,
    `Company: ${job.company ?? 'Unknown'}`,
    `page_length: ${pageLength}`,
    '',
    'Job description:',
    job.description.slice(0, 10000),
    '',
    resumeEmphasisRules(job),
    '',
    'Master resume (facts and usable wording; keep clear lines, rewrite packed lists):',
    resumeText.slice(0, 10000),
    '',
    'Recent tailored resumes (wording and job/project incorporation only; do not copy inflated claims):',
    options.priorWording?.trim() || '(none)',
    '',
    'original_structure (ignore layout; content only):',
    JSON.stringify(formatMeta),
    '',
    'Gap analysis:',
    JSON.stringify(compactGapAnalysis(gapAnalysis)),
    '',
    'Candidate Q&A (authoritative — do not go beyond these confirmations):',
    JSON.stringify(answers),
    '',
    'Candidate profile notes:',
    currentIdentity()?.contextNotes.trim() || '(none)',
    '',
    'Additional context from the candidate:',
    options.extraContext?.trim() || '(none provided)',
    '',
    ...(revising
      ? [
          'Current tailored draft (revise this — do not start over unless asked):',
          JSON.stringify({
            profile: options.previousDraft!.profile,
            experience: options.previousDraft!.experience,
            projects: options.previousDraft!.projects,
            skills: options.previousDraft!.skills,
          }),
          '',
          'Revision notes from the candidate:',
          options.revisionNotes!.trim().slice(0, 1500),
          '',
        ]
      : []),
    'Return JSON with this shape:',
    JSON.stringify({
      profile: '2-3 sentences wrapping to 4-5 lines, no I, no em dashes, tailored to this job',
      experience: [schemaExperienceExample()],
      projects: [schemaProjectExample()],
      skills: [
        { heading: 'Data & Analytic Tools', items: ['Power BI', 'Python'] },
        { heading: 'Data Analysis', items: ['Forecasting', 'Data Storytelling'] },
      ],
      keywordAlignment: [{ term: 'JD keyword', status: 'Yes | Partial | Gap' }],
    }),
    '',
    revising
      ? 'Revise the current draft per the notes. Return the full updated resume JSON only.'
      : 'Write a FULL one-page resume JSON now. Use employers, titles, and projects from the candidate profile / master resume. Keep good master-resume and recent-draft wording when it already names the work. Rewrite packed lists into direct one-idea bullets. Use applicable job-description terms when the real work maps to them. Pack the page with experience and project bullets that still name the work. Skills: two groups, each at most 2 wrapped lines, relevant tools first. No subtitle line. No em dashes. JSON only.',
  ].join('\n');

  const text = await claudeText(revising ? reviseSystemPrompt(job) : generateSystemPrompt(job), user, 12000);
  if (!text) throw new Error('Empty response from AI');

  const parsed = parseJsonResponse<{
    profile?: string;
    experience?: ResumeDraft['experience'];
    projects?: ResumeDraft['projects'];
    skills?: ResumeDraft['skills'];
    keywordAlignment?: ResumeSessionOutput['keywordAlignment'];
  }>(text);

  let draft = preserveIdentityFields(
    capSkillGroupsToLines(
      applyLockedStructure({
        header: options.previousDraft?.header,
        education: options.previousDraft?.education,
        profile: parsed.profile ?? '',
        experience: parsed.experience ?? [],
        projects: parsed.projects ?? [],
        skills: parsed.skills ?? [],
      }, currentIdentity())
    ),
    options.previousDraft,
    currentIdentity()
  );

  if (pageLength === 'one') {
    if (!measureResumeDraft(draft).fits) {
      draft = fitResumeToPage(draft).draft;
    }
    if (!options.skipFillPasses) {
      for (let pass = 0; pass < 2; pass++) {
        const result = await fillResumeDraftOnce(draft, resumeText, job);
        if (!result.filled) break;
        draft = result.draft;
      }
    }
    draft = await tightenResumeBullets(draft, resumeText, job);
    if (!measureResumeDraft(draft).fits) {
      draft = fitResumeToPage(draft).draft;
    }
  }

  const output: ResumeSessionOutput = {
    version: 1,
    draft,
    keywordAlignment: (Array.isArray(parsed.keywordAlignment) ? parsed.keywordAlignment : []).map(
      (item) => ({
        term: item.term,
        status: item.status,
      })
    ),
  };
  return serializeResumeOutput(output);
}

const ATS_SCORE_RULES = `Score meaning (critical):
This number is screen chance: how likely you are to get a first look or interview with this honest resume. It is not percent of the wish list covered. A real posting is a wish list. No job is a perfect 100.

Bands:
- 90-96: standout. You can clearly do the core work, or you are overqualified for a low-barrier job. This is the normal landing zone for a real match.
- 80-89: solid chance. Apply. Core work is mostly there, with a few visible gaps.
- 70-79: fair chance. Worth applying if the role is a target. Gaps are visible, not fatal.
- 55-69: stretch. Possible with a strong story, weaker odds.
- 35-54: long shot.
- below 35: unlikely. Hard gates only: required clearance or license you lack, principal/staff/director scope you have not held, 8+ years of a specialty you do not have, or a different profession.

Calibration:
- If you can do the core work with evidence already on the resume, start in the 90s. Then subtract for real required gaps.
- A job you are clearly qualified for belongs in the 90s. Do not save the 90s for a fantasy perfect posting.
- Preferred, nice-to-have, bonus, and familiarity items: at most 1-2 points each, and stop subtracting after a couple of them.
- Adjacent tools count. PostgreSQL vs SQL Server, Power BI vs Tableau, Vercel/Supabase vs cloud, GitHub Actions vs Airflow: small dings, not 10-point caps.
- A related quantitative degree is enough when the posting says related field or equivalent experience.
- Shipped personal projects count as evidence. Do not zero them out for not being a W-2 title.
- 1-2 years short of a years line is a small ding. Do not cap an otherwise aligned resume in the 70s or 80s for that.
- A sales or process title on a data-heavy resume can cost a few points. It does not cap a matching analyst or BI role below 90.
- After patches, a typical in-band analyst, BI, or junior/mid data role with honest evidence should land about 90-94, not 80-88.
- 100 is almost never correct. 92-96 is a strong honest match.
- Do not score like a keyword counter. Transferable work, reliability, and a readable resume still matter.

Overqualified / low-barrier jobs:
- If the job is janitor, custodian, cashier, warehouse, food service, or another low-barrier role, and the resume shows professional work history or a degree, score 92-96. You can get hired. Missing trade keywords is not a miss.
- Put overqualification / flight risk in ceiling_reasons. Do not score keyword overlap as 20.`;

const ATS_AUDIT_SYSTEM = `You are an ATS + recruiter screen auditor AND a careful resume editor.

Score like a modern ATS plus a 30-second human skim. Weight evidence and context more than keyword stuffing:
- ~55% evidence strength (bullets show ownership, tools in context, outcomes mapped to JD needs)
- ~25% requirement coverage (skills/tools/domain present where truthful)
- ~20% parse/scan clarity (titles, skills section, truthful tool names; bullets stay in the candidate's own work)

${ATS_SCORE_RULES}

CEILING vs SCORE (critical):
- ceiling = the honest maximum for THIS candidate with known facts (soft blockers already baked in).
- After you apply every safe patch, score MUST equal ceiling (or differ by at most 1).
- NEVER leave score below ceiling with "do these edits to get there" homework. If 92 is reachable honestly, the patched draft must score ~92 now.
- If you cannot honestly reach a number, LOWER the ceiling to what the patched draft actually earns. Do not advertise an unreachable ceiling.

Rules:
- NEVER invent employers, tools, degrees, certifications, or years of experience.
- Soft blockers (years of experience, degrees, exact titles the candidate lacks) can trim the ceiling. They do not invent claims, and they rarely drop an otherwise aligned resume below 85.
- honest_approach: a concrete way to explain experience already on the resume so this gap reads honestly. Name the role or project to lean on and the phrasing to use. Do not propose a new employer, tool, degree, or year count.
- second_brain_notes, when present, are known facts from the candidate's notes and project chats. Use them with the master resume and Q&A. If they name a real project or tool, the honest_approach must name it. If they do not mention the requirement, the gap stands. A chat that only asks to build something is not experience. Scraped job listings and award-sponsor names are not his experience. Do not ask a question the notes already answer.
- Rephrase EXISTING facts to surface stronger evidence. Only from the tailored draft + master resume + Q&A + second_brain_notes.
- PUSH TO THE HONEST CEILING IN ONE PASS. In patched_draft, implement every safe improvement (reorder bullets, sharpen outcomes, name a buried tool in Skills or in the one bullet where it was used). Prefer experience and project bullets for new evidence.
- PROFILE HARD LIMIT: 2-3 sentences, at most 4-5 wrapped lines (~480 characters). Never expand the profile to absorb ATS keywords. If the current profile is already long, shorten it while patching.
- Never put implementation internals on the resume: no similarity cutoffs, token/ratio scores, cron expressions, table names, or model version IDs such as Claude Sonnet. Write Claude if the tool matters.
- Keep bullets short and direct. Do not lengthen a bullet or add a comma list to stuff posting keywords. If a real tool or applicable posting term is buried, name it in Skills or in the one bullet where the work happened.
- Keep Professional Experience at 6 or more bullets. Do not let ATS patches turn a CRM or sales resume into a project-heavy page.
- If a gap maps to adjacent real work, mention that mapping. If the source never supports the tool or duty, leave the gap.
${RESUME_BULLET_RULE}
${RESUME_VOICE_RULE}
- path_to_target: only what would be needed to break ABOVE the ceiling (usually new real experience the candidate does not have yet) — not edits you could still make to reach the ceiling.
- When safe patches exist, return patched_draft: the FULL updated resume sections (profile, experience, projects, skills) with targeted edits applied. Do not rewrite from scratch. If no safe patches, set patched_draft to null and set score = ceiling for the current draft.
- auto_patch_notes: short list of what you changed in patched_draft. Empty if patched_draft is null.
- questions: 0–5 SHORT questions (under 120 chars). Prefer yes/no or chip answers. ONLY ask when a missing fact could raise the ceiling itself. If prior_ats_answers or prior_rebuttals already cover a topic, do NOT re-ask it — questions must be []. suggested_answers: 2–4 chips of 1–4 words.
- findings / soft_blockers: omit anything the candidate already rebutted or answered. Prefer empty arrays when prior_rebuttals / prior_ats_answers exist unless a brand-new gap appears.
- score: screen chance of the draft you return (patched if present) — integer 0–100. Must match ceiling after patches.
- score_before_patches: score of the original draft before your edits (omit if no patches).
- ceiling: honest max screen chance of the best honest patched draft (0–100).
- Speak TO the candidate with "you"/"your".
- JSON only. No markdown fences.`;

const ATS_APPLY_SYSTEM = `You tailor an existing resume from the ATS audit's approaches, then re-score it.

${ATS_SCORE_RULES}

CEILING vs SCORE (critical):
- After this pass, score MUST equal ceiling (or differ by at most 1).
- Push every honest improvement now. Do not leave a gap between score and ceiling.
- If something is unreachable honestly, lower the ceiling — do not keep score below an inflated ceiling.

PER ITEM (this is the whole task):
- Each soft blocker has an honest_approach. Each finding has a fix. Those are the default instructions.
- If the candidate left that item's box blank, USE the approach or fix. Rewrite the relevant bullets so the resume explains their existing experience the way the approach describes. Reference its angle and phrasing.
- An approach is a way around a gap or a clearer explanation of work already on the resume. Follow it. Do not invent an employer, tool, degree, certification, title, or year count the approach does not already ground in known experience.
- If the candidate wrote a rebuttal on that specific item, IGNORE the approach or fix for that item only. Use their words for that item. Every other unrebutted item still uses its own approach.
- A blank question is not a confirmed Yes. Do not add that skill. An answered question is authoritative for that question only.
- No / n/a / Skip means do not add that claim.

Rules:
- Start from current_draft. Apply targeted patches. Do not rewrite the whole resume.
- NEVER invent employers, tools, degrees, certifications, or years of experience.
- PUSH TO THE HONEST CEILING IN THIS ONE PASS.
- PROFILE HARD LIMIT: 2-3 sentences, at most 4-5 wrapped lines. Do not grow the profile; put new evidence in experience/project bullets.
- Never put implementation internals on the resume: no similarity cutoffs, token/ratio scores, cron expressions, table names, or model version IDs such as Claude Sonnet. Write Claude if the tool matters.
- Keep bullets short and direct. Do not lengthen a bullet or add a comma list to stuff posting keywords.
- Keep Professional Experience at 6 or more bullets. Follow the job emphasis for this title.
- If a gap maps to adjacent real work, mention that mapping. If the source never supports the tool or duty, leave the gap.
${RESUME_BULLET_RULE}
${RESUME_VOICE_RULE}
- path_to_target: only what would break ABOVE the new ceiling (new experience they still lack) — not remaining edits to reach the ceiling.
- Return the full updated draft sections plus a fresh ATS audit of the UPDATED draft.
- findings, soft_blockers, and questions MUST be empty arrays [] after this pass (follow-ups are closed). Put residual explanation in evidence_notes, path_to_target, and ceiling_reasons only.
- Speak TO the candidate with "you"/"your".
- JSON only. No markdown fences.
- NEVER use em dashes or en dashes.`;

function clampScore(n: unknown, fallback = 0): number {
  const num = typeof n === 'number' ? n : Number(n);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function normalizeAtsQuestions(
  questions: TailorQuestion[] | undefined,
  resumeText: string,
  max = MAX_ATS_QUESTIONS
) {
  return (questions ?? [])
    .slice(0, max)
    .map((q, i) => ({
      id: q.id?.trim() || `ats_q${i + 1}`,
      question: directVoice(String(q.question ?? '').trim(), resumeText).slice(0, 160),
      context: String(q.context ?? '').trim().slice(0, 240),
      related_requirement: String(q.related_requirement ?? '').trim().slice(0, 120),
      suggested_answers: (q.suggested_answers ?? [])
        .map((a) => String(a).trim())
        .filter(Boolean)
        .slice(0, 4),
    }))
    .filter((q) => q.question.length > 0);
}

function normalizeAtsFindings(
  findings: Array<Partial<AtsFinding> & { id?: string }> | undefined,
  resumeText: string
): AtsFinding[] {
  return (findings ?? []).slice(0, 8).map((f, i) => ({
    id: String(f.id ?? `f${i + 1}`).trim() || `f${i + 1}`,
    area: String(f.area ?? 'general').trim(),
    severity: f.severity === 'high' || f.severity === 'low' ? f.severity : 'medium',
    issue: directVoice(String(f.issue ?? '').trim(), resumeText),
    fix: directVoice(String(f.fix ?? '').trim(), resumeText),
  }));
}

function normalizeAtsAuditFields(
  parsed: {
    score?: number;
    score_before_patches?: number;
    ceiling?: number;
    ceiling_reasons?: string[];
    path_to_target?: string;
    evidence_notes?: string;
    findings?: Array<Partial<AtsFinding> & { id?: string }>;
    soft_blockers?: AtsSoftBlocker[];
    auto_patch_notes?: string[];
    questions?: TailorQuestion[];
  },
  resumeText: string,
  extras: Partial<AtsAudit> = {},
  job?: { title: string; description: string }
): AtsAudit {
  let score = clampScore(parsed.score, 0);
  const before = parsed.score_before_patches != null ? clampScore(parsed.score_before_patches, score) : undefined;
  let ceiling = clampScore(parsed.ceiling, score);
  const patches = (parsed.auto_patch_notes ?? [])
    .map((n) => String(n).trim())
    .filter(Boolean)
    .slice(0, 8);

  // After honest patches, score should match ceiling (ceiling already includes soft blockers).
  // Prefer reporting the reached ceiling over leaving a false "gap to your own ceiling."
  if (score > ceiling) ceiling = score;
  else if (patches.length > 0 && ceiling > score) score = ceiling;

  const audit: AtsAudit = {
    score,
    score_before_patches: before,
    ceiling,
    ceiling_reasons: (parsed.ceiling_reasons ?? []).map((r) => String(r).trim()).filter(Boolean).slice(0, 6),
    path_to_target: directVoice(
      String(parsed.path_to_target ?? '').trim() ||
        'Push evidence in bullets that already match the JD; do not invent tools or jobs.',
      resumeText
    ),
    evidence_notes: directVoice(String(parsed.evidence_notes ?? '').trim(), resumeText),
    findings: normalizeAtsFindings(parsed.findings, resumeText),
    soft_blockers: (parsed.soft_blockers ?? []).slice(0, 6).map((b, i) => ({
      id: String((b as { id?: string }).id ?? `b${i + 1}`).trim() || `b${i + 1}`,
      requirement: String(b.requirement ?? '').trim(),
      reason: directVoice(String(b.reason ?? '').trim(), resumeText),
      honest_approach: directVoice(String(b.honest_approach ?? '').trim(), resumeText),
    })),
    auto_patches_applied: patches,
    questions: normalizeAtsQuestions(parsed.questions, resumeText),
    audited_at: new Date().toISOString(),
    ...extras,
  };

  if (!job) return audit;
  return calibrateAtsAudit(audit, job, resumeText);
}

function applyPatchedSections(
  draft: ResumeDraft,
  patched: {
    profile?: string;
    experience?: ResumeDraft['experience'];
    projects?: ResumeDraft['projects'];
    skills?: ResumeDraft['skills'];
  } | null | undefined
): ResumeDraft | null {
  if (!patched || typeof patched !== 'object') return null;
  if (!patched.profile && !patched.experience && !patched.projects && !patched.skills) return null;
  return preserveIdentityFields(
    capSkillGroupsToLines(
      applyLockedStructure({
        header: draft.header,
        education: draft.education,
        profile: patched.profile ?? draft.profile,
        experience: patched.experience ?? draft.experience,
        projects: patched.projects ?? draft.projects,
        skills: patched.skills ?? draft.skills,
      }, currentIdentity())
    ),
    draft,
    currentIdentity()
  );
}

export async function auditTailoredResumeForAts(
  draft: ResumeDraft,
  resumeText: string,
  job: { title: string; company: string | null; description: string },
  answers: TailorAnswer[],
  priorAtsAnswers: TailorAnswer[] = [],
  priorRebuttals: Array<{ target_id: string; kind: string; rebuttal: string; label?: string }> = [],
  followUpsAlreadyClosed = false,
  brainNotes = ''
): Promise<{ audit: AtsAudit; patchedDraft: ResumeDraft | null }> {
  const followUpsAlreadyDone =
    followUpsAlreadyClosed ||
    priorAtsAnswers.some((a) => a.answer.trim()) ||
    priorRebuttals.length > 0;
  const user = [
    `Job title: ${job.title}`,
    `Company: ${job.company ?? 'Unknown'}`,
    '',
    resumeEmphasisRules(job),
    '',
    'Job description:',
    job.description.slice(0, 8000),
    '',
    'Master resume (source of truth — do not invent beyond this + Q&A):',
    resumeText.slice(0, 8000),
    '',
    'Tailored draft under review:',
    JSON.stringify({
      profile: draft.profile,
      experience: draft.experience,
      projects: draft.projects,
      skills: draft.skills,
    }),
    '',
    'Candidate Q&A already collected:',
    JSON.stringify([...answers, ...priorAtsAnswers].slice(0, 40)),
    '',
    'Prior ATS rebuttals (authoritative — already handled; do not re-ask):',
    JSON.stringify(priorRebuttals.slice(0, 20)),
    '',
    followUpsAlreadyDone
      ? 'IMPORTANT: The candidate already answered/rebutted ATS follow-ups. Set questions, findings, and soft_blockers to []. Put residual limits only in ceiling_reasons / path_to_target / evidence_notes. Still patch toward the honest ceiling.'
      : 'Ask short questions only for brand-new missing facts not covered above or in the second brain notes.',
    '',
    ...(brainNotes.trim()
      ? [
          'Second brain notes (his notes and project chats — known facts, do not invent beyond them):',
          brainNotes.trim().slice(0, 14000),
          '',
        ]
      : []),
    'Known project details (may inform questions, do not contradict):',
    JSON.stringify(projectGrounding()),
    '',
    'Return JSON with this shape:',
    JSON.stringify({
      score: 92,
      score_before_patches: 84,
      ceiling: 92,
      ceiling_reasons: ['JD wants 5+ years AWS; you have less — soft cap'],
      path_to_target: 'Only what would break above the ceiling with new real experience.',
      evidence_notes: 'Strong on analytics ownership; thin on cloud evidence.',
      findings: followUpsAlreadyDone
        ? []
        : [
            {
              id: 'f1',
              area: 'evidence',
              severity: 'high',
              issue: 'CI/CD is named in skills but not shown in a bullet',
              fix: 'Add one Channel Rep or project bullet that shows pipeline ownership',
            },
          ],
      soft_blockers: followUpsAlreadyDone
        ? []
        : [
            {
              id: 'b1',
              requirement: '5+ years AWS',
              reason: 'Soft years gate — cannot claim more than you have',
              honest_approach: 'Emphasize depth of cloud-adjacent work without inflating tenure',
            },
          ],
      auto_patch_notes: ['Named Power BI in an existing dashboard bullet'],
      patched_draft: {
        profile: 'updated profile or null sections omitted',
        experience: draft.experience,
        projects: draft.projects,
        skills: draft.skills,
      },
      questions: followUpsAlreadyDone
        ? []
        : [
            {
              id: 'ats_q1',
              question: 'Have you used Terraform or CloudFormation on any project?',
              context: 'JD lists IaC',
              related_requirement: 'Terraform',
              suggested_answers: ['Yes', 'No', 'Adjacent only'],
            },
          ],
    }),
  ].join('\n');

  const raw = await claudeText(
    ATS_AUDIT_SYSTEM,
    `Audit and patch this tailored resume in one response. Push the draft to the honest ceiling — after patches, score must equal ceiling. Return JSON only.\n\n${user}`,
    10000
  );
  if (!raw) throw new Error('Empty ATS audit response');

  const parsed = parseJsonResponse<{
    score?: number;
    score_before_patches?: number;
    ceiling?: number;
    ceiling_reasons?: string[];
    path_to_target?: string;
    evidence_notes?: string;
    findings?: Array<Partial<AtsFinding> & { id?: string }>;
    soft_blockers?: AtsSoftBlocker[];
    auto_patch_notes?: string[];
    questions?: TailorQuestion[];
    patched_draft?: {
      profile?: string;
      experience?: ResumeDraft['experience'];
      projects?: ResumeDraft['projects'];
      skills?: ResumeDraft['skills'];
    } | null;
  }>(raw);

  const patchedDraft = applyPatchedSections(draft, parsed.patched_draft);
  const audit = normalizeAtsAuditFields(parsed, resumeText, {}, job);

  if (patchedDraft) {
    let fitted = await tightenResumeBullets(patchedDraft, resumeText, job);
    const layout = measureResumeDraft(fitted);
    if (!layout.fits) fitted = fitResumeToPage(fitted).draft;
    return { audit, patchedDraft: fitted };
  }

  return { audit, patchedDraft: null };
}

const BRAIN_RESOLVE_SYSTEM = `You answer Trevor's job-application follow-ups using only the notes provided.

Rules:
- Answers are first person, as Trevor, in 1 to 4 sentences. Name the project, employer, or tool the note names.
- honest_approach is an instruction to him, using "you", in 1 or 2 sentences. Name the project to lean on.
- Only count work the notes say already happened: a shipped project, a tool in use, or a job duty. A chat that asks to build something is not experience. Scraped job listings and award-sponsor names are not his experience.
- A vague note (dabbling, interested, learning) is not an implementation. Do not upgrade it.
- If a previous answer covers the same fact, reuse that substance.
- If the notes do not show the work, return an empty string. Do not write "no evidence" or "the gap stands".
- Replace honest_approach only when the current one is conditional or unnamed (if any, otherwise, no named implementation) AND the notes name a specific project. Otherwise return an empty honest_approach.
- Never invent a tool, employer, degree, certification, or year count.
- Never use em dashes or en dashes.
- JSON only. No markdown fences.`;

function usableBrainText(text: string, max: number): string {
  const cleaned = text
    .replace(/\s*[—–―−]\s*/g, ', ')
    .replace(/\s--\s/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 12) return '';
  if (/^(n\/?a|none|no|unknown|not found|no evidence|gap stands)\b/i.test(cleaned)) return '';
  if (/notes do not|no named|cannot find|can't find|do not show|does not show|not mentioned|no mention|gap stands/i.test(cleaned)) {
    return '';
  }
  return cleaned.slice(0, max);
}

/** Fill leftover ATS questions and rewrite vague blocker approaches from Second Brain notes. */
export async function resolveFollowUpsFromBrain(input: {
  notes: string;
  questions: Array<{ id: string; question: string; related_requirement: string; context?: string }>;
  blockers: Array<{ id: string; requirement: string; reason: string; honest_approach: string }>;
  priorAnswers: Array<{ question?: string; related_requirement?: string; answer: string }>;
}): Promise<{
  answers: Array<{ id: string; answer: string }>;
  approaches: Array<{ id: string; honest_approach: string }>;
}> {
  const empty = { answers: [], approaches: [] };
  if (!input.notes.trim()) return empty;
  if (!input.questions.length && !input.blockers.length) return empty;

  const user = JSON.stringify({
    notes: input.notes.slice(0, 14000),
    prior_answers: input.priorAnswers.slice(0, 16).map((item) => ({
      question: item.question ?? '',
      related_requirement: item.related_requirement ?? '',
      answer: item.answer.slice(0, 400),
    })),
    questions: input.questions.slice(0, 6),
    blockers: input.blockers.slice(0, 6),
    output_schema: {
      answers: [{ id: 'question id', answer: 'first person, or empty string' }],
      approaches: [{ id: 'blocker id', honest_approach: 'instruction using you, or empty string' }],
    },
  });

  const runtime = getClientRuntime();
  const raw = await claudeText(
    BRAIN_RESOLVE_SYSTEM,
    `Resolve these follow-ups from the notes. Return JSON only.\n\n${user}`,
    1800,
    runtime.interviewModel
  );
  if (!raw) return empty;

  let parsed: {
    answers?: Array<{ id?: string; answer?: string }>;
    approaches?: Array<{ id?: string; honest_approach?: string }>;
  };
  try {
    parsed = parseJsonResponse(raw);
  } catch {
    return empty;
  }

  const questionIds = new Set(input.questions.map((item) => item.id));
  const blockerIds = new Set(input.blockers.map((item) => item.id));
  return {
    answers: (parsed.answers ?? [])
      .map((item) => ({
        id: String(item.id ?? '').trim(),
        answer: usableBrainText(String(item.answer ?? ''), 600),
      }))
      .filter((item) => questionIds.has(item.id) && item.answer),
    approaches: (parsed.approaches ?? [])
      .map((item) => ({
        id: String(item.id ?? '').trim(),
        honest_approach: usableBrainText(String(item.honest_approach ?? ''), 420),
      }))
      .filter(
        (item) =>
          blockerIds.has(item.id) &&
          item.honest_approach &&
          !/\bif any\b|\botherwise\b|\bgap stands\b|\bno named\b/i.test(item.honest_approach)
      )
  };
}

/** One-shot: apply answers/rebuttals + return patched draft and fresh audit. */
export async function applyAtsFeedbackToResume(
  draft: ResumeDraft,
  resumeText: string,
  job: { title: string; company: string | null; description: string },
  answers: TailorAnswer[],
  rebuttals: Array<{
    target_id: string;
    kind: 'finding' | 'blocker';
    rebuttal: string;
    label?: string;
  }>,
  priorAudit: AtsAudit
): Promise<{ output_text: string; audit: AtsAudit }> {
  const user = [
    `Job title: ${job.title}`,
    `Company: ${job.company ?? 'Unknown'}`,
    '',
    resumeEmphasisRules(job),
    '',
    'Job description:',
    job.description.slice(0, 8000),
    '',
    'Master resume (source of truth):',
    resumeText.slice(0, 8000),
    '',
    'Current tailored draft:',
    JSON.stringify({
      profile: draft.profile,
      experience: draft.experience,
      projects: draft.projects,
      skills: draft.skills,
    }),
    '',
    'Prior ATS audit (for context):',
    JSON.stringify({
      score: priorAudit.score,
      ceiling: priorAudit.ceiling,
      findings: priorAudit.findings,
      soft_blockers: priorAudit.soft_blockers,
      path_to_target: priorAudit.path_to_target,
    }),
    '',
    'USE these approaches and fixes. The candidate left them blank, so write the resume this way:',
    JSON.stringify({
      approaches: priorAudit.soft_blockers
        .filter(
          (b) =>
            !rebuttals.some(
              (r) => r.kind === 'blocker' && r.target_id === (b.id || b.requirement)
            )
        )
        .map((b) => ({
          requirement: b.requirement,
          approach: b.honest_approach,
        })),
      fixes: priorAudit.findings
        .filter(
          (f) =>
            !rebuttals.some(
              (r) => r.kind === 'finding' && r.target_id === (f.id || f.issue)
            )
        )
        .map((f) => ({ issue: f.issue, fix: f.fix })),
    }),
    '',
    'IGNORE the approach on these items only. Use the candidate\'s words instead:',
    JSON.stringify(
      rebuttals.map((r) => ({
        kind: r.kind,
        target: r.label || r.target_id,
        rebuttal: r.rebuttal,
      }))
    ),
    '',
    'Question answers (a blank answer does not confirm the skill):',
    JSON.stringify(answers),
    '',
    'Return JSON with this shape:',
    JSON.stringify({
      score: 92,
      ceiling: 92,
      ceiling_reasons: ['…'],
      path_to_target: 'Only remaining honest gaps that cannot be patched from known facts…',
      evidence_notes: '…',
      findings: [],
      soft_blockers: [],
      auto_patch_notes: ['Incorporated rebuttal about X into Channel Rep bullet 3'],
      questions: [],
      patched_draft: {
        profile: draft.profile,
        experience: draft.experience,
        projects: draft.projects,
        skills: draft.skills,
      },
    }),
  ].join('\n');

  const raw = await claudeText(
    ATS_APPLY_SYSTEM,
    `Rewrite the draft using each blank item's approach or fix. Ignore an approach only where the candidate wrote a rebuttal for that item. Do not invent unconfirmed experience. Push to the honest ceiling (score must equal ceiling) and re-score. Return JSON only.\n\n${user}`,
    10000
  );
  if (!raw) throw new Error('Empty ATS apply response');

  const parsed = parseJsonResponse<{
    score?: number;
    score_before_patches?: number;
    ceiling?: number;
    ceiling_reasons?: string[];
    path_to_target?: string;
    evidence_notes?: string;
    findings?: Array<Partial<AtsFinding> & { id?: string }>;
    soft_blockers?: AtsSoftBlocker[];
    auto_patch_notes?: string[];
    questions?: TailorQuestion[];
    patched_draft?: {
      profile?: string;
      experience?: ResumeDraft['experience'];
      projects?: ResumeDraft['projects'];
      skills?: ResumeDraft['skills'];
    } | null;
  }>(raw);

  const patched = applyPatchedSections(draft, parsed.patched_draft) ?? draft;
  let fitted = await tightenResumeBullets(patched, resumeText, job);
  const layout = measureResumeDraft(fitted);
  if (!layout.fits) fitted = fitResumeToPage(fitted).draft;

  const audit = normalizeAtsAuditFields(
    parsed,
    resumeText,
    {
      answers,
      rebuttals: rebuttals.map((r) => ({
        target_id: r.target_id,
        kind: r.kind,
        rebuttal: r.rebuttal,
      })),
    },
    job
  );

  return {
    output_text: serializeResumeOutput({
      version: 1,
      draft: fitted,
      keywordAlignment: [],
    }),
    audit,
  };
}

function bulletWrapsPastTwoLines(text: string): boolean {
  try {
    return wrapBulletText(text).length > 2;
  } catch {
    return text.trim().length > 190;
  }
}

function draftNeedsBulletTighten(draft: ResumeDraft): boolean {
  if (draftNeedsCopyTighten(draft)) return true;
  for (const job of draft.experience) {
    for (const role of job.roles) {
      if (role.bullets.some((bullet) => bulletWrapsPastTwoLines(bullet.text))) return true;
    }
  }
  return draft.projects.some((project) =>
    project.bullets.some((bullet) => bulletWrapsPastTwoLines(bullet.text))
  );
}

function stuffedCopyScore(draft: ResumeDraft): number {
  return (
    countStuffedBullets(draft) +
    countAiBullets(draft) +
    countBlandBullets(draft) +
    (resumeProfileLooksStuffed(draft.profile) ? 1 : 0)
  );
}

const TIGHTEN_BULLETS_SYSTEM = `You rewrite resume bullets so a hiring manager can skim them. Output JSON only.

${PUNCTUATION_RULE}

${RESUME_LANGUAGE_RULE}

${RESUME_BULLET_RULE}

${RESUME_VOICE_RULE}

Rules:
- Keep the same employers, titles, dates, projects, and facts. Do not invent metrics, tools, or jobs.
- Rewrite stuffed, listed, AI-sounding, or 3-line bullets into one-idea lines. Split a run-on list into separate bullets when the extra facts still matter.
- If a bullet is too thin, restore the who, why, or distinctive fact from the master resume. Do not pad it with filler.
- A finished bullet has fewer than two commas. No colon. No three-item series.
- Keep real metrics that are already in the draft or master resume.
- Put leftover real tools in Skills instead of chaining them in a bullet.
- Keep applicable job-description terms that already map to real work. Drop tools and duties the master resume, notes, or Q&A do not support.
- Keep good wording from the current draft when it already names the work. Rewrite only stuffed, bland, or empty-filler lines.
- Profile stays 2-3 sentences. Do not dump the stack or a department list into the profile.
- Skills stay two groups of real tools and applicable methods. Drop fluff labels that are not tools.
- Return the full draft JSON: profile, experience, projects, skills. No header, no education, no markdown fences.`;

async function tightenResumeBullets(
  draft: ResumeDraft,
  resumeText: string,
  job: { title: string; company: string | null; description: string }
): Promise<ResumeDraft> {
  if (!draftNeedsBulletTighten(draft)) {
    return draft;
  }

  let best = draft;
  let bestScore = stuffedCopyScore(draft);

  for (let attempt = 0; attempt < 2; attempt++) {
    const user = [
      'Rewrite this tailored resume so every bullet is one direct idea and at most two wrapped lines.',
      'No comma lists. No colons. Split a packed sentence into separate bullets when both facts still matter. Put leftover tools in Skills.',
      'Cut empty ATS filler. Keep a distinctive fact in each bullet so the page still gets attention.',
      'Keep applicable job-description terms that map to real work. Do not invent tools or duties missing from the master resume.',
      'Keep good wording already on this draft when it is clear and specific.',
      'Keep at least 6 Kennametal bullets. Do not move weight from Professional Experience onto projects.',
      resumeEmphasisRules(job),
      `Job title: ${job.title}`,
      `Company: ${job.company ?? 'Unknown'}`,
      '',
      'Job description:',
      job.description.slice(0, 6000),
      '',
      'Master resume (source of truth; do not invent beyond this):',
      resumeText.slice(0, 8000),
      '',
      'Current draft JSON:',
      JSON.stringify({
        profile: best.profile,
        experience: best.experience,
        projects: best.projects,
        skills: best.skills,
      }),
      '',
      'Return the full rewritten draft JSON only.',
    ].join('\n');

    try {
      const text = await claudeText(TIGHTEN_BULLETS_SYSTEM, user, 8000);
      const parsed = parseJsonResponse<{
        profile?: string;
        experience?: ResumeDraft['experience'];
        projects?: ResumeDraft['projects'];
        skills?: ResumeDraft['skills'];
      }>(text);
      const next = capSkillGroupsToLines(
        applyLockedStructure(
          {
            header: draft.header,
            education: draft.education,
            profile: parsed.profile ?? best.profile,
            experience: parsed.experience ?? best.experience,
            projects: parsed.projects ?? best.projects,
            skills: parsed.skills ?? best.skills,
          },
          currentIdentity()
        )
      );
      const nextScore = stuffedCopyScore(next);
      if (nextScore < bestScore || (nextScore === bestScore && !draftNeedsBulletTighten(next))) {
        best = next;
        bestScore = nextScore;
      }
      if (!draftNeedsBulletTighten(next)) return next;
    } catch {
      break;
    }
  }

  return best;
}

export function resumeNeedsPageFill(draft: ResumeDraft, pageLength: 'one' | 'two'): boolean {
  if (pageLength !== 'one') return false;
  const layout = measureResumeDraft(draft);
  return layout.fits && layout.slackPt > FILL_IF_SLACK_PT;
}

/** One densify pass. Returns the original draft when the page is already full or the pass adds no bullets. */
export async function fillResumeDraftOnce(
  draft: ResumeDraft,
  resumeText: string,
  job: { title: string; company: string | null; description: string }
): Promise<{ draft: ResumeDraft; filled: boolean }> {
  const layout = measureResumeDraft(draft);
  if (!layout.fits || layout.slackPt <= FILL_IF_SLACK_PT) {
    return { draft, filled: false };
  }
  const extraBullets = Math.max(1, Math.min(2, Math.round(layout.slackPt / 26)));
  const before = countResumeBullets(draft);
  let next = capSkillGroupsToLines(await expandResumeDraft(draft, resumeText, job, extraBullets));
  next = await tightenResumeBullets(next, resumeText, job);
  if (!measureResumeDraft(next).fits) next = fitResumeToPage(next).draft;
  const filled = countResumeBullets(next) > before;
  return { draft: filled ? next : draft, filled };
}

async function expandResumeDraft(
  draft: ResumeDraft,
  resumeText: string,
  job: { title: string; company: string | null; description: string },
  extraBullets: number
): Promise<ResumeDraft> {
  const user = [
    `Add ${extraBullets} NEW short bullet${extraBullets === 1 ? '' : 's'} (one idea, 1-2 wrapped lines each) so the page is full.`,
    'Keep every existing bullet. New bullets should prove depth for this job with one method, tool in context, stakeholder, or scale fact from the master resume. Keep the mixed resume voice. Do not write a stack list or a bland status line.',
    'If Professional Experience has fewer than 6 bullets, add Kennametal bullets first.',
    resumeEmphasisRules(job),
    `Job title: ${job.title}`,
    `Company: ${job.company ?? 'Unknown'}`,
    '',
    'Job description:',
    job.description.slice(0, 6000),
    '',
    'Master resume (source library; curate, do not invent):',
    resumeText.slice(0, 8000),
    '',
    'Current draft JSON:',
    JSON.stringify(draft),
    '',
    'Return the full denser draft JSON only.',
  ].join('\n');

  try {
    const text = await claudeText(fillSystemPrompt(job), user, 8000);
    const parsed = parseJsonResponse<{
      header?: ResumeDraft['header'];
      education?: ResumeDraft['education'];
      profile?: string;
      experience?: ResumeDraft['experience'];
      projects?: ResumeDraft['projects'];
      skills?: ResumeDraft['skills'];
    }>(text);
    return capSkillGroupsToLines(
      applyLockedStructure({
        header: parsed.header ?? draft.header,
        education: parsed.education ?? draft.education,
        profile: parsed.profile ?? draft.profile,
        experience: parsed.experience ?? draft.experience,
        projects: parsed.projects ?? draft.projects,
        skills: parsed.skills ?? draft.skills,
      }, currentIdentity())
    );
  } catch {
    return draft;
  }
}

function compactCoverLetterContext(gap: GapAnalysis) {
  return {
    summary: gap.summary,
    fit_level: gap.fit_level,
    fit_score: gap.fit_score,
    strong_matches: gap.strong_matches.slice(0, 8),
    reframe_angles: gap.partial_matches.slice(0, 6).map((m) => ({
      skill: m.skill,
      angle: m.reframe_suggestion,
    })),
  };
}

export async function generateCoverLetter(
  resumeText: string,
  job: { title: string; company: string | null; description: string },
  gapAnalysis: GapAnalysis,
  answers: TailorAnswer[],
  options: CoverLetterOptions = {}
): Promise<string> {
  const revising = !!(options.revisionNotes?.trim() && options.previousBody?.trim());
  const user = [
    `Job title: ${job.title}`,
    `Company: ${job.company ?? 'Unknown'}`,
    '',
    'Job description:',
    job.description.slice(0, 8000),
    '',
    'Candidate resume (source of truth for experience — do not copy the header into the letter):',
    resumeText.slice(0, 8000),
    '',
    'Strengths and reframe angles (use for confident positioning — do NOT mention gaps or missing skills):',
    JSON.stringify(compactCoverLetterContext(gapAnalysis)),
    '',
    'Candidate Q&A (authoritative — do not go beyond these confirmations):',
    JSON.stringify(answers.slice(0, 12)),
    '',
    'Candidate profile notes:',
    currentIdentity()?.contextNotes.trim() || '(none)',
    '',
    'Additional context from the candidate:',
    options.extraContext?.trim() || '(none provided)',
    '',
    ...(revising
      ? [
          'Current cover letter draft:',
          options.previousBody!.trim().slice(0, 6000),
          '',
          'Revision notes from the candidate:',
          options.revisionNotes!.trim().slice(0, 1500),
          '',
        ]
      : []),
    `Today's date is ${coverLetterDate()}. Never write a date line or a different current year.`,
    revising
      ? 'Revise the letter per the notes. Start at the company name or salutation. No letterhead, no date.'
      : 'Write the letter body now. Start at the company name or salutation. No letterhead, no date. Confident tone throughout — no disclaimers about missing skills.',
  ].join('\n');

  const text = await claudeText(
    revising ? coverLetterSystemPrompt(true) : coverLetterSystemPrompt(false),
    user,
    4096
  );
  if (!text) throw new Error('Empty cover letter response from AI');
  return normalizeCoverLetterBody(text, currentIdentity()?.displayName);
}

const INTERVIEW_PREP_SYSTEM = `You are an expert interview coach helping a candidate prepare for a specific job interview.

Generate realistic interview questions they are likely to face for THIS role, paired with personalized answer guidance.

Rules:
- Speak directly TO the candidate using "you" and "your" — never third person.
- NEVER invent employers, projects, degrees, or skills not supported by the resume or prior answers.
- Ground sample answers in their actual background, including known_project_details and profile notes. When evidence is thin, suggest honest framing (transferable skills, learning plans) — do not fabricate.
- Include a mix: behavioral (STAR-style), role-specific, technical or skills-based (appropriate to the job), and situational.
- For each question, call out a strength to highlight when relevant, or a weakness/gap to address carefully when relevant.
- sample_answer should be 3–6 sentences — a concrete talking track, not bullet fragments.
- framing_tips: how to structure the answer (e.g. STAR, lead with outcome, acknowledge gap then pivot).
- Generate 6–8 questions total.
- Respond with a single JSON object only — no markdown fences.`;

export async function generateInterviewQuestions(
  context: InterviewPrepContext
): Promise<InterviewPrepResult> {
  const priorAnswers = (context.priorAnswers ?? []).slice(0, 12).map((a) => ({
    question: a.question ?? a.question_id,
    answer: a.answer.slice(0, 500),
    related_requirement: a.related_requirement ?? '',
  }));

  const userPrompt = JSON.stringify({
    job: {
      title: context.job.title,
      company: context.job.company,
      description: context.job.description.slice(0, 6000),
    },
    resume: context.resumeText.slice(0, 6000),
    gap_analysis: context.gapAnalysis ? compactGapAnalysis(context.gapAnalysis) : null,
    prior_answers: priorAnswers.length ? priorAnswers : null,
    extra_context: context.extraContext?.trim().slice(0, 1500) || null,
    project_grounding: projectGrounding(),
    output_schema: {
      overview: '2-3 sentences on interview focus areas for this role, speaking to the reader as "you"',
      questions: [
        {
          id: 'iq1',
          question: 'string',
          category: 'behavioral | technical | role_specific | situational',
          why_they_ask: 'string (use "you")',
          framing_tips: 'string (use "you")',
          sample_answer: 'string — first person implied, grounded in their background',
          strength_to_highlight: 'optional string',
          weakness_to_address: 'optional string',
        },
      ],
    },
  });

  const raw = await claudeText(
    INTERVIEW_PREP_SYSTEM,
    `Generate interview prep for this candidate and role. Return JSON with overview and 6–8 questions.\n\n${userPrompt}`,
    6000,
    getClientRuntime().interviewModel
  );

  const parsed = parseJsonResponse<InterviewPrepResult>(raw);

  return {
    overview: directVoice(parsed.overview ?? '', context.resumeText),
    questions: (parsed.questions ?? []).slice(0, 8).map((q, i) => ({
      ...q,
      id: q.id || `iq${i + 1}`,
      question: directVoice(q.question, context.resumeText),
      why_they_ask: directVoice(q.why_they_ask, context.resumeText),
      framing_tips: directVoice(q.framing_tips, context.resumeText),
      sample_answer: directVoice(q.sample_answer, context.resumeText),
      strength_to_highlight: q.strength_to_highlight
        ? directVoice(q.strength_to_highlight, context.resumeText)
        : undefined,
      weakness_to_address: q.weakness_to_address
        ? directVoice(q.weakness_to_address, context.resumeText)
        : undefined,
    })),
  };
}

const INTERVIEW_ANSWER_SYSTEM = `You are an expert interview coach. The candidate pasted a question they were actually asked (or expect to be asked). Draft a spoken answer grounded ONLY in their resume, prior Q&A from resume tailoring, extra context they provided, and this job.

Rules:
- talking_track: first person as the candidate ("I", "my") — 4–8 conversational sentences they can say out loud. Use STAR (situation, task, action, result) when it fits. Include concrete names, metrics, and outcomes from the resume, Q&A, and known_project_details.
- framing: 1–3 sentences coaching THEM with "you" on how to structure and land the answer.
- evidence: 2–5 short phrases naming the resume / Q&A facts you used. If you used none, say so.
- watch_outs: optional. What to avoid (claiming a skill they don't have, rambling, underselling). Use "you".
- NEVER invent employers, titles, dates, projects, metrics, degrees, or skills.
- If they lack a direct example, give an honest adjacent story and a brief learning/pivot line — do not fabricate.
- Respond with a single JSON object only — no markdown fences.`;

export type InterviewAnswerRevision = {
  previous: InterviewQuestionAnswerResult;
  notes: string;
};

export type FollowUpContactRole = 'hiring_manager' | 'recruiter' | 'team_lead' | 'other';

export type FollowUpContactChannel = 'linkedin' | 'email' | 'other';

export type FollowUpContact = {
  id?: string;
  name: string;
  title: string;
  linkedin_url?: string;
  email?: string;
  email_confidence?: 'high' | 'medium' | 'low';
  email_pattern_note?: string;
  role_type: FollowUpContactRole;
  rationale: string;
  confidence: 'high' | 'medium' | 'low';
  company_evidence?: string;
  followed_up_at?: string;
  follow_up_channel?: FollowUpContactChannel;
  follow_up_notes?: string;
  connection_note?: string;
  follow_up_message?: string;
  source?: 'search' | 'manual';
};

export type FollowUpContactsResult = {
  overview: string;
  contacts: FollowUpContact[];
  connection_note: string;
  follow_up_message: string;
  company_email_domain?: string;
  email_pattern?: string;
};

export type FollowUpContactsContext = {
  resumeText: string;
  job: { title: string; company: string | null; description: string; url?: string | null };
  gapAnalysis?: GapAnalysis | null;
  searchResultsText: string;
  guessedEmailDomain?: string | null;
  /** primary = recruiters/hiring managers; adjacent = verified teammates in related roles */
  searchMode?: 'primary' | 'adjacent';
  excludeNames?: string[];
};

export type DraftFollowUpContactContext = {
  resumeText: string;
  job: { title: string; company: string | null; description: string; url?: string | null };
  gapAnalysis?: GapAnalysis | null;
  contact: FollowUpContact;
  extraContext?: string;
  revisionNotes?: string;
  currentDraft?: {
    connection_note?: string;
    follow_up_message?: string;
  };
};

const INTERVIEW_ANSWER_REVISE_SYSTEM = `You are an expert interview coach. The candidate already likes a drafted spoken answer and asked for a light edit.

Rules:
- Keep the same story, structure, length, and most of the wording.
- Apply ONLY the requested tweaks. Do not rewrite from scratch. Do not swap in a different example unless they asked.
- talking_track stays first person ("I", "my") and ready to say out loud.
- framing and watch_outs still coach THEM with "you".
- evidence should still name the resume / Q&A facts used.
- NEVER invent employers, titles, dates, projects, metrics, degrees, or skills.
- If a tweak would require invented experience, keep the original wording for that part and mention the limit in watch_outs.
- Respond with a single JSON object only — no markdown fences.`;

export async function answerInterviewQuestion(
  context: InterviewPrepContext,
  question: string,
  revision?: InterviewAnswerRevision
): Promise<InterviewQuestionAnswerResult> {
  const priorAnswers = (context.priorAnswers ?? []).slice(0, 16).map((a) => ({
    question: a.question ?? a.question_id,
    answer: a.answer.slice(0, 600),
    related_requirement: a.related_requirement ?? '',
  }));

  const userPrompt = JSON.stringify({
    interviewer_question: question.slice(0, 2000),
    revision_notes: revision?.notes.slice(0, 1500) || null,
    current_draft: revision
      ? {
          talking_track: revision.previous.talking_track.slice(0, 4000),
          framing: revision.previous.framing.slice(0, 1500),
          evidence: revision.previous.evidence.slice(0, 6),
          watch_outs: revision.previous.watch_outs?.slice(0, 1500) || null,
        }
      : null,
    job: {
      title: context.job.title,
      company: context.job.company,
      description: context.job.description.slice(0, 6000),
    },
    resume: context.resumeText.slice(0, 8000),
    gap_analysis: context.gapAnalysis ? compactGapAnalysis(context.gapAnalysis) : null,
    prior_answers: priorAnswers.length ? priorAnswers : null,
    extra_context: context.extraContext?.trim().slice(0, 1500) || null,
    project_grounding: projectGrounding(),
    output_schema: {
      talking_track: 'string — first person spoken answer',
      framing: 'string — coaching in "you"',
      evidence: ['string — fact used from resume or Q&A'],
      watch_outs: 'optional string — coaching in "you"',
    },
  });

  const raw = await claudeText(
    revision ? INTERVIEW_ANSWER_REVISE_SYSTEM : INTERVIEW_ANSWER_SYSTEM,
    revision
      ? `Revise this interview answer using only the candidate's notes. Keep it close to the current draft. Return JSON only.\n\n${userPrompt}`
      : `Draft an answer to this interviewer question. Return JSON only.\n\n${userPrompt}`,
    2500,
    getClientRuntime().interviewModel
  );

  const parsed = parseJsonResponse<InterviewQuestionAnswerResult>(raw);
  const evidence = Array.isArray(parsed.evidence)
    ? parsed.evidence.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 6)
    : [];

  return {
    talking_track: (parsed.talking_track ?? '').trim(),
    framing: directVoice(parsed.framing ?? '', context.resumeText),
    evidence,
    watch_outs: parsed.watch_outs
      ? directVoice(parsed.watch_outs, context.resumeText)
      : undefined,
  };
}

const FOLLOW_UP_CONTACTS_SYSTEM = `You are a job-search strategist helping a candidate follow up after applying.

Given a job posting, the candidate's resume, and web search results, recommend specific people to reach out to on LinkedIn or email.

Rules:
- Pick REAL people whose names appear in the search results. Do NOT invent names.
- Prefer recruiters and hiring managers in the relevant team; include team leads when they clearly match the role.
- Deprioritize C-suite unless they directly own the function for this role.
- Skip people who clearly left the company or are unrelated to the posting.
- linkedin_url: use a URL from search results when available (linkedin.com/in/...). Omit if unsure.
- company_evidence: short quote from search results showing they work at the company (max ~200 chars).
- rationale: 2–3 sentences on why contact this person. Coach the candidate with "you".
- confidence: high if title/department match is exact; medium if plausible; low if uncertain.
- company_email_domain / email_pattern: only if clearly supported by search results; otherwise omit.
- Global connection_note and follow_up_message are optional templates — per-contact copy is drafted separately.
- overview: 1–2 sentences on overall outreach strategy.
- Respond with a single JSON object only — no markdown fences.`;

const DRAFT_FOLLOW_UP_CONTACT_SYSTEM = `You are a job-search coach drafting LinkedIn outreach for ONE specific contact.

Rules:
- connection_note: under 300 characters for a LinkedIn connection request. First person, specific to the role and this person.
- follow_up_message: 3–6 sentences for InMail or email if already connected. Reference the role and one real strength from the resume.
- Address the contact by first name when natural.
- NEVER invent employers, projects, or credentials.
- If revision_notes are provided, lightly edit the current draft — do not rewrite from scratch.
- Respond with a single JSON object only — no markdown fences.`;

function normalizeFollowUpRole(value: unknown): FollowUpContactRole {
  const roles = new Set<FollowUpContactRole>(['hiring_manager', 'recruiter', 'team_lead', 'other']);
  return roles.has(value as FollowUpContactRole) ? (value as FollowUpContactRole) : 'other';
}

function normalizeFollowUpConfidence(value: unknown): FollowUpContact['confidence'] {
  const levels = new Set(['high', 'medium', 'low']);
  return levels.has(String(value)) ? (value as FollowUpContact['confidence']) : 'medium';
}

function normalizeFollowUpContacts(
  contacts: FollowUpContact[] | undefined,
  resumeText: string
): FollowUpContact[] {
  return (contacts ?? [])
    .slice(0, 10)
    .map((c) => ({
      name: (c.name ?? '').trim(),
      title: (c.title ?? '').trim(),
      linkedin_url: c.linkedin_url?.trim() || undefined,
      email: c.email?.trim() || undefined,
      role_type: normalizeFollowUpRole(c.role_type),
      rationale: directVoice(c.rationale ?? '', resumeText),
      confidence: normalizeFollowUpConfidence(c.confidence),
      company_evidence: c.company_evidence?.trim().slice(0, 220) || undefined,
      source: 'search' as const,
    }))
    .filter((c) => c.name.length > 1 && c.title.length > 0);
}

export async function generateFollowUpContacts(
  context: FollowUpContactsContext
): Promise<FollowUpContactsResult> {
  const mode = context.searchMode ?? 'primary';
  const exclude = (context.excludeNames ?? []).map((n) => n.trim()).filter(Boolean);

  const userPrompt = JSON.stringify({
    search_mode: mode,
    exclude_names: exclude.length ? exclude : null,
    guessed_email_domain: context.guessedEmailDomain ?? null,
    job: {
      title: context.job.title,
      company: context.job.company,
      url: context.job.url ?? null,
      description: context.job.description.slice(0, 6000),
    },
    resume: context.resumeText.slice(0, 4000),
    gap_analysis: context.gapAnalysis ? compactGapAnalysis(context.gapAnalysis) : null,
    web_search_results: context.searchResultsText.slice(0, 12000),
    output_schema: {
      overview: 'string — outreach strategy, use "you"',
      contacts: [
        {
          name: 'string',
          title: 'string',
          linkedin_url: 'optional string',
          email: 'optional string — only if clearly in search results',
          role_type: 'hiring_manager | recruiter | team_lead | other',
          rationale: 'string',
          confidence: 'high | medium | low',
          company_evidence: 'optional string',
        },
      ],
      connection_note: 'optional string — global template under 300 chars',
      follow_up_message: 'optional string — global template',
      company_email_domain: 'optional string like company.com',
      email_pattern: 'optional string like first.last@company.com',
    },
  });

  const modeHint =
    mode === 'adjacent'
      ? 'Find additional teammates in adjacent roles who still work at the company. Skip people already listed in exclude_names.'
      : 'Prioritize recruiters and hiring managers for this exact role. Recommend up to 8 contacts when search results support them.';

  const raw = await claudeText(
    FOLLOW_UP_CONTACTS_SYSTEM,
    `${modeHint} Return JSON only.\n\n${userPrompt}`,
    4000,
    getClientRuntime().interviewModel
  );

  const parsed = parseJsonResponse<FollowUpContactsResult>(raw);
  const contacts = normalizeFollowUpContacts(parsed.contacts, context.resumeText);

  return {
    overview: directVoice(parsed.overview ?? '', context.resumeText),
    contacts,
    connection_note: (parsed.connection_note ?? '').trim().slice(0, 300),
    follow_up_message: (parsed.follow_up_message ?? '').trim(),
    company_email_domain:
      parsed.company_email_domain?.trim() || context.guessedEmailDomain?.trim() || undefined,
    email_pattern: parsed.email_pattern?.trim() || undefined,
  };
}

export async function draftFollowUpContactMessage(
  context: DraftFollowUpContactContext
): Promise<{ connection_note: string; follow_up_message: string }> {
  const firstName = context.contact.name.split(/\s+/)[0] ?? 'there';
  const userPrompt = JSON.stringify({
    contact: {
      name: context.contact.name,
      title: context.contact.title,
      role_type: context.contact.role_type,
      linkedin_url: context.contact.linkedin_url ?? null,
      email: context.contact.email ?? null,
      rationale: context.contact.rationale,
    },
    job: {
      title: context.job.title,
      company: context.job.company,
      description: context.job.description.slice(0, 4000),
    },
    resume: context.resumeText.slice(0, 4000),
    gap_analysis: context.gapAnalysis ? compactGapAnalysis(context.gapAnalysis) : null,
    extra_context: context.extraContext?.trim().slice(0, 1500) || null,
    revision_notes: context.revisionNotes?.trim().slice(0, 1500) || null,
    current_draft: context.currentDraft ?? null,
    output_schema: {
      connection_note: `string — under 300 chars, first person, address ${firstName} naturally`,
      follow_up_message: 'string — 3–6 sentences, first person',
    },
  });

  const raw = await claudeText(
    DRAFT_FOLLOW_UP_CONTACT_SYSTEM,
    context.revisionNotes
      ? `Revise the outreach draft for this contact. Return JSON only.\n\n${userPrompt}`
      : `Draft outreach for this contact. Return JSON only.\n\n${userPrompt}`,
    2000,
    getClientRuntime().interviewModel
  );

  const parsed = parseJsonResponse<{ connection_note?: string; follow_up_message?: string }>(raw);
  return {
    connection_note: (parsed.connection_note ?? '').trim().slice(0, 300),
    follow_up_message: (parsed.follow_up_message ?? '').trim(),
  };
}
