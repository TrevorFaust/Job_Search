'use server';

import { completeLlmText, defaultModelFor, type LlmProvider } from './llm-runtime';
import { getJobById } from './resume-queries';
import { polishResumeCopy, RESUME_VOICE_RULE } from './resume-copy';
import { resumeEmphasisRules } from './resume-emphasis';
import type { ResumeDraft, ResumeJob, ResumeProject, ResumeSkillGroup } from './resume-template';

export type GuestTailorResult = {
  draft: ResumeDraft;
  coverLetter: string;
};

function cleanKey(value: string) {
  return value.trim();
}

function rejectOwnerKey(apiKey: string) {
  const owned = [process.env.ANTHROPIC_API_KEY, process.env.OPENAI_API_KEY].filter(
    (key): key is string => !!key && key.trim().length > 0
  );
  if (owned.includes(apiKey)) {
    throw new Error('Use your own API key. It is only used for this page and is not saved.');
  }
}

function parseModelJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fenced?.[1] ?? text).trim();
  return JSON.parse(raw) as unknown;
}

function asBullets(value: unknown): { text: string }[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === 'string') return { text: polishResumeCopy(item.trim()) };
      if (item && typeof item === 'object' && 'text' in item && typeof item.text === 'string') {
        return { text: polishResumeCopy(item.text.trim()) };
      }
      return null;
    })
    .filter((item): item is { text: string } => !!item && item.text.length > 0);
}

function asJobs(value: unknown): ResumeJob[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    const company = typeof row.company === 'string' ? row.company.trim() : '';
    if (!company) return [];
    const roles = Array.isArray(row.roles)
      ? row.roles.flatMap((role) => {
          if (!role || typeof role !== 'object') return [];
          const roleRow = role as Record<string, unknown>;
          const title = typeof roleRow.title === 'string' ? roleRow.title.trim() : '';
          const bullets = asBullets(roleRow.bullets);
          if (!title || !bullets.length) return [];
          return [{ title, bullets }];
        })
      : [];
    if (!roles.length) return [];
    return [
      {
        company,
        locationDates: typeof row.locationDates === 'string' ? row.locationDates : '',
        roles,
      },
    ];
  });
}

function asProjects(value: unknown): ResumeProject[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const bullets = asBullets(row.bullets);
    if (!title || !bullets.length) return [];
    return [{ title, bullets }];
  });
}

function asSkills(value: unknown): ResumeSkillGroup[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    const heading = typeof row.heading === 'string' ? row.heading.trim() : '';
    const items = Array.isArray(row.items)
      ? row.items.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      : [];
    if (!heading || !items.length) return [];
    return [{ heading, items: items.map((entry) => entry.trim()) }];
  });
}

function asDraft(value: unknown): ResumeDraft {
  if (!value || typeof value !== 'object') throw new Error('The model did not return a resume.');
  const row = value as Record<string, unknown>;
  const profile = typeof row.profile === 'string' ? row.profile.trim() : '';
  const experience = asJobs(row.experience);
  if (!profile || !experience.length) throw new Error('The draft was missing a profile or experience.');
  const header =
    row.header && typeof row.header === 'object'
      ? {
          name: typeof (row.header as Record<string, unknown>).name === 'string' ? String((row.header as Record<string, unknown>).name) : '',
          location:
            typeof (row.header as Record<string, unknown>).location === 'string'
              ? String((row.header as Record<string, unknown>).location)
              : '',
          contact:
            typeof (row.header as Record<string, unknown>).contact === 'string'
              ? String((row.header as Record<string, unknown>).contact)
              : '',
        }
      : undefined;
  return {
    header,
    profile,
    experience,
    projects: asProjects(row.projects),
    skills: asSkills(row.skills),
    projectsSectionTitle: 'PROJECTS',
  };
}

export async function guestTailorResume(input: {
  jobId: number;
  resumeText: string;
  descriptionText?: string;
  provider: LlmProvider;
  apiKey: string;
}): Promise<GuestTailorResult> {
  const resumeText = input.resumeText.trim();
  const apiKey = cleanKey(input.apiKey);
  if (resumeText.length < 80) throw new Error('Paste your resume first.');
  if (resumeText.length > 20000) throw new Error('That resume is too long to tailor on this page.');
  if (input.provider !== 'anthropic' && input.provider !== 'openai') throw new Error('Choose a provider.');
  if (apiKey.length < 20) throw new Error('Paste your API key. It stays on this page and is not saved.');
  rejectOwnerKey(apiKey);

  const job = await getJobById(input.jobId);
  if (!job) throw new Error('Job not found.');
  const pasted = input.descriptionText?.trim() ?? '';
  const description = (job.description && job.description.trim().length >= 80 ? job.description : pasted).trim();
  if (description.length < 80) throw new Error('Paste the job description so the resume has something to tailor to.');

  const runtime = {
    provider: input.provider,
    apiKey,
    model: defaultModelFor(input.provider, 'main'),
    interviewModel: defaultModelFor(input.provider, 'interview'),
    source: 'user' as const,
  };

  const resumeSystem = `You tailor a resume to one job. Use only facts from the pasted resume. Do not invent employers, titles, dates, degrees, tools, or metrics. Write for a hiring manager. Never copy similarity cutoffs, token or ratio scores, cron expressions, table names, or model version IDs such as Claude Sonnet. One action and one object per bullet. Direct and concise. Most bullets fit on one line; two wrapped lines is the max. No comma lists, no three-item series, no colons. Name at most two tools in a bullet and put the rest in Skills. Use a job-posting phrase when it names work that actually happened. Keep good source wording when it already names the work. Rewrite packed source sentences instead of transcribing them. Keep Professional Experience at 6 or more bullets. For CRM or sales titles, lead with work history and keep projects short. For analytics or engineering titles, lead with projects and still keep work history notable.

${RESUME_VOICE_RULE}

Output one JSON object and nothing else.

Shape:
{"header":{"name":"","location":"","contact":""},"profile":"2-3 sentences","experience":[{"company":"","locationDates":", City · Dates","roles":[{"title":"","bullets":[{"text":""}]}]}],"projects":[{"title":"","bullets":[{"text":""}]}],"skills":[{"heading":"","items":[""]}]}`;

  const resumeUser = [
    `Job title: ${job.title}`,
    `Company: ${job.company ?? 'Unknown'}`,
    '',
    'Job description:',
    description.slice(0, 10000),
    '',
    resumeEmphasisRules({ title: job.title, description }),
    '',
    'Resume to tailor:',
    resumeText.slice(0, 12000),
  ].join('\n');

  const resumeRaw = await completeLlmText(runtime, resumeSystem, resumeUser, 8000);
  let draft: ResumeDraft;
  try {
    draft = asDraft(parseModelJson(resumeRaw));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('The ')) throw error;
    throw new Error('Could not read the tailored resume. Try again.');
  }

  const coverSystem =
    'Write a short cover letter from the pasted resume only. Do not invent experience. No subject line. Plain paragraphs.';
  const coverUser = [
    `Role: ${job.title} at ${job.company ?? 'the company'}`,
    '',
    description.slice(0, 6000),
    '',
    resumeText.slice(0, 6000),
  ].join('\n');

  let coverLetter = '';
  try {
    coverLetter = (await completeLlmText(runtime, coverSystem, coverUser, 1200)).trim();
  } catch {
    coverLetter = '';
  }

  return { draft, coverLetter };
}
