'use client';

import { formatAnnualSalary } from '@/lib/salary';
import {
  buildBoardHref,
  formatPostedDate,
  hasActiveFilters,
  RECENCY_OPTIONS,
  type JobFilters,
} from '@/lib/filters';
import { getCategoryLabel, matchJobToCategories } from '@/lib/categories';
import { jobCardFacts } from '@/lib/job-card';
import {
  APPLICATION_STAGES,
  isAppliedStage,
  STAGE_LABELS,
  type ApplicationStage,
} from '@/lib/applications';
import type { JobView, SortKey } from '@/lib/queries';
import { RemoveApplicationButton } from './RemoveApplicationButton';
import { DismissJobButton } from './DismissJobButton';
import { ApplicationStageSelect } from './ApplicationStageSelect';
import { FilterSidebar } from './FilterSidebar';
import { FitLevelBadge } from './FitLevelBadge';
import {
  InterviewPrepExpanded,
  InterviewPrepProvider,
  InterviewPrepTrigger,
} from './InterviewPrepPanel';
import { MarkAppliedButton } from './MarkAppliedButton';
import { Pagination } from './Pagination';
import type { StoredInterviewPrep } from '@/lib/interview-actions';
import { usePrioritySeen } from '@/lib/priority-seen';
import { prioritySourceMeta } from '@/lib/priority-jobs';
import { isStoredFollowUpContacts } from '@/lib/follow-up-utils';
import Link from 'next/link';
import { Fragment, Suspense, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { BoardListSkeleton } from './BoardSkeleton';
import { PersistBoardFilters } from './PersistBoardFilters';
import {
  FollowUpContactsExpanded,
  FollowUpContactsProvider,
  FollowUpContactsTrigger,
} from './FollowUpContactsPanel';

type BoardView = 'all' | 'preferred' | 'priority' | 'started' | 'applied';

type Props = {
  jobs: JobView[];
  total: number;
  page: number;
  totalPages: number;
  view: BoardView;
  stage?: ApplicationStage;
  sort: string;
  q: string;
  filters: JobFilters;
  signedIn: boolean;
  priorityJobIds?: number[];
  organizations?: string[];
  locations?: string[];
  preferredCategories?: string[];
  settingsToken?: string;
  listPending?: boolean;
  onSelectView?: (view: BoardView) => void;
  onNavigate?: (href: string) => void;
};

const BOARD_VIEWS: { id: BoardView; label: string }[] = [
  { id: 'all', label: 'All jobs' },
  { id: 'preferred', label: 'Preferred' },
  { id: 'priority', label: 'Priority' },
  { id: 'started', label: 'Started' },
  { id: 'applied', label: 'Applied' },
];

const SORT_OPTIONS = [
  { id: 'date' as const, label: 'Date' },
  { id: 'salary' as const, label: 'Salary' },
];

function isDateSort(sort: string) {
  return sort === 'date' || sort === 'date_asc' || sort === 'newest';
}

function isSalarySort(sort: string) {
  return sort === 'salary_high' || sort === 'salary_low';
}

function sortOptionLabel(option: 'date' | 'salary', sort: string) {
  if (option === 'date') {
    if (sort === 'date_asc') return 'Date · oldest';
    if (isDateSort(sort)) return 'Date · newest';
    return 'Date';
  }
  if (sort === 'salary_low') return 'Salary · low';
  if (sort === 'salary_high') return 'Salary · high';
  return 'Salary';
}

function nextSort(sort: string, option: 'date' | 'salary'): SortKey {
  if (option === 'date') {
    if (isDateSort(sort)) return sort === 'date_asc' ? 'date' : 'date_asc';
    return 'date';
  }
  if (isSalarySort(sort)) return sort === 'salary_high' ? 'salary_low' : 'salary_high';
  return 'salary_high';
}

function ProfileRequiredPanel({ view }: { view: 'priority' | 'preferred' }) {
  return (
    <div className="rounded-2xl border border-line bg-sheet px-6 py-10 text-center shadow-[0_1px_0_rgb(26_28_24/0.04),0_14px_32px_-22px_rgb(26_28_24/0.45)] sm:px-10">
      <h2 className="font-[family-name:var(--font-display)] text-3xl font-medium tracking-[-0.03em] text-ink">
        Create your profile
      </h2>
      <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-ink-soft">
        When you create your profile and portfolio, you can set your priority jobs and focus where you want.
      </p>
      <a
        href={`/sign-in?intent=${view}`}
        className="mt-6 inline-flex rounded-full bg-brand px-5 py-2.5 text-sm font-semibold text-paper shadow-sm transition hover:bg-brand-soft"
      >
        Create your profile
      </a>
    </div>
  );
}

function salaryDisplay(job: JobView) {
  const annual = formatAnnualSalary(job.salary_min_annual, job.salary_max_annual);
  return annual ?? job.salary ?? null;
}

function CardFact({
  label,
  value,
  empty,
  align = 'start',
}: {
  label: string;
  value: string;
  empty?: boolean;
  align?: 'start' | 'center';
}) {
  return (
    <div className={`min-w-0 ${align === 'center' ? 'text-center' : ''}`}>
      <dt className="text-[11px] font-bold uppercase tracking-[0.16em] text-brand">{label}</dt>
      <dd className={`mt-1 text-sm font-semibold leading-snug ${empty ? 'font-medium text-ink-faint' : 'text-ink'}`}>
        {value}
      </dd>
    </div>
  );
}

function parseStoredInterviewPrep(value: unknown): StoredInterviewPrep | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.overview !== 'string' || !Array.isArray(v.questions) || typeof v.generated_at !== 'string') {
    return null;
  }
  return value as StoredInterviewPrep;
}

function parseStoredFollowUpContacts(value: unknown) {
  return isStoredFollowUpContacts(value) ? value : null;
}

const FOLLOW_UP_STAGES: ApplicationStage[] = ['applied', 'interviewing', 'offered'];

export function JobBoard({
  jobs,
  total,
  page,
  totalPages,
  view,
  stage,
  sort,
  q,
  filters,
  signedIn,
  priorityJobIds = [],
  organizations = [],
  locations = [],
  preferredCategories = [],
  settingsToken,
  listPending = false,
  onSelectView,
  onNavigate,
}: Props) {
  function handleBoardLink(event: MouseEvent<HTMLAnchorElement>) {
    if (!onNavigate) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(event.currentTarget.getAttribute('href') || '/');
  }
  const pagePriorityIds =
    view === 'priority' ? jobs.filter((job) => !job.isManual).map((job) => job.id) : [];
  const { ready: seenReady, newCount, sessionUnseen } = usePrioritySeen(
    view,
    pagePriorityIds,
    priorityJobIds
  );

  function hrefFor(
    overrides: {
      view?: BoardView;
      stage?: ApplicationStage | '';
      sort?: string;
      q?: string;
      page?: number;
    } = {}
  ) {
    const pick = <T,>(key: keyof typeof overrides, fallback: T): T =>
      key in overrides ? (overrides[key] as T) : fallback;

    const nextView = pick('view', view);
    const nextStage = pick('stage', stage);
    const hrefFilters = nextView === 'preferred' ? filters : { ...filters, categories: [] };

    return buildBoardHref(hrefFilters, {
      view: nextView,
      stage: nextView === 'applied' && nextStage ? nextStage : undefined,
      sort: pick('sort', sort),
      q: pick('q', q),
      page: overrides.page ?? page,
    });
  }

  const boardHref = hrefFor();
  const jobHref = (job: JobView) => {
    const from = encodeURIComponent(boardHref);
    if (job.isManual && job.manual_job_id) {
      return `/jobs/manual/${job.manual_job_id}?from=${from}`;
    }
    return `/jobs/${job.id}?from=${from}`;
  };

  const tailorHref = (job: JobView) =>
    job.isManual && job.manual_job_id
      ? `/tailor/manual/${job.manual_job_id}`
      : `/tailor/${job.id}`;

  const tabTrackRef = useRef<HTMLDivElement>(null);
  const [tabIndicator, setTabIndicator] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const visibleViews = BOARD_VIEWS;
  const profileLocked = !signedIn && (view === 'priority' || view === 'preferred');
  const guestBoard = !signedIn && (view === 'started' || view === 'applied');
  const [guestStarted, setGuestStarted] = useState<JobView[]>([]);
  const [guestApplied, setGuestApplied] = useState<JobView[]>([]);
  const displayJobs = guestBoard ? (view === 'started' ? guestStarted : guestApplied) : jobs;

  function markGuestActive(job: JobView) {
    if (guestApplied.some((item) => item.id === job.id)) return;
    const stamped = { ...job, application_stage: 'started' as const, applied_at: new Date().toISOString() };
    setGuestStarted((prev) => [stamped, ...prev.filter((item) => item.id !== job.id)]);
  }

  function markGuestApplied(job: JobView) {
    const stamped = { ...job, application_stage: 'applied' as const, applied_at: new Date().toISOString() };
    setGuestApplied((prev) => [stamped, ...prev.filter((item) => item.id !== job.id)]);
    setGuestStarted((prev) => prev.filter((item) => item.id !== job.id));
  }

  function removeGuest(jobId: number) {
    setGuestStarted((prev) => prev.filter((item) => item.id !== jobId));
    setGuestApplied((prev) => prev.filter((item) => item.id !== jobId));
  }

  useLayoutEffect(() => {
    const root = tabTrackRef.current;
    if (!root) return;

    const measure = () => {
      const active = root.querySelector<HTMLElement>('[data-tab-active="true"]');
      if (!active) return;
      setTabIndicator({
        left: active.offsetLeft,
        top: active.offsetTop,
        width: active.offsetWidth,
        height: active.offsetHeight,
      });
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [view, signedIn, newCount]);

  return (
    <>
      <Suspense fallback={null}>
        <PersistBoardFilters />
      </Suspense>
      <div className="space-y-6">
      {!profileLocked && !guestBoard && (
        <FilterSidebar filters={filters} view={view} stage={stage} sort={sort} q={q} preferredCategories={preferredCategories} />
      )}

      <div className="space-y-6">
        <form action="/" method="get" className="flex gap-2 rounded-2xl border border-line bg-sheet p-1.5 shadow-[0_1px_0_rgb(26_28_24/0.04),0_16px_36px_-24px_rgb(26_28_24/0.4)]">
          <input type="hidden" name="view" value={view} />
          {view === 'applied' && stage && <input type="hidden" name="stage" value={stage} />}
          {sort !== 'date' && <input type="hidden" name="sort" value={sort} />}
          {filters.minSalary && <input type="hidden" name="min_salary" value={filters.minSalary} />}
          {filters.excludeNoSalary && <input type="hidden" name="exclude_no_salary" value="1" />}
          {filters.locations.map((loc) => (
            <input key={loc} type="hidden" name="location" value={loc} />
          ))}
          {filters.locationRadius && <input type="hidden" name="radius" value={filters.locationRadius} />}
          {filters.workType && <input type="hidden" name="work_type" value={filters.workType} />}
          {filters.recencyDays && (
            <input
              type="hidden"
              name="recency"
              value={RECENCY_OPTIONS.find((o) => o.days === filters.recencyDays)?.id ?? ''}
            />
          )}
          {view === 'preferred' &&
            filters.categories.map((cat) => (
              <input key={cat} type="hidden" name="cat" value={cat} />
            ))}
          {filters.levels.map((level) => (
            <input key={level} type="hidden" name="level" value={level} />
          ))}
          <input
            name="q"
            defaultValue={q}
            placeholder="Search title, company, description…"
            className="min-w-0 flex-1 rounded-xl bg-paper px-3 py-2.5 text-sm text-ink placeholder:text-ink-faint"
          />
          <button
            type="submit"
            className="rounded-full bg-brand px-4 py-2.5 text-sm font-semibold text-paper shadow-sm transition hover:bg-brand-soft"
          >
            Search
          </button>
          {q && (
            <a
              href={hrefFor({ q: '', page: 1 })}
              onClick={handleBoardLink}
              className="flex items-center rounded-full px-3 text-sm text-ink-faint hover:text-ink"
            >
              Clear
            </a>
          )}
        </form>

        <div
          ref={tabTrackRef}
          className="relative inline-flex max-w-full flex-wrap gap-1 rounded-full bg-deep/70 p-1"
          role="tablist"
          aria-label="Job lists"
        >
          <span
            aria-hidden
            className="pointer-events-none absolute left-0 top-0 rounded-full bg-sheet shadow-sm transition-[transform,width,height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            style={{
              width: tabIndicator.width,
              height: tabIndicator.height,
              transform: `translate3d(${tabIndicator.left}px, ${tabIndicator.top}px, 0)`,
              opacity: tabIndicator.width ? 1 : 0,
            }}
          />
          {visibleViews.map((v) => {
            const showNew = signedIn && v.id === 'priority' && seenReady && newCount > 0;
            const selected = view === v.id;
            return (
              <a
                key={v.id}
                href={hrefFor({ view: v.id, stage: '', page: 1 })}
                role="tab"
                aria-selected={selected}
                data-tab-active={selected ? 'true' : undefined}
                aria-label={
                  v.id === 'priority' && showNew
                    ? `Priority, ${newCount} new ${newCount === 1 ? 'job' : 'jobs'}`
                    : v.label
                }
                onClick={(event) => {
                  if (!onSelectView) return;
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                  event.preventDefault();
                  onSelectView(v.id);
                }}
                className={`relative z-10 inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                  selected ? 'text-ink' : 'text-ink-soft hover:text-ink'
                }`}
              >
                {v.label}
                {showNew ? (
                  <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-brand px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-paper">
                    {newCount}
                  </span>
                ) : null}
              </a>
            );
          })}
        </div>

        {view === 'priority' && signedIn && (organizations.length > 0 || locations.length > 0) && (
          <form action="/" method="get" className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-paper p-3">
            <input type="hidden" name="view" value="priority" />
            {sort !== 'date' && <input type="hidden" name="sort" value={sort} />}
            {q && <input type="hidden" name="q" value={q} />}
            {filters.recencyDays != null && (
              <input
                type="hidden"
                name="recency"
                value={RECENCY_OPTIONS.find((o) => o.days === filters.recencyDays)?.id ?? ''}
              />
            )}
            {organizations.length > 0 && (
              <label className="text-sm">
                <span className="mb-1 block text-ink-faint">Organization</span>
                <select
                  name="org"
                  defaultValue={filters.priorityOrg ?? ''}
                  className="rounded-lg border border-line bg-sheet px-3 py-2 text-sm text-ink"
                >
                  <option value="">All organizations</option>
                  {organizations.map((org) => (
                    <option key={org} value={org}>
                      {org}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {locations.length > 0 && (
              <label className="text-sm">
                <span className="mb-1 block text-ink-faint">Location</span>
                <select
                  name="place"
                  defaultValue={filters.priorityPlace ?? ''}
                  className="rounded-lg border border-line bg-sheet px-3 py-2 text-sm text-ink"
                >
                  <option value="">All locations</option>
                  {locations.map((place) => (
                    <option key={place} value={place}>
                      {place}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="submit"
              className="rounded-lg bg-deep px-4 py-2 text-sm font-medium text-ink hover:bg-deep"
            >
              Filter
            </button>
            {(filters.priorityOrg || filters.priorityPlace) && (
              <a
                href={buildBoardHref(
                  { ...filters, priorityOrg: undefined, priorityPlace: undefined },
                  { view: 'priority', sort, q }
                )}
                onClick={handleBoardLink}
                className="rounded-lg border border-line px-3 py-2 text-sm text-ink-faint hover:text-ink"
              >
                Clear
              </a>
            )}
          </form>
        )}

        {signedIn && view === 'applied' && (
          <div className="flex flex-wrap gap-1.5">
            <a
              href={hrefFor({ stage: '', page: 1 })}
              onClick={handleBoardLink}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${
                !stage ? 'border-ink bg-ink text-paper' : 'border-line bg-sheet text-ink-soft hover:text-ink'
              }`}
            >
              All stages
            </a>
            {APPLICATION_STAGES.map((s) => (
              <a
                key={s}
                href={hrefFor({ stage: s, page: 1 })}
                onClick={handleBoardLink}
                className={`rounded-full border px-3 py-1 text-xs font-medium ${
                  stage === s ? 'border-ink bg-ink text-paper' : 'border-line bg-sheet text-ink-soft hover:text-ink'
                }`}
              >
                {STAGE_LABELS[s]}
              </a>
            ))}
          </div>
        )}

        {guestBoard && (
          <p className="text-sm text-ink-faint">
            {view === 'started' ? 'Active jobs' : 'Applied jobs'} stay on this board while you are here.
            Leaving this page clears them.
          </p>
        )}

        {!profileLocked && !guestBoard && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink-faint">
          <span>Sort by</span>
          {SORT_OPTIONS.map((s) => {
            const active = s.id === 'date' ? isDateSort(sort) : isSalarySort(sort);
            return (
              <a
                key={s.id}
                href={hrefFor({ sort: nextSort(sort, s.id), page: 1 })}
                onClick={handleBoardLink}
                className={`rounded px-2 py-0.5 ${
                  active ? 'text-brand underline' : 'hover:text-ink'
                }`}
              >
                {sortOptionLabel(s.id, sort)}
              </a>
            );
          })}
          <span className="ml-auto">
            {listPending
              ? 'Loading…'
              : `${total} jobs${totalPages > 1 ? ` · showing ${jobs.length} on this page` : ''}`}
          </span>
        </div>
        )}

        {profileLocked && (view === 'priority' || view === 'preferred') && (
          <ProfileRequiredPanel view={view} />
        )}

        {view === 'preferred' && signedIn && (
          <p className="text-sm text-ink-faint">
            Jobs matching the interest areas saved in your profile
            {settingsToken ? (
              <>
                {' '}
                (
                <a href={`/settings/${settingsToken}#preferred`} className="text-brand hover:underline">
                  edit
                </a>
                )
              </>
            ) : null}
            . Open Filters to narrow further by location or salary.
          </p>
        )}

        {view === 'priority' && signedIn && (
          <p className="text-sm text-ink-faint">
            Watched / priority roles only — kept off All jobs. The badge counts priority jobs you
            have not opened yet. Opening a page marks every job on that page as seen.
          </p>
        )}

        {view === 'all' && (
          <p className="text-sm text-ink-faint">
            Showing every scraped job in your selected timeline (priority watched roles live under Priority).
            {signedIn
              ? ' Starting a tailored resume moves a job to Started. Marking it applied moves it to Applied.'
              : q
                ? ' Search narrows results by keyword.'
                : ' Use the search box above to narrow by keyword.'}
          </p>
        )}

        {signedIn && view === 'started' && (
          <p className="text-sm text-ink-faint">
            Jobs where you&apos;ve started tailoring a resume. They stay here until you finish and
            mark them applied.
          </p>
        )}

        {signedIn && view === 'applied' && (
          <p className="text-sm text-ink-faint">
            Jobs you&apos;ve applied to. Update the stage as you hear back — applied, interviewing,
            rejected, or offered. Jobs in the interviewing stage show a prep button below the stage
            dropdown.
          </p>
        )}

        {!signedIn && !profileLocked && !guestBoard && (
          <p className="text-sm text-ink-faint">
            <a href="/sign-in" className="text-brand hover:underline">
              Sign in
            </a>{' '}
            to save tailored resumes, keep applied jobs, and manage digest email preferences.
          </p>
        )}

        {profileLocked ? null : !guestBoard && listPending ? (
          <BoardListSkeleton />
        ) : (
        <div className="space-y-3">
          {displayJobs.length === 0 ? (
            <p className="rounded-2xl border border-line bg-sheet p-8 text-center text-ink-faint shadow-sm">
              {view === 'applied'
                ? stage
                  ? `No jobs in "${STAGE_LABELS[stage]}" yet.`
                  : signedIn
                    ? 'No applied jobs yet. Mark a job after you submit an application.'
                    : 'No applied jobs yet. Mark one on All jobs and it stays here until you leave the board.'
                : view === 'started'
                  ? signedIn
                    ? 'No started applications yet. Open Tailor resume on a job and it will land here until you mark it applied.'
                    : 'No active jobs yet. Mark a job active on All jobs and it stays here until you leave the board.'
                : view === 'preferred'
                  ? signedIn && !preferredCategories.length
                    ? 'Pick interest areas in Profile to fill this tab.'
                    : hasActiveFilters(filters)
                      ? 'No jobs match these filters. Try more interest areas or a wider level.'
                      : 'No jobs match your selected interest areas. Try enabling more categories or loosening other filters.'
                  : view === 'priority'
                    ? filters.priorityOrg || filters.priorityPlace || filters.levels.length || q
                      ? 'No priority jobs match these filters. Clear organization, location, level, or search and try again.'
                      : 'No priority jobs yet. Roles tagged as watched show up here, newest first.'
                  : q
                  ? `No jobs matching "${q}". Try a broader keyword or loosen your filters.`
                  : hasActiveFilters(filters)
                    ? 'No jobs match these filters. Loosen level, location, or pay and try again.'
                    : 'No jobs in this view yet. Run the scraper or check back after the next daily pull.'}
            </p>
          ) : (
            displayJobs
              // Priority/special roles are hidden on All; Applied must still list them.
              .filter(
                (job) =>
                  view === 'priority' ||
                  view === 'preferred' ||
                  view === 'applied' ||
                  view === 'started' ||
                  !job.is_special
              )
              .map((job) => {
              const matchedCategories =
                view === 'preferred' ? matchJobToCategories(job, filters.categories) : [];
              const cardKey = job.isManual ? job.manual_job_id! : String(job.id);
              const showInterviewPrep =
                signedIn && view === 'applied' && job.application_stage === 'interviewing';
              const showFollowUpContacts =
                signedIn &&
                view === 'applied' &&
                isAppliedStage(job.application_stage) &&
                FOLLOW_UP_STAGES.includes(job.application_stage);
              const isNew = view === 'priority' && sessionUnseen.has(job.id);
              const priorityMeta =
                view === 'priority' ? prioritySourceMeta(job.source, job.company) : null;
              const facts = jobCardFacts(job);
              const pay = salaryDisplay(job);
              const organization = job.company?.trim() || priorityMeta?.label || job.source;
              const requirementText = facts.requirements.join(' · ');

              const article = (
              <article
                className={`rounded-2xl border bg-sheet p-5 shadow-[0_1px_0_rgb(26_28_24/0.04),0_14px_32px_-22px_rgb(26_28_24/0.45)] transition hover:border-brand/40 motion-safe:hover:-translate-y-0.5 ${
                  isNew ? 'border-brand/50 bg-brand/5' : 'border-line'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {isNew ? (
                        <span className="rounded-full bg-brand px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-paper">
                          New
                        </span>
                      ) : null}
                      <Link
                        href={jobHref(job)}
                        className="font-[family-name:var(--font-display)] text-xl font-medium tracking-[-0.02em] text-ink hover:text-brand"
                      >
                        {job.title}
                      </Link>
                      {job.is_special && view !== 'priority' && (
                        <span className="rounded-full bg-brand/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand">
                          Priority
                        </span>
                      )}
                      {job.fit_level && (
                        <FitLevelBadge
                          fitLevel={job.fit_level}
                          fitScore={job.fit_score}
                          estimated={job.fit_estimated}
                        />
                      )}
                    </div>
                    <p className="mt-1.5 text-sm font-medium text-brand">
                      {view === 'applied' && job.applied_at
                        ? `Applied ${formatPostedDate(job.applied_at, job.applied_at)}`
                        : view === 'started' && job.applied_at
                          ? `Started ${formatPostedDate(job.applied_at, job.applied_at)}`
                          : `Posted ${formatPostedDate(job.posted_at, job.created_at)}`}
                    </p>
                    {matchedCategories.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {matchedCategories.map((catId) => (
                          <span
                            key={catId}
                            className="rounded-full bg-brand/10 px-2 py-0.5 text-xs text-brand"
                          >
                            {getCategoryLabel(catId)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    {!signedIn && !job.isManual && (view === 'all' || view === 'started' || view === 'applied') && (
                      <div className="mt-2 flex flex-col items-end gap-1">
                        <a
                          href={`/jobs/${job.id}?tab=materials`}
                          className="text-xs font-medium text-brand hover:text-brand"
                        >
                          Tailor resume →
                        </a>
                        {view !== 'applied' && (
                          <button
                            type="button"
                            onClick={() => markGuestApplied(job)}
                            className="text-xs font-medium text-ink-soft hover:text-brand"
                          >
                            I&apos;ve applied
                          </button>
                        )}
                        {view === 'all' && (
                          <button
                            type="button"
                            onClick={() => markGuestActive(job)}
                            className="text-xs font-medium text-ink-soft hover:text-brand"
                          >
                            Mark active
                          </button>
                        )}
                        {guestBoard && (
                          <button
                            type="button"
                            onClick={() => removeGuest(job.id)}
                            className="text-xs text-ink-faint hover:text-ink"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    )}
                    {signedIn && (view === 'all' || view === 'preferred' || view === 'priority') && (
                      <div className="mt-2 flex flex-col items-end gap-1">
                        {view === 'priority' && priorityMeta && (
                          <a
                            href={job.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs font-medium text-ink-soft hover:text-brand"
                          >
                            {priorityMeta.externalCta}
                          </a>
                        )}
                        <a
                          href={tailorHref(job)}
                          className="text-xs font-medium text-brand hover:text-brand"
                        >
                          Tailor resume →
                        </a>
                        {job.isManual ? (
                          <MarkAppliedButton manualJobId={job.manual_job_id} />
                        ) : (
                          <MarkAppliedButton jobId={job.id} />
                        )}
                        {job.isManual ? (
                          <DismissJobButton manualJobId={job.manual_job_id} />
                        ) : (
                          <DismissJobButton jobId={job.id} />
                        )}
                      </div>
                    )}
                    {signedIn && view === 'started' && (
                      <div className="mt-2 flex flex-col items-end gap-2">
                        <a
                          href={tailorHref(job)}
                          className="text-xs font-medium text-brand hover:text-brand"
                        >
                          Continue tailoring →
                        </a>
                        {job.isManual ? (
                          <MarkAppliedButton manualJobId={job.manual_job_id} label="I've applied" />
                        ) : (
                          <MarkAppliedButton jobId={job.id} label="I've applied" />
                        )}
                        <RemoveApplicationButton
                          jobId={job.isManual ? undefined : job.id}
                          manualJobId={job.manual_job_id}
                        />
                      </div>
                    )}
                    {signedIn && view === 'applied' && isAppliedStage(job.application_stage) && (
                      <div className="mt-2 flex flex-col items-end gap-2">
                        <ApplicationStageSelect
                          jobId={job.isManual ? undefined : job.id}
                          manualJobId={job.manual_job_id}
                          stage={job.application_stage}
                          compact
                        />
                        <a
                          href={tailorHref(job)}
                          className="text-xs font-medium text-brand hover:text-brand"
                        >
                          View resume & cover letter →
                        </a>
                        {showFollowUpContacts && <FollowUpContactsTrigger variant="sidebar" />}
                        {job.application_stage === 'interviewing' && (
                          <InterviewPrepTrigger variant="sidebar" />
                        )}
                        <RemoveApplicationButton
                          jobId={job.isManual ? undefined : job.id}
                          manualJobId={job.manual_job_id}
                        />
                      </div>
                    )}
                  </div>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl border border-line bg-paper px-4 py-3 sm:grid-cols-4">
                  <CardFact label="Location" value={facts.location ?? 'Not listed'} empty={!facts.location} />
                  <CardFact label="Level" value={facts.level ?? 'Not stated'} empty={!facts.level} />
                  <CardFact label="Organization" value={organization} />
                  <CardFact label="Pay" value={pay ?? 'Not listed'} empty={!pay} />
                  <div className="col-span-2 grid grid-cols-2 gap-x-4 border-t border-line pt-3 sm:col-span-4">
                    <CardFact
                      label="Requirements"
                      value={requirementText || 'None listed'}
                      empty={!requirementText}
                      align="center"
                    />
                    <CardFact
                      label="Experience"
                      value={facts.experience ?? 'Not stated'}
                      empty={!facts.experience}
                      align="center"
                    />
                  </div>
                  {facts.blurb && (
                    <Link
                      href={jobHref(job)}
                      className="col-span-2 line-clamp-3 text-sm font-normal leading-relaxed text-ink-soft hover:text-ink sm:col-span-4"
                    >
                      {facts.blurb}
                    </Link>
                  )}
                </dl>
                {showFollowUpContacts && <FollowUpContactsExpanded variant="sidebar" />}
                {showInterviewPrep && <InterviewPrepExpanded variant="sidebar" />}
              </article>
              );

              let wrapped = article;
              if (showInterviewPrep) {
                wrapped = (
                  <InterviewPrepProvider
                    jobId={job.isManual ? undefined : job.id}
                    manualJobId={job.manual_job_id}
                    initialPrep={parseStoredInterviewPrep(job.interview_prep)}
                  >
                    {wrapped}
                  </InterviewPrepProvider>
                );
              }
              if (showFollowUpContacts) {
                wrapped = (
                  <FollowUpContactsProvider
                    jobId={job.isManual ? undefined : job.id}
                    manualJobId={job.manual_job_id}
                    companyName={job.company}
                    initialContacts={parseStoredFollowUpContacts(job.follow_up_contacts)}
                  >
                    {wrapped}
                  </FollowUpContactsProvider>
                );
              }

              return <Fragment key={cardKey}>{wrapped}</Fragment>;
            })
          )}
        </div>
        )}

        {!profileLocked && !guestBoard && (
          <Pagination
            page={page}
            totalPages={totalPages}
            total={total}
            hrefForPage={(p) => hrefFor({ page: p })}
            onNavigate={onNavigate}
          />
        )}
      </div>
    </div>
    </>
  );
}
