import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  getActiveResume,
  getJobById,
  getManualJobById,
  getOrCreateManualTailoringSession,
  getOrCreateTailoringSession,
  updateSession,
} from './resume-queries';
import { getAnswerBank, mergeQuestionsWithBank } from './tailor-answer-bank';
import type { ManualJob } from './manual-jobs';
import type { TailoringSession } from './resume-queries';
import type { CandidateFact } from './candidate-facts';
import type { CoverIdentity } from './cover-letter';
import { ensureJobDescription, needsJobDescription } from './fetch-job-description';
import {
  getOrCreateUserProfile,
  llmStatusForUser,
  toCandidateIdentity,
} from './user-profile';
import { ensureStartedApplication } from './applications';

type PrepareResult =
  | { kind: 'no_resume'; element: ReactNode }
  | { kind: 'no_llm'; element: ReactNode }
  | { kind: 'not_found' }
  | { kind: 'no_description'; element: ReactNode }
  | {
      kind: 'needs_description';
      job: { id: number; title: string; company: string | null; url: string };
    }
  | {
      kind: 'ready';
      session: TailoringSession;
      initialReusedCount: number;
      manualJob?: ManualJob;
      identity: {
        displayName: string;
        facts: CandidateFact[];
        cover: CoverIdentity;
      };
    };

export async function prepareTailorSession(opts: {
  subscriberId: string;
  editToken: string;
  jobId?: number;
  manualJobId?: string;
}): Promise<PrepareResult> {
  const resume = await getActiveResume(opts.subscriberId);
  if (!resume) {
    return {
      kind: 'no_resume',
      element: (
        <main className="mx-auto max-w-lg px-6 py-20 text-center">
          <h1 className="font-[family-name:var(--font-display)] text-2xl font-bold text-ink">
            Upload your resume first
          </h1>
          <p className="mt-3 text-sm text-ink-faint">
            We need your master resume before tailoring it for a job.
          </p>
          <Link
            href={`/settings/${opts.editToken}#resume`}
            className="mt-6 inline-block rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-paper hover:bg-brand-soft"
          >
            Add resume
          </Link>
        </main>
      ),
    };
  }

  const llm = await llmStatusForUser(opts.subscriberId);
  if (!llm.ready) {
    return {
      kind: 'no_llm',
      element: (
        <main className="mx-auto max-w-lg px-6 py-20 text-center">
          <h1 className="font-[family-name:var(--font-display)] text-2xl font-bold text-ink">
            Add your own API key
          </h1>
          <p className="mt-3 text-sm text-ink-faint">
            Tailoring is billed to each user. Save an Anthropic or OpenAI key in Profile so this
            does not run on the site owner&apos;s account.
          </p>
          <Link
            href={`/settings/${opts.editToken}#billing`}
            className="mt-6 inline-block rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-paper hover:bg-brand-soft"
          >
            Add API key
          </Link>
        </main>
      ),
    };
  }

  let description: string | null = null;
  let manualJob: ManualJob | undefined;

  if (opts.manualJobId) {
    manualJob = (await getManualJobById(opts.manualJobId, opts.subscriberId)) ?? undefined;
    if (!manualJob) return { kind: 'not_found' };
    description = manualJob.description;
  } else if (opts.jobId) {
    const job = await getJobById(opts.jobId);
    if (!job) return { kind: 'not_found' };
    const filled = needsJobDescription(job) ? await ensureJobDescription(job) : job;
    if (needsJobDescription(filled)) {
      return {
        kind: 'needs_description',
        job: {
          id: job.id,
          title: job.title,
          company: job.company,
          url: job.url,
        },
      };
    }
    description = filled.description;
  } else {
    return { kind: 'not_found' };
  }

  if (!description) {
    return {
      kind: 'no_description',
      element: (
        <main className="mx-auto max-w-lg px-6 py-20 text-center text-ink-soft">
          This job has no description to tailor against.
          <Link href="/" className="mt-4 block text-brand hover:underline">
            Back to board
          </Link>
        </main>
      ),
    };
  }

  let session =
    opts.manualJobId && manualJob
      ? await getOrCreateManualTailoringSession(
          opts.subscriberId,
          manualJob.id,
          resume,
          manualJob.description
        )
      : await getOrCreateTailoringSession(opts.subscriberId, opts.jobId!, resume, description);

  let initialReusedCount = 0;

  if (session.gap_analysis && 'summary' in session.gap_analysis) {
    const bank = await getAnswerBank(opts.subscriberId);
    const merged = mergeQuestionsWithBank(session.questions, bank);
    if (
      merged.reusedCount > 0 &&
      (merged.questions.length !== session.questions.length ||
        merged.answers.length !== session.answers.length)
    ) {
      await updateSession(session.id, opts.subscriberId, {
        questions: merged.questions,
        answers: merged.answers,
      });
      session = { ...session, questions: merged.questions, answers: merged.answers };
    }
    initialReusedCount = session.answers.filter(
      (a) => !session.questions.some((q) => q.id === a.question_id)
    ).length;
  }

  await ensureStartedApplication({
    subscriberId: opts.subscriberId,
    jobId: opts.manualJobId ? null : (opts.jobId ?? null),
    manualJobId: opts.manualJobId ?? null,
    tailoringSessionId: session.id,
  });

  const profile = await getOrCreateUserProfile(opts.subscriberId);
  const identity = toCandidateIdentity(profile);

  return {
    kind: 'ready',
    session,
    initialReusedCount,
    manualJob,
    identity: {
      displayName: identity.displayName,
      facts: identity.facts,
      cover: identity.cover,
    },
  };
}
