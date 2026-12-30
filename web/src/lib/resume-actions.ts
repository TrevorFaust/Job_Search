'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { getSubscriberByToken } from './queries';
import { parseResumeFile } from './resume-parse';
import { extractResumeStructure } from './resume-structure';
import {
  createManualJob,
  getActiveResume,
  getJobById,
  getOrCreateManualTailoringSession,
  setJobDescription,
  getOrCreateTailoringSession,
  getRecentTailoredWording,
  getTailoringSession,
  resolveJobForSession,
  updateSession,
  upsertResume,
  type TailoringSession,
} from './resume-queries';
import {
  buildFullAnswerSet,
  getAnswerBank,
  mergeQuestionsWithBank,
  upsertAnswerBank,
} from './tailor-answer-bank';
import {
  analyzeResumeForJob,
  applyAtsFeedbackToResume,
  auditTailoredResumeForAts,
  fillResumeDraftOnce,
  generateCoverLetter,
  generateTailoredResume,
  resolveFollowUpsFromBrain,
  resumeNeedsPageFill,
  type GapAnalysis,
  type TailorAnswer,
  type TailorQuestion,
} from './llm';
import { formatBrainNotes, recallSecondBrain } from './second-brain';
import {
  atsFollowUpsAlreadyHandled,
  closeAtsFollowUps,
  isAtsAudit,
  preserveClosedAtsFollowUps,
  pruneAcceptedAtsFollowUps,
  type AtsAudit,
  type AtsRebuttal,
} from './ats-audit';
import { normalizeCoverLetterBody } from './cover-letter';
import { descriptionIsThin } from './job-description';
import { withUserAi } from './user-ai';
import {
  ingestLearnedFacts,
  maybeSeedProfileFromResume,
  getOrCreateUserProfile,
  toCandidateIdentity,
} from './user-profile';
import { applyLockedStructure, parseResumeOutput, plainTextToResumeDraft, serializeResumeOutput } from './resume-draft';
import { fitResumeToPage } from './resume-fit';
import { capSkillGroupsToLines, measureResumeDraft } from './resume-pdf';
import type { ResumeDraft } from './resume-template';

const COOKIE_NAME = 'jh_token';

async function requireSubscriber(token?: string) {
  const jar = await cookies();
  const editToken = token ?? jar.get(COOKIE_NAME)?.value;
  if (!editToken) throw new Error('Sign in required');
  const sub = await getSubscriberByToken(editToken);
  if (!sub) throw new Error('Invalid session');
  return sub;
}

export async function saveResumeText(token: string, formData: FormData) {
  const sub = await requireSubscriber(token);
  const contentText = String(formData.get('content_text') ?? '').trim();
  if (contentText.length < 100) throw new Error('Paste at least a few lines of resume text');

  await upsertResume(sub.id, contentText, null, 'Master resume', extractResumeStructure(contentText));
  const parsed = plainTextToResumeDraft(contentText);
  if (parsed) await maybeSeedProfileFromResume(sub.id, parsed);
  revalidatePath(`/settings/${token}`);
  revalidatePath('/resume');
}

export async function saveResumeFile(token: string, formData: FormData) {
  const sub = await requireSubscriber(token);
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) throw new Error('Choose a file to upload');

  const { text, filename, formatMeta } = await parseResumeFile(file);
  if (text.length < 100) throw new Error('Could not extract enough text from that file');

  await upsertResume(sub.id, text, filename, 'Master resume', formatMeta);
  const parsed = plainTextToResumeDraft(text);
  if (parsed) await maybeSeedProfileFromResume(sub.id, parsed);
  revalidatePath(`/settings/${token}`);
  revalidatePath('/resume');
}

export async function saveScrapedJobDescription(
  _prev: { error: string } | null,
  formData: FormData
): Promise<{ error: string } | null> {
  const sub = await requireSubscriber().catch(() => null);
  if (!sub) return { error: 'Sign in to save a job description.' };

  const jobId = Number(formData.get('jobId'));
  const description = String(formData.get('description') ?? '').trim();
  const intent = formData.get('intent') === 'save' ? 'save' : 'tailor';
  const returnTo = String(formData.get('returnTo') ?? '');

  if (!Number.isFinite(jobId)) return { error: 'This job could not be found.' };
  if (descriptionIsThin(description)) {
    return {
      error: 'Paste more of the posting. A sentence or a company name is not enough to tailor against.',
    };
  }

  try {
    const saved = await setJobDescription(jobId, description);
    if (!saved) return { error: 'This job could not be found.' };
  } catch (err) {
    console.error('Failed to save job description:', err);
    return { error: 'Could not save that description. Try again.' };
  }

  revalidatePath(`/jobs/${jobId}`);
  revalidatePath(`/tailor/${jobId}`);
  revalidatePath('/');

  if (intent === 'save') {
    const path = returnTo.split('?')[0];
    const safe =
      path === `/jobs/${jobId}` && returnTo.startsWith('/') && !returnTo.includes('://')
        ? returnTo
        : `/jobs/${jobId}?tab=description`;
    redirect(safe);
  }
  redirect(`/tailor/${jobId}`);
}

export async function startTailorSession(jobId: number): Promise<TailoringSession> {
  const sub = await requireSubscriber();
  const resume = await getActiveResume(sub.id);
  if (!resume) throw new Error('Upload your resume in settings first');

  const job = await getJobById(jobId);
  if (!job?.description) throw new Error('Job not found or missing description');

  return getOrCreateTailoringSession(sub.id, jobId, resume, job.description);
}

export async function createManualJobAndTailor(formData: FormData) {
  const sub = await requireSubscriber();
  const resume = await getActiveResume(sub.id);
  if (!resume) throw new Error('Upload your resume in settings first');

  const title = String(formData.get('title') ?? '').trim();
  const description = String(formData.get('description') ?? '').trim();
  if (!title) throw new Error('Job title is required');
  if (description.length < 80) throw new Error('Paste the full job description (at least a few sentences)');

  const job = await createManualJob(sub.id, {
    title,
    company: String(formData.get('company') ?? '').trim(),
    location: String(formData.get('location') ?? '').trim(),
    url: String(formData.get('url') ?? '').trim(),
    salary: String(formData.get('salary') ?? '').trim(),
    description,
  });

  await getOrCreateManualTailoringSession(sub.id, job.id, resume, job.description);
  revalidatePath('/applications');
  redirect(`/tailor/manual/${job.id}`);
}

async function brainNotesFor(queries: string[]): Promise<string> {
  try {
    return formatBrainNotes(await recallSecondBrain(queries));
  } catch {
    return '';
  }
}

async function draftBrainAnswers(
  notes: string,
  questions: TailorQuestion[],
  priorAnswers: TailorAnswer[]
): Promise<TailorAnswer[]> {
  if (!notes.trim() || !questions.length) return [];
  try {
    const resolved = await resolveFollowUpsFromBrain({
      notes,
      questions: questions.map((question) => ({
        id: question.id,
        question: question.question,
        related_requirement: question.related_requirement,
        context: question.context,
      })),
      blockers: [],
      priorAnswers,
    });
    return resolved.answers.map((item) => {
      const question = questions.find((entry) => entry.id === item.id);
      return {
        question_id: item.id,
        answer: item.answer,
        question: question?.question,
        related_requirement: question?.related_requirement,
        from_brain: true as const,
      };
    });
  } catch {
    return [];
  }
}

function applyBrainToAudit(
  audit: AtsAudit,
  resolved: {
    answers: Array<{ id: string; answer: string }>;
    approaches: Array<{ id: string; honest_approach: string }>;
  },
  looked: boolean
): AtsAudit {
  if (!looked) return audit;
  let used = false;
  const soft_blockers = audit.soft_blockers.map((blocker) => {
    const next = resolved.approaches.find((item) => item.id === blocker.id);
    if (!next || next.honest_approach.trim() === blocker.honest_approach.trim()) return blocker;
    used = true;
    return { ...blocker, honest_approach: next.honest_approach.trim(), from_brain: true };
  });
  const brainAnswers: TailorAnswer[] = [];
  for (const question of audit.questions) {
    const hit = resolved.answers.find((item) => item.id === question.id);
    if (!hit) continue;
    const existing = (audit.answers ?? []).find((item) => item.question_id === question.id && item.answer.trim());
    if (existing && !existing.from_brain) continue;
    used = true;
    brainAnswers.push({
      question_id: question.id,
      answer: hit.answer.trim(),
      question: question.question,
      related_requirement: question.related_requirement,
      from_brain: true,
    });
  }
  return {
    ...audit,
    soft_blockers,
    answers: [
      ...(audit.answers ?? []).filter((item) => !brainAnswers.some((draft) => draft.question_id === item.question_id)),
      ...brainAnswers,
    ],
    brain_note: used
      ? 'Second Brain filled what your notes could support. Review it, then apply. A blank box uses that approach.'
      : 'Second Brain had no named work for these gaps, so they still stand.',
  };
}

export async function runGapAnalysis(sessionId: string) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');

  const [resume, job] = await Promise.all([
    getActiveResume(sub.id),
    resolveJobForSession(session, sub.id),
  ]);
  if (!resume || resume.id !== session.resume_id) throw new Error('Resume mismatch');
  if (!job?.description) throw new Error('Job not found');

  await updateSession(sessionId, sub.id, { status: 'analyzing', error_message: null });

  try {
    const bank = await getAnswerBank(sub.id);
    const priorAnswers = bank.map((b) => ({
      question_id: b.answer_key,
      answer: b.answer,
      question: b.question,
      related_requirement: b.related_requirement,
    }));

    const analyzed = await withUserAi(sub, async () => {
      const notes = await brainNotesFor([job.title, job.description.slice(0, 6000)]);
      const result = await analyzeResumeForJob(
        resume.content_text,
        {
          title: job.title,
          company: job.company,
          description: job.description,
        },
        priorAnswers,
        notes
      );
      const merged = mergeQuestionsWithBank(result.questions, bank);
      const drafted = await draftBrainAnswers(notes, merged.questions, priorAnswers);
      const brainAnswers = drafted.filter(
        (draft) => !merged.answers.some((saved) => saved.question_id === draft.question_id)
      );
      return {
        gap_analysis: result.gap_analysis,
        questions: merged.questions,
        answers: [...merged.answers, ...brainAnswers],
        reusedCount: merged.reusedCount,
      };
    });

    await updateSession(sessionId, sub.id, {
      status: 'questioning',
      gap_analysis: analyzed.gap_analysis,
      questions: analyzed.questions,
      answers: analyzed.answers,
    });

    return analyzed;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Analysis failed';
    await updateSession(sessionId, sub.id, { status: 'failed', error_message: message });
    throw err;
  }
}

export async function saveTailorAnswers(
  sessionId: string,
  answers: TailorAnswer[],
  extraContext = ''
) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');

  const visibleAnswers = answers
    .filter((a) => a.answer.trim())
    .map((a) => {
      const q = session.questions.find((item) => item.id === a.question_id);
      return {
        ...a,
        question: q?.question,
        related_requirement: q?.related_requirement,
      };
    });

  const mergedAnswers = [
    ...session.answers.filter(
      (existing) => !visibleAnswers.some((a) => a.question_id === existing.question_id)
    ),
    ...visibleAnswers,
  ];

  await upsertAnswerBank(
    sub.id,
    visibleAnswers.map((a) => ({
      question: a.question ?? a.question_id,
      answer: a.answer,
      related_requirement: a.related_requirement ?? '',
    }))
  );
  await ingestLearnedFacts(sub.id, visibleAnswers);

  await updateSession(sessionId, sub.id, {
    answers: mergedAnswers,
    extra_context: extraContext.trim(),
    status: 'questioning',
  });
}

export async function generateTailoredDraft(
  sessionId: string,
  extraContext = '',
  pagePreference: 'one' | 'two' = 'one'
) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');

  const bank = await getAnswerBank(sub.id);
  if (!session.answers.some((a) => a.answer.trim()) && !bank.length) {
    throw new Error('Answer the clarifying questions first');
  }

  const [resume, job] = await Promise.all([
    getActiveResume(sub.id),
    resolveJobForSession(session, sub.id),
  ]);
  if (!resume || !job?.description) throw new Error('Missing resume or job');

  const context = extraContext.trim() || session.extra_context || '';

  await updateSession(sessionId, sub.id, {
    status: 'generating',
    error_message: null,
    extra_context: context,
    page_preference: pagePreference,
  });

  try {
    const gapAnalysis: GapAnalysis =
      session.gap_analysis && 'summary' in session.gap_analysis
        ? (session.gap_analysis as GapAnalysis)
        : { strong_matches: [], partial_matches: [], gaps: [], summary: '' };

    const fullAnswers = buildFullAnswerSet(session.questions, session.answers, bank);
    const formatMeta =
      (resume.format_meta?.sectionOrder?.length ?? 0) > 0
        ? resume.format_meta
        : extractResumeStructure(resume.content_text);

    const priorWording = await getRecentTailoredWording(sub.id);
    const [output_text, cover_letter_text] = await withUserAi(sub, () =>
      Promise.all([
      generateTailoredResume(
        resume.content_text,
        { title: job.title, company: job.company, description: job.description },
        gapAnalysis,
        fullAnswers,
        {
          extraContext: context,
          pageLength: pagePreference,
          formatMeta,
          priorWording,
        }
      ),
      generateCoverLetter(
        resume.content_text,
        { title: job.title, company: job.company, description: job.description },
        gapAnalysis,
        fullAnswers,
        { extraContext: context }
      ),
      ])
    );

    const { output_text: auditedOutput, ats_audit } = await withUserAi(sub, () =>
      runAtsAuditAndPatch({
      outputText: output_text,
      resumeText: resume.content_text,
      job: { title: job.title, company: job.company, description: job.description },
      fullAnswers,
      subscriberId: sub.id,
      priorAudit: isAtsAudit(session.ats_audit) ? session.ats_audit : null,
      })
    );

    await updateSession(sessionId, sub.id, {
      status: 'done',
      output_text: auditedOutput,
      cover_letter_text,
      ats_audit,
    });
    return { output_text: auditedOutput, cover_letter_text, ats_audit };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Generation failed';
    await updateSession(sessionId, sub.id, { status: 'failed', error_message: message });
    throw err;
  }
}

async function loadDraftInputs(sessionId: string) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');

  const bank = await getAnswerBank(sub.id);
  const [resume, job] = await Promise.all([
    getActiveResume(sub.id),
    resolveJobForSession(session, sub.id),
  ]);
  if (!resume || !job?.description) throw new Error('Missing resume or job');

  const gapAnalysis: GapAnalysis =
    session.gap_analysis && 'summary' in session.gap_analysis
      ? (session.gap_analysis as GapAnalysis)
      : { strong_matches: [], partial_matches: [], gaps: [], summary: '' };
  const fullAnswers = buildFullAnswerSet(session.questions, session.answers, bank);
  const formatMeta =
    (resume.format_meta?.sectionOrder?.length ?? 0) > 0
      ? resume.format_meta
      : extractResumeStructure(resume.content_text);

  return { sub, session, bank, resume, job, gapAnalysis, fullAnswers, formatMeta };
}

/** Resume only, no page-fill and no ATS. The client runs those as later steps so progress can move. */
export async function writeTailoredResume(
  sessionId: string,
  extraContext = '',
  pagePreference: 'one' | 'two' = 'one'
) {
  const { sub, session, bank, resume, job, gapAnalysis, fullAnswers, formatMeta } =
    await loadDraftInputs(sessionId);
  if (!session.answers.some((a) => a.answer.trim()) && !bank.length) {
    throw new Error('Answer the clarifying questions first');
  }

  const context = extraContext.trim() || session.extra_context || '';
  await updateSession(sessionId, sub.id, {
    status: 'generating',
    error_message: null,
    extra_context: context,
    page_preference: pagePreference,
  });

  try {
    const priorWording = await getRecentTailoredWording(sub.id);
    const output_text = await withUserAi(sub, () =>
      generateTailoredResume(
        resume.content_text,
        { title: job.title, company: job.company, description: job.description },
        gapAnalysis,
        fullAnswers,
        {
          extraContext: context,
          pageLength: pagePreference,
          formatMeta,
          skipFillPasses: true,
          priorWording,
        }
      )
    );
    const draft = parseResumeOutput(output_text)?.draft ?? null;
    const needs_page_fill = draft ? resumeNeedsPageFill(draft, pagePreference) : false;
    await updateSession(sessionId, sub.id, { output_text, status: 'generating' });
    return { output_text, needs_page_fill };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Resume generation failed';
    await updateSession(sessionId, sub.id, { status: 'failed', error_message: message });
    throw err;
  }
}

/** Cover letter only. Does not change session status, so it can run beside the resume pass. */
export async function writeTailoredCoverLetter(sessionId: string, extraContext = '') {
  const { sub, session, resume, job, gapAnalysis, fullAnswers } = await loadDraftInputs(sessionId);
  const context = extraContext.trim() || session.extra_context || '';
  const cover_letter_text = await withUserAi(sub, () =>
    generateCoverLetter(
      resume.content_text,
      { title: job.title, company: job.company, description: job.description },
      gapAnalysis,
      fullAnswers,
      { extraContext: context }
    )
  );
  await updateSession(sessionId, sub.id, { cover_letter_text });
  return { cover_letter_text };
}

/** Single page-fill pass. Skips the model when the draft already fills the page. */
export async function fillTailoredResumePage(sessionId: string) {
  const { sub, session, resume, job } = await loadDraftInputs(sessionId);
  const parsed = parseResumeOutput(session.output_text);
  const draft = parsed?.draft ?? (session.output_text ? plainTextToResumeDraft(session.output_text) : null);
  if (!draft) throw new Error('No resume draft to fill');

  const pagePreference = session.page_preference ?? 'one';
  if (!resumeNeedsPageFill(draft, pagePreference)) {
    return { output_text: session.output_text ?? '', filled: false };
  }

  const { draft: next, filled } = await withUserAi(sub, () =>
    fillResumeDraftOnce(draft, resume.content_text, {
      title: job.title,
      company: job.company,
      description: job.description,
    })
  );
  if (!filled) return { output_text: session.output_text ?? '', filled: false };

  const output_text = serializeResumeOutput({
    version: 1,
    draft: next,
    keywordAlignment: parsed?.keywordAlignment ?? [],
  });
  await updateSession(sessionId, sub.id, { output_text });
  return { output_text, filled: true };
}

/** ATS screen for the draft already saved on the session. */
export async function auditTailoredResume(sessionId: string) {
  const { sub, session, resume, job, fullAnswers } = await loadDraftInputs(sessionId);
  if (!session.output_text) throw new Error('Generate a draft first');

  try {
    const { output_text, ats_audit } = await withUserAi(sub, () =>
      runAtsAuditAndPatch({
        outputText: session.output_text!,
        resumeText: resume.content_text,
        job: { title: job.title, company: job.company, description: job.description },
        fullAnswers,
        subscriberId: sub.id,
        priorAudit: isAtsAudit(session.ats_audit) ? session.ats_audit : null,
      })
    );
    await updateSession(sessionId, sub.id, { status: 'done', output_text, ats_audit });
    return { output_text, ats_audit };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'ATS audit failed';
    await updateSession(sessionId, sub.id, { status: 'failed', error_message: message });
    throw err;
  }
}

async function runAtsAuditAndPatch(args: {
  outputText: string;
  resumeText: string;
  job: { title: string; company: string | null; description: string };
  fullAnswers: TailorAnswer[];
  priorAtsAnswers?: TailorAnswer[];
  priorAudit?: AtsAudit | null;
  subscriberId?: string;
}): Promise<{ output_text: string; ats_audit: AtsAudit }> {
  const parsed = parseResumeOutput(args.outputText);
  const draft = parsed?.draft ?? plainTextToResumeDraft(args.outputText);
  if (!draft) {
    return {
      output_text: args.outputText,
      ats_audit: {
        score: 0,
        ceiling: 0,
        ceiling_reasons: ['Could not parse draft for ATS audit'],
        path_to_target: 'Regenerate the resume draft, then re-run ATS review.',
        evidence_notes: '',
        findings: [],
        soft_blockers: [],
        auto_patches_applied: [],
        questions: [],
        audited_at: new Date().toISOString(),
      },
    };
  }

  const bank = args.subscriberId ? await getAnswerBank(args.subscriberId) : [];
  const priorAudit = args.priorAudit && isAtsAudit(args.priorAudit) ? args.priorAudit : null;
  const prior = [
    ...(priorAudit?.answers ?? []),
    ...(args.priorAtsAnswers ?? []),
  ];
  const bankHints = bank.slice(0, 30).map((b) => ({
    question_id: b.answer_key,
    answer: b.answer,
    question: b.question,
    related_requirement: b.related_requirement,
  }));
  const priorRebuttals = (priorAudit?.rebuttals ?? []).map((r) => ({
    target_id: r.target_id,
    kind: r.kind,
    rebuttal: r.rebuttal,
  }));

  const followUpsClosed = atsFollowUpsAlreadyHandled(priorAudit);
  const brainNotes = await brainNotesFor([
    args.job.title,
    args.job.description.slice(0, 6000),
    ...args.fullAnswers.slice(0, 8).map((item) => `${item.related_requirement ?? ''} ${item.answer}`),
  ]);

  // Single LLM call: audit + optional in-response patched draft.
  const { audit, patchedDraft } = await auditTailoredResumeForAts(
    draft,
    args.resumeText,
    args.job,
    [...args.fullAnswers, ...bankHints],
    prior,
    priorRebuttals,
    followUpsClosed,
    brainNotes
  );

  const merged = mergeQuestionsWithBank(audit.questions, bank);
  const unanswered = merged.questions.filter(
    (q) =>
      !prior.some(
        (a) =>
          (a.question_id === q.id && a.answer.trim()) ||
          (a.question &&
            a.question.toLowerCase().slice(0, 48) === q.question.toLowerCase().slice(0, 48) &&
            a.answer.trim())
      )
  );

  const outputText = patchedDraft
    ? serializeResumeOutput({
        version: 1,
        draft: patchedDraft,
        keywordAlignment: parsed?.keywordAlignment ?? [],
      })
    : args.outputText;

  let nextAudit: AtsAudit = {
    ...audit,
    questions: unanswered,
    answers: [
      ...prior.filter((a) => a.answer.trim()),
      ...merged.answers.filter((a) => !prior.some((p) => p.question_id === a.question_id)),
    ],
    rebuttals: priorAudit?.rebuttals,
  };

  if (!followUpsClosed && (nextAudit.questions.length > 0 || nextAudit.soft_blockers.length > 0)) {
    try {
      const detailNotes =
        (await brainNotesFor([
          ...nextAudit.questions.map((question) => `${question.question} ${question.related_requirement}`),
          ...nextAudit.soft_blockers.map(
            (blocker) => `${blocker.requirement} ${blocker.reason} ${blocker.honest_approach}`
          ),
        ])) || brainNotes;
      if (detailNotes) {
        const resolved = await resolveFollowUpsFromBrain({
          notes: detailNotes,
          questions: nextAudit.questions.map((question) => ({
            id: question.id,
            question: question.question,
            related_requirement: question.related_requirement,
            context: question.context,
          })),
          blockers: nextAudit.soft_blockers.map((blocker) => ({
            id: blocker.id,
            requirement: blocker.requirement,
            reason: blocker.reason,
            honest_approach: blocker.honest_approach,
          })),
          priorAnswers: [...args.fullAnswers, ...bankHints],
        });
        nextAudit = applyBrainToAudit(nextAudit, resolved, true);
      }
    } catch {
      // The audit still stands when Second Brain or the follow-up pass fails.
    }
  }

  return {
    output_text: outputText,
    ats_audit: preserveClosedAtsFollowUps(priorAudit, nextAudit),
  };
}

/** Apply ATS question answers + finding/blocker rebuttals in one LLM call (patch + rescore). */
export async function applyAtsImprovements(
  sessionId: string,
  answers: TailorAnswer[],
  rebuttals: AtsRebuttal[] = [],
  currentResumeDraft?: ResumeDraft | null
) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');
  if (session.status !== 'done' || !session.output_text) {
    throw new Error('Generate a draft first');
  }

  const existingAudit = isAtsAudit(session.ats_audit) ? session.ats_audit : null;
  if (!existingAudit) throw new Error('Run a draft generation with ATS audit first');

  const visibleAnswers = answers
    .filter((a) => a.answer.trim())
    .map((a) => {
      const q = existingAudit.questions.find((item) => item.id === a.question_id);
      return {
        ...a,
        question: q?.question ?? a.question,
        related_requirement: q?.related_requirement ?? a.related_requirement,
      };
    });

  const visibleRebuttals = rebuttals
    .map((r) => {
      const kind = r.kind === 'blocker' ? 'blocker' : 'finding';
      const label =
        kind === 'blocker'
          ? existingAudit.soft_blockers.find((b) => (b.id || b.requirement) === r.target_id)
              ?.requirement
          : existingAudit.findings.find((f) => (f.id || f.issue) === r.target_id)?.issue;
      return {
        target_id: r.target_id,
        kind: kind as 'finding' | 'blocker',
        rebuttal: r.rebuttal.trim(),
        label,
      };
    })
    .filter((r) => r.rebuttal.length > 0);

  if (visibleAnswers.length) {
    await upsertAnswerBank(
      sub.id,
      visibleAnswers.map((a) => ({
        question: a.question ?? a.question_id,
        answer: a.answer,
        related_requirement: a.related_requirement ?? '',
      }))
    );
  }

  const [resume, job] = await Promise.all([
    getActiveResume(sub.id),
    resolveJobForSession(session, sub.id),
  ]);
  if (!resume || !job?.description) throw new Error('Missing resume or job');

  const previousDraft =
    currentResumeDraft ??
    parseResumeOutput(session.output_text)?.draft ??
    plainTextToResumeDraft(session.output_text);
  if (!previousDraft) throw new Error('No resume draft to patch');

  const keywordAlignment = parseResumeOutput(session.output_text)?.keywordAlignment ?? [];

  await updateSession(sessionId, sub.id, { status: 'generating', error_message: null });

  try {
    const { output_text: patchedRaw, audit } = await withUserAi(sub, () =>
      applyAtsFeedbackToResume(
      previousDraft,
      resume.content_text,
      { title: job.title, company: job.company, description: job.description },
      visibleAnswers,
      visibleRebuttals,
      existingAudit
      )
    );

    const patchedDraft = parseResumeOutput(patchedRaw)?.draft ?? previousDraft;
    const output_text = serializeResumeOutput({
      version: 1,
      draft: patchedDraft,
      keywordAlignment,
    });

    const mergedAtsAnswers = [
      ...(existingAudit.answers ?? []).filter(
        (a) => !visibleAnswers.some((v) => v.question_id === a.question_id)
      ),
      ...visibleAnswers,
    ];

    const bank = await getAnswerBank(sub.id);
    const mergedQs = mergeQuestionsWithBank(audit.questions, bank);
    const pruned = pruneAcceptedAtsFollowUps(existingAudit, {
      ...audit,
      questions: mergedQs.questions,
      answers: mergedAtsAnswers,
      rebuttals: [
        ...(existingAudit.rebuttals ?? []).filter(
          (r) =>
            !visibleRebuttals.some(
              (v) => v.target_id === r.target_id && v.kind === (r.kind ?? 'finding')
            )
        ),
        ...visibleRebuttals.map((r) => ({
          target_id: r.target_id,
          kind: r.kind,
          rebuttal: r.rebuttal,
        })),
      ],
    });

    const finalAudit: AtsAudit = pruned;

    await updateSession(sessionId, sub.id, {
      status: 'done',
      output_text,
      ats_audit: finalAudit,
    });

    return { output_text, ats_audit: finalAudit };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'ATS improvement failed';
    await updateSession(sessionId, sub.id, { status: 'failed', error_message: message });
    throw err;
  }
}

/** Close leftover ATS rebuttal/question UI without regenerating (after apply or when skipping). */
export async function dismissAtsFollowUps(sessionId: string) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');
  if (!isAtsAudit(session.ats_audit)) throw new Error('No ATS audit on this session');

  const ats_audit = closeAtsFollowUps(session.ats_audit);
  await updateSession(sessionId, sub.id, { ats_audit, status: 'done' });
  return { ats_audit };
}

/** Re-score the current resume draft (fresh ATS pass — use after regenerate or edits). */
export async function refreshAtsAudit(sessionId: string, currentResumeDraft?: ResumeDraft | null) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');
  if (!session.output_text) throw new Error('Generate a draft first');

  const [resume, job] = await Promise.all([
    getActiveResume(sub.id),
    resolveJobForSession(session, sub.id),
  ]);
  if (!resume || !job?.description) throw new Error('Missing resume or job');

  const bank = await getAnswerBank(sub.id);
  const fullAnswers = buildFullAnswerSet(session.questions, session.answers, bank);
  const baseOutput =
    currentResumeDraft != null
      ? serializeResumeOutput({
          version: 1,
          draft: applyLockedStructure(currentResumeDraft, toCandidateIdentity(await getOrCreateUserProfile(sub.id))),
          keywordAlignment: parseResumeOutput(session.output_text)?.keywordAlignment ?? [],
        })
      : session.output_text;

  const { output_text, ats_audit } = await withUserAi(sub, () =>
    runAtsAuditAndPatch({
    outputText: baseOutput,
    resumeText: resume.content_text,
    job: { title: job.title, company: job.company, description: job.description },
    fullAnswers,
    subscriberId: sub.id,
    priorAudit: isAtsAudit(session.ats_audit) ? session.ats_audit : null,
    })
  );

  await updateSession(sessionId, sub.id, { status: 'done', output_text, ats_audit });
  return { output_text, ats_audit };
}

export async function generateCoverLetterDraft(sessionId: string, extraContext = '') {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');
  if (session.status !== 'done' || !session.output_text) {
    throw new Error('Generate the resume draft first');
  }

  const bank = await getAnswerBank(sub.id);
  const [resume, job] = await Promise.all([
    getActiveResume(sub.id),
    resolveJobForSession(session, sub.id),
  ]);
  if (!resume || !job?.description) throw new Error('Missing resume or job');

  const context = extraContext.trim() || session.extra_context || '';
  const gapAnalysis: GapAnalysis =
    session.gap_analysis && 'summary' in session.gap_analysis
      ? (session.gap_analysis as GapAnalysis)
      : { strong_matches: [], partial_matches: [], gaps: [], summary: '' };
  const fullAnswers = buildFullAnswerSet(session.questions, session.answers, bank);

  const cover_letter_text = await withUserAi(sub, () =>
    generateCoverLetter(
    resume.content_text,
    { title: job.title, company: job.company, description: job.description },
    gapAnalysis,
    fullAnswers,
    { extraContext: context }
    )
  );

  await updateSession(sessionId, sub.id, { cover_letter_text });
  return { cover_letter_text };
}

export async function saveCoverLetter(sessionId: string, coverLetterText: string) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');
  const profile = await getOrCreateUserProfile(sub.id);
  const cover_letter_text = normalizeCoverLetterBody(
    coverLetterText,
    toCandidateIdentity(profile).displayName
  );
  if (!cover_letter_text.trim()) throw new Error('Cover letter is empty');
  await updateSession(sessionId, sub.id, { cover_letter_text });
  return { cover_letter_text };
}

export async function saveResumeDraftOutput(sessionId: string, outputText: string) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');
  const trimmed = outputText.trim();
  if (!trimmed) throw new Error('Resume draft is empty');
  await updateSession(sessionId, sub.id, { output_text: trimmed, status: 'done' });
  return { output_text: trimmed };
}

export async function saveResumeDraft(sessionId: string, draft: ResumeDraft) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');

  const existing = parseResumeOutput(session.output_text);
  const locked = capSkillGroupsToLines(
    applyLockedStructure(draft, toCandidateIdentity(await getOrCreateUserProfile(sub.id)))
  );
  await updateSession(sessionId, sub.id, {
    output_text: serializeResumeOutput({
      version: 1,
      draft: locked,
      keywordAlignment: existing?.keywordAlignment ?? [],
    }),
    status: 'done',
  });
  return { draft: locked };
}

export async function measureResumeLayout(draft: ResumeDraft) {
  await requireSubscriber();
  return measureResumeDraft(capSkillGroupsToLines(draft));
}

export async function fitResumeDraft(sessionId: string, draft: ResumeDraft) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');

  const existing = parseResumeOutput(session.output_text);
  const fitted = fitResumeToPage(
    applyLockedStructure(draft, toCandidateIdentity(await getOrCreateUserProfile(sub.id)))
  );
  await updateSession(sessionId, sub.id, {
    output_text: serializeResumeOutput({
      version: 1,
      draft: fitted.draft,
      keywordAlignment: existing?.keywordAlignment ?? [],
    }),
    status: 'done',
  });
  return fitted;
}

const MAX_REVISION_LENGTH = 1500;

export async function reviseTailoredDraft(
  sessionId: string,
  revisionNotes: string,
  target: 'resume' | 'cover-letter',
  currentResumeDraft?: ResumeDraft | string | null,
  currentCoverLetter?: string | null
) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');
  if (session.status !== 'done' || !session.output_text) {
    throw new Error('Generate a draft first');
  }

  const notes = revisionNotes.trim();
  if (!notes) throw new Error('Describe what you want changed before regenerating');
  if (notes.length > MAX_REVISION_LENGTH) {
    throw new Error(`Keep revision notes under ${MAX_REVISION_LENGTH} characters`);
  }

  const bank = await getAnswerBank(sub.id);
  const [resume, job] = await Promise.all([
    getActiveResume(sub.id),
    resolveJobForSession(session, sub.id),
  ]);
  if (!resume || !job?.description) throw new Error('Missing resume or job');

  const context = session.extra_context?.trim() || '';
  const gapAnalysis: GapAnalysis =
    session.gap_analysis && 'summary' in session.gap_analysis
      ? (session.gap_analysis as GapAnalysis)
      : { strong_matches: [], partial_matches: [], gaps: [], summary: '' };
  const fullAnswers = buildFullAnswerSet(session.questions, session.answers, bank);
  const pagePreference = session.page_preference ?? 'one';

  await updateSession(sessionId, sub.id, { status: 'generating', error_message: null });

  try {
    if (target === 'resume') {
      const previousDraft =
        (typeof currentResumeDraft === 'object' && currentResumeDraft
          ? currentResumeDraft
          : null) ??
        parseResumeOutput(
          typeof currentResumeDraft === 'string' ? currentResumeDraft : session.output_text
        )?.draft ??
        plainTextToResumeDraft(
          typeof currentResumeDraft === 'string' ? currentResumeDraft : session.output_text
        ) ??
        null;
      if (!previousDraft) throw new Error('No resume draft to revise');

      const formatMeta =
        (resume.format_meta?.sectionOrder?.length ?? 0) > 0
          ? resume.format_meta
          : extractResumeStructure(resume.content_text);

      const priorWording = await getRecentTailoredWording(sub.id);
      const output_text = await withUserAi(sub, () =>
        generateTailoredResume(
        resume.content_text,
        { title: job.title, company: job.company, description: job.description },
        gapAnalysis,
        fullAnswers,
        {
          extraContext: context,
          pageLength: pagePreference,
          formatMeta,
          previousDraft,
          revisionNotes: notes,
          priorWording,
        }
        )
      );

      const { output_text: auditedOutput, ats_audit } = await withUserAi(sub, () =>
        runAtsAuditAndPatch({
        outputText: output_text,
        resumeText: resume.content_text,
        job: { title: job.title, company: job.company, description: job.description },
        fullAnswers,
        subscriberId: sub.id,
        priorAudit: isAtsAudit(session.ats_audit) ? session.ats_audit : null,
        })
      );

      await updateSession(sessionId, sub.id, {
        status: 'done',
        output_text: auditedOutput,
        ats_audit,
      });
      return {
        output_text: auditedOutput,
        cover_letter_text: session.cover_letter_text,
        ats_audit,
      };
    }

    const profile = await getOrCreateUserProfile(sub.id);
    const previousBody = normalizeCoverLetterBody(
      currentCoverLetter ?? session.cover_letter_text ?? '',
      toCandidateIdentity(profile).displayName
    );
    if (!previousBody.trim()) throw new Error('No cover letter draft to revise');

    const cover_letter_text = await withUserAi(sub, () =>
      generateCoverLetter(
      resume.content_text,
      { title: job.title, company: job.company, description: job.description },
      gapAnalysis,
      fullAnswers,
      {
        extraContext: context,
        previousBody,
        revisionNotes: notes,
      }
      )
    );

    await updateSession(sessionId, sub.id, { status: 'done', cover_letter_text });
    return { output_text: session.output_text, cover_letter_text };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Revision failed';
    await updateSession(sessionId, sub.id, { status: 'failed', error_message: message });
    throw err;
  }
}

export async function resetTailorSession(sessionId: string) {
  const sub = await requireSubscriber();
  const session = await getTailoringSession(sessionId, sub.id);
  if (!session) throw new Error('Session not found');

  const job = await resolveJobForSession(session, sub.id);
  const resume = await getActiveResume(sub.id);
  if (!job?.description || !resume) throw new Error('Missing job or resume');

  if (session.manual_job_id) {
    const fresh = await getOrCreateManualTailoringSession(
      sub.id,
      session.manual_job_id,
      resume,
      job.description
    );
    return fresh;
  }

  if (!session.job_id) throw new Error('Missing job reference');

  const fresh = await getOrCreateTailoringSession(sub.id, session.job_id, resume, job.description);
  return fresh;
}
