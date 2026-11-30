import { cookies } from 'next/headers';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Suspense } from 'react';
import { BoardHomeLink } from '@/components/BoardHomeLink';
import { JobDetailTabs, type JobDetailTab } from '@/components/JobDetailTabs';
import { MarkAppliedButton } from '@/components/MarkAppliedButton';
import { ApplicationStageSelect } from '@/components/ApplicationStageSelect';
import { formatPostedDate } from '@/lib/filters';
import { getApplicationForManualJob, isAppliedStage } from '@/lib/applications';
import { getInterviewPrepState } from '@/lib/interview-actions';
import { resolveFollowUpContactsForApplication } from '@/lib/follow-up-actions';
import { getSubscriberByToken } from '@/lib/queries';
import { getManualJobById, getLatestTailoringSessionForManualJob, getTailoringSession } from '@/lib/resume-queries';
import { RemoveApplicationButton } from '@/components/RemoveApplicationButton';
import { DismissJobButton } from '@/components/DismissJobButton';

type Params = Promise<{ jobId: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function ManualJobDetailPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const [{ jobId }, query, jar] = await Promise.all([params, searchParams, cookies()]);
  const from = typeof query.from === 'string' ? query.from : undefined;

  const token = jar.get('jh_token')?.value;
  if (!token) redirect('/sign-in');

  const subscriber = await getSubscriberByToken(token);
  if (!subscriber) redirect('/sign-in');

  const job = await getManualJobById(jobId, subscriber.id);
  if (!job) notFound();

  const application = await getApplicationForManualJob(subscriber.id, jobId);
  const session = application?.tailoring_session_id
    ? await getTailoringSession(application.tailoring_session_id, subscriber.id)
    : await getLatestTailoringSessionForManualJob(subscriber.id, jobId);
  const applied = isAppliedStage(application?.stage);
  const started = application?.stage === 'started';
  const interviewState =
    application?.stage === 'interviewing'
      ? await getInterviewPrepState(undefined, jobId)
      : { prep: null, answers: [] };
  const followUpContacts = applied
    ? await resolveFollowUpContactsForApplication(
        subscriber.id,
        { title: job.title, company: job.company, description: job.description ?? '' },
        undefined,
        jobId
      )
    : null;

  const hasDrafts = !!(session?.output_text || session?.cover_letter_text);
  const defaultTab: JobDetailTab =
    typeof query.tab === 'string'
      ? (query.tab as JobDetailTab)
      : applied
        ? hasDrafts
          ? 'materials'
          : 'follow-up'
        : hasDrafts
          ? 'materials'
          : 'description';

  return (
    <main className="mx-auto max-w-5xl px-6 py-10">
      <BoardHomeLink from={from} className="text-sm text-ink-faint hover:text-brand">
        ← Back to job board
      </BoardHomeLink>

      <header className="mt-6 rounded-2xl border border-line bg-sheet p-6 shadow-[0_1px_0_rgb(26_28_24/0.04),0_16px_36px_-24px_rgb(26_28_24/0.4)]">
        <p className="text-xs uppercase tracking-wide text-brand">Manual application</p>
        <h1 className="mt-2 font-[family-name:var(--font-display)] text-3xl font-bold text-ink">
          {job.title}
        </h1>
        <p className="mt-2 text-lg text-ink-soft">{job.company ?? 'Unknown company'}</p>
        <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-ink-faint">
          <div>
            <dt className="inline text-ink-faint">Location </dt>
            <dd className="inline text-ink-soft">{job.location ?? 'Not listed'}</dd>
          </div>
          {job.salary && (
            <div>
              <dt className="inline text-ink-faint">Salary </dt>
              <dd className="inline font-mono text-emerald-800">{job.salary}</dd>
            </div>
          )}
          <div>
            <dt className="inline text-ink-faint">Added </dt>
            <dd className="inline text-ink-soft">
              {formatPostedDate(null, job.created_at)}
            </dd>
          </div>
          {applied && application?.applied_at && (
            <div>
              <dt className="inline text-ink-faint">Applied </dt>
              <dd className="inline text-ink-soft">
                {formatPostedDate(application.applied_at, application.applied_at)}
              </dd>
            </div>
          )}
          {started && application?.applied_at && (
            <div>
              <dt className="inline text-ink-faint">Started </dt>
              <dd className="inline text-ink-soft">
                {formatPostedDate(application.applied_at, application.applied_at)}
              </dd>
            </div>
          )}
        </dl>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          {!application && (
            <>
              <Link
                href={`/tailor/manual/${job.id}`}
                className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-paper hover:bg-brand-soft"
              >
                Tailor resume
              </Link>
              <MarkAppliedButton
                manualJobId={job.id}
                sessionId={session?.id}
                label="I've applied"
                className="rounded-lg border border-line px-4 py-2 text-sm text-ink-soft hover:border-brand hover:text-brand"
              />
              <DismissJobButton
                manualJobId={job.id}
                redirectTo="/"
                className="text-sm text-ink-faint hover:text-ink"
              />
            </>
          )}
          {started && (
            <div className="flex flex-wrap items-center gap-3">
              <Link
                href={`/tailor/manual/${job.id}`}
                className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-paper hover:bg-brand-soft"
              >
                Continue tailoring
              </Link>
              <MarkAppliedButton
                manualJobId={job.id}
                sessionId={session?.id}
                label="I've applied"
                className="rounded-lg border border-line px-4 py-2 text-sm text-ink-soft hover:border-brand hover:text-brand"
              />
              <Link href="/?view=started" className="text-sm text-brand hover:underline">
                View in Started tab
              </Link>
              <RemoveApplicationButton manualJobId={job.id} className="text-sm text-ink-faint hover:text-ink" />
            </div>
          )}
          {application && isAppliedStage(application.stage) && (
            <div className="flex flex-wrap items-center gap-3">
              <ApplicationStageSelect manualJobId={job.id} stage={application.stage} />
              <Link
                href="/?view=applied"
                className="text-sm text-brand hover:underline"
              >
                View in Applied tab
              </Link>
              <RemoveApplicationButton manualJobId={job.id} className="text-sm text-ink-faint hover:text-ink" />
            </div>
          )}
          {job.url && (
            <a
              href={job.url}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg border border-line px-4 py-2 text-sm text-ink-soft hover:border-brand hover:text-brand"
            >
              Open original listing ↗
            </a>
          )}
        </div>
      </header>

      <Suspense fallback={<p className="mt-8 text-sm text-ink-faint">Loading…</p>}>
        <JobDetailTabs
          description={job.description ?? ''}
          tailorHref={`/tailor/manual/${job.id}`}
          outputText={session?.output_text ?? null}
          coverLetterText={session?.cover_letter_text ?? null}
          manualJobId={job.id}
          companyName={job.company}
          followUpContacts={followUpContacts}
          canFollowUp={applied}
          canInterview={applied}
          interviewEnabled={application?.stage === 'interviewing'}
          interviewPrep={interviewState.prep}
          interviewAnswers={interviewState.answers}
          followUpSummary="Find hiring managers and recruiters, copy outreach messages, and track who you've contacted."
          defaultTab={defaultTab}
        />
      </Suspense>
    </main>
  );
}
