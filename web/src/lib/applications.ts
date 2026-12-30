import { getDb } from './supabase';
import { applyJobFiltersAsync, paginate, sortJobs, BOARD_SCAN_LIMIT, type JobFilters } from './filters';
import { filterByCategories } from './categories';
import { isAtsAudit } from './ats-audit';
import { presentAtsAudit } from './ats-score';
import { fitFromAtsAudit, parseFitLevel, parseFitScore } from './fit-level';
import { getCandidateExperienceCorpus } from './candidate-corpus';
import { hydrateFitLevels } from './job-fit';
import type { Job, JobView, PaginatedJobs, SortKey } from './queries';
import { manualJobToBoardView } from './manual-jobs';
import type { ManualJob } from './manual-jobs';

export const APPLICATION_STAGES = ['applied', 'interviewing', 'rejected', 'offered'] as const;
export type ApplicationStage = (typeof APPLICATION_STAGES)[number];

/** Resume tailoring has begun, but the application has not been submitted. */
export const STARTED_STAGE = 'started' as const;
export type PipelineStage = ApplicationStage | typeof STARTED_STAGE;

export function isAppliedStage(stage: PipelineStage | null | undefined): stage is ApplicationStage {
  return !!stage && stage !== STARTED_STAGE;
}

export type JobApplication = {
  id: string;
  subscriber_id: string;
  job_id: number | null;
  manual_job_id: string | null;
  stage: PipelineStage;
  tailoring_session_id: string | null;
  notes: string;
  interview_prep: Record<string, unknown>;
  follow_up_contacts?: Record<string, unknown>;
  applied_at: string;
  updated_at: string;
};

export const STAGE_LABELS: Record<ApplicationStage, string> = {
  applied: 'Applied',
  interviewing: 'Interviewing',
  rejected: 'Rejected',
  offered: 'Offered',
};

export function normalizeApplicationStage(value: string | undefined): ApplicationStage | undefined {
  if (value && APPLICATION_STAGES.includes(value as ApplicationStage)) {
    return value as ApplicationStage;
  }
  return undefined;
}

export type RoleIdentity = {
  title: string | null;
  company: string | null;
  url: string | null;
  description?: string | null;
};

function normalizeRoleText(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeCompany(value: string | null | undefined): string {
  return normalizeRoleText(value)
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(incorporated|inc|llc|ltd|corp|corporation|company)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Listing URL without tracking query params. Search-result pages are not a specific job. */
export function canonicalListingUrl(url: string | null | undefined): string | null {
  const raw = (url ?? '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    if (!path || path === '/') return null;
    if (host.endsWith('linkedin.com') && path.startsWith('/jobs/search')) return null;
    return `${host}${path}`;
  } catch {
    return null;
  }
}

function textHasCompany(role: RoleIdentity, company: string): boolean {
  if (company.length < 4) return false;
  const text = normalizeCompany(`${role.title ?? ''} ${role.description ?? ''}`);
  return text.includes(company);
}

/** Same role already tracked on Applied, including a second paste of the listing. */
export function rolesMatch(a: RoleIdentity, b: RoleIdentity): boolean {
  const titleA = normalizeRoleText(a.title);
  const titleB = normalizeRoleText(b.title);
  if (!titleA || titleA !== titleB) return false;

  const companyA = normalizeCompany(a.company);
  const companyB = normalizeCompany(b.company);
  if (companyA && companyB && companyA === companyB) return true;

  const urlA = canonicalListingUrl(a.url);
  const urlB = canonicalListingUrl(b.url);
  if (urlA && urlB && urlA === urlB) return true;

  if (companyA && !companyB && textHasCompany(b, companyA)) return true;
  if (companyB && !companyA && textHasCompany(a, companyB)) return true;
  return false;
}

type ApplicationRole = RoleIdentity & {
  id: string;
  stage: PipelineStage;
  jobId: number | null;
  manualJobId: string | null;
};

function asListing(value: unknown): RoleIdentity | null {
  const row = Array.isArray(value) ? value[0] : value;
  if (!row || typeof row !== 'object') return null;
  const listing = row as RoleIdentity;
  return {
    title: listing.title ?? null,
    company: listing.company ?? null,
    url: listing.url ?? null,
    description: listing.description ?? null,
  };
}

async function loadApplicationRoles(subscriberId: string): Promise<ApplicationRole[]> {
  const { data, error } = await getDb()
    .from('job_applications')
    .select(
      'id, stage, job_id, manual_job_id, jobs(title, company, url, description), manual_jobs(title, company, url, description)'
    )
    .eq('subscriber_id', subscriberId);
  if (error) throw error;

  return (data ?? []).map((row) => {
    const listing = asListing(row.manual_jobs) ?? asListing(row.jobs);
    return {
      id: row.id as string,
      stage: row.stage as PipelineStage,
      jobId: (row.job_id as number | null) ?? null,
      manualJobId: (row.manual_job_id as string | null) ?? null,
      title: listing?.title ?? null,
      company: listing?.company ?? null,
      url: listing?.url ?? null,
      description: listing?.description ?? null,
    };
  });
}

async function loadListing(
  subscriberId: string,
  jobId: number | null,
  manualJobId: string | null
): Promise<RoleIdentity | null> {
  const db = getDb();
  if (manualJobId) {
    const { data, error } = await db
      .from('manual_jobs')
      .select('title, company, url, description')
      .eq('id', manualJobId)
      .eq('subscriber_id', subscriberId)
      .maybeSingle();
    if (error) throw error;
    return data;
  }
  if (jobId == null) return null;
  const { data, error } = await db
    .from('jobs')
    .select('title, company, url, description')
    .eq('id', jobId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function dismissListing(
  subscriberId: string,
  jobId: number | null,
  manualJobId: string | null
) {
  if ((jobId == null) === !manualJobId) return;
  const db = getDb();
  let lookup = db.from('dismissed_jobs').select('id').eq('subscriber_id', subscriberId);
  lookup = manualJobId ? lookup.eq('manual_job_id', manualJobId) : lookup.eq('job_id', jobId!);
  const { data: existing, error: lookupError } = await lookup.maybeSingle();
  if (lookupError) throw lookupError;

  const now = new Date().toISOString();
  if (existing) {
    const { error } = await db.from('dismissed_jobs').update({ dismissed_at: now }).eq('id', existing.id);
    if (error) throw error;
    return;
  }

  const { error } = await db.from('dismissed_jobs').insert({
    subscriber_id: subscriberId,
    job_id: jobId,
    manual_job_id: manualJobId,
    dismissed_at: now,
  });
  if (error) throw error;
}

/**
 * Drop Started rows that are a second copy of a job already on Applied
 * (same title and company, or the same listing). Those listings stay off the board.
 */
export async function removeStartedDuplicates(subscriberId: string) {
  const roles = await loadApplicationRoles(subscriberId);
  const applied = roles.filter((role) => role.stage !== STARTED_STAGE);
  const drop = roles.filter(
    (role) => role.stage === STARTED_STAGE && applied.some((other) => rolesMatch(role, other))
  );
  if (!drop.length) return;

  const { error } = await getDb()
    .from('job_applications')
    .delete()
    .eq('subscriber_id', subscriberId)
    .in(
      'id',
      drop.map((role) => role.id)
    );
  if (error) throw error;

  for (const role of drop) {
    await dismissListing(subscriberId, role.jobId, role.manualJobId);
  }
}

async function hasAppliedRole(subscriberId: string, identity: RoleIdentity) {
  const roles = await loadApplicationRoles(subscriberId);
  return roles.some((role) => role.stage !== STARTED_STAGE && rolesMatch(role, identity));
}

export type JobBoardExclusions = {
  scrapedIds: Set<number>;
  manualIds: Set<string>;
};

export type AppliedJobExclusions = JobBoardExclusions;

export function mergeJobBoardExclusions(...sets: JobBoardExclusions[]): JobBoardExclusions {
  const scrapedIds = new Set<number>();
  const manualIds = new Set<string>();
  for (const set of sets) {
    for (const id of set.scrapedIds) scrapedIds.add(id);
    for (const id of set.manualIds) manualIds.add(id);
  }
  return { scrapedIds, manualIds };
}

export async function getAppliedJobExclusions(subscriberId: string): Promise<AppliedJobExclusions> {
  const { data, error } = await getDb()
    .from('job_applications')
    .select('job_id, manual_job_id')
    .eq('subscriber_id', subscriberId);

  if (error) throw error;

  const scrapedIds = new Set<number>();
  const manualIds = new Set<string>();
  for (const row of data ?? []) {
    if (row.job_id != null) scrapedIds.add(row.job_id as number);
    if (row.manual_job_id) manualIds.add(row.manual_job_id as string);
  }
  return { scrapedIds, manualIds };
}

export async function getDismissedJobExclusions(subscriberId: string): Promise<JobBoardExclusions> {
  const { data, error } = await getDb()
    .from('dismissed_jobs')
    .select('job_id, manual_job_id')
    .eq('subscriber_id', subscriberId);

  if (error) throw error;

  const scrapedIds = new Set<number>();
  const manualIds = new Set<string>();
  for (const row of data ?? []) {
    if (row.job_id != null) scrapedIds.add(row.job_id as number);
    if (row.manual_job_id) manualIds.add(row.manual_job_id as string);
  }
  return { scrapedIds, manualIds };
}

/** @deprecated Use getAppliedJobExclusions */
export async function getAppliedJobIds(subscriberId: string): Promise<Set<number>> {
  const { scrapedIds } = await getAppliedJobExclusions(subscriberId);
  return scrapedIds;
}

function filterBySearch(jobs: JobView[], q?: string) {
  const query = typeof q === 'string' ? q.trim() : '';
  if (!query) return jobs;
  const needle = query.toLowerCase();
  return jobs.filter((j) => {
    const haystack = `${j.title} ${j.company ?? ''} ${j.location ?? ''} ${j.description ?? ''}`.toLowerCase();
    return haystack.includes(needle);
  });
}

function toPaginated(jobs: JobView[], page: number): PaginatedJobs {
  const { items, total, page: p, totalPages } = paginate(jobs, page);
  return { jobs: items, total, page: p, totalPages };
}

/** Applied tab sorts by when you applied, not job posted_at / stage. */
function sortAppliedJobs(jobs: JobView[], sort: SortKey): JobView[] {
  if (sort === 'salary_high' || sort === 'salary_low') {
    return sortJobs(jobs, sort, { pinSpecial: false });
  }

  const copy = [...jobs];
  const appliedTime = (job: JobView) =>
    new Date(job.applied_at ?? job.posted_at ?? job.created_at).getTime();

  if (sort === 'date_asc') {
    return copy.sort((a, b) => appliedTime(a) - appliedTime(b));
  }
  return copy.sort((a, b) => appliedTime(b) - appliedTime(a));
}

export async function getAppliedJobs(
  subscriberId: string,
  sort: SortKey,
  page: number,
  q?: string,
  filters?: JobFilters,
  stage?: PipelineStage
): Promise<PaginatedJobs> {
  if (stage === STARTED_STAGE) await removeStartedDuplicates(subscriberId);

  const jobs: JobView[] = [];
  const batchSize = 1000;
  const max = Math.min(BOARD_SCAN_LIMIT, 2_000);
  const resumeText = (await getCandidateExperienceCorpus(subscriberId)) ?? '';

  while (jobs.length < max) {
    const from = jobs.length;
    const to = Math.min(from + batchSize - 1, max - 1);

    let query = getDb()
      .from('job_applications')
      .select(
        'stage, applied_at, interview_prep, follow_up_contacts, tailoring_sessions(gap_analysis, ats_audit), jobs(*), manual_jobs(*)'
      )
      .eq('subscriber_id', subscriberId)
      .order('applied_at', { ascending: false });

    query = stage ? query.eq('stage', stage) : query.neq('stage', STARTED_STAGE);

    const { data, error } = await query.range(from, to);
    if (error) throw error;
    if (!data?.length) break;

    for (const row of data as Record<string, unknown>[]) {
      const interviewPrep = (row.interview_prep as Record<string, unknown>) ?? {};
      const followUpContacts = (row.follow_up_contacts as Record<string, unknown>) ?? {};
      const tailoringSession = row.tailoring_sessions as {
        gap_analysis?: unknown;
        ats_audit?: unknown;
      } | null;
      const manualJob = row.manual_jobs as ManualJob | null;
      const scrapedJob = row.jobs as Job | null;
      const jobTitle = manualJob?.title ?? scrapedJob?.title ?? '';
      const jobDescription = manualJob?.description ?? scrapedJob?.description ?? '';
      const presentedAudit = isAtsAudit(tailoringSession?.ats_audit)
        ? presentAtsAudit(
            tailoringSession.ats_audit,
            { title: jobTitle, description: jobDescription },
            resumeText
          )
        : tailoringSession?.ats_audit;
      const atsFit = fitFromAtsAudit(presentedAudit);
      const fitLevel = atsFit?.fit_level ?? parseFitLevel(tailoringSession?.gap_analysis);
      const fitScore = atsFit?.fit_score ?? parseFitScore(tailoringSession?.gap_analysis);
      // ATS-derived scores are authoritative for Applied — don't let board hydrate overwrite them.
      const fitEstimated = atsFit ? false : undefined;
      if (manualJob) {
        jobs.push({
          ...manualJobToBoardView(manualJob),
          application_stage: row.stage as PipelineStage,
          applied_at: row.applied_at as string,
          interview_prep: interviewPrep,
          follow_up_contacts: followUpContacts,
          fit_level: fitLevel,
          fit_score: fitScore,
          fit_estimated: fitEstimated,
        });
        continue;
      }

      const job = scrapedJob;
      // Keep applied rows even after the board listing expires (6-week TTL).
      // Only skip if the scraped job row is gone entirely.
      if (!job) continue;
      jobs.push({
        ...job,
        application_stage: row.stage as PipelineStage,
        applied_at: row.applied_at as string,
        interview_prep: interviewPrep,
        follow_up_contacts: followUpContacts,
        fit_level: fitLevel,
        fit_score: fitScore,
        fit_estimated: fitEstimated,
      });
    }

    if (data.length < batchSize) break;
  }

  let filtered = filterBySearch(jobs, q);
  if (filters) filtered = await applyJobFiltersAsync(filtered, filters);
  if (filters?.categories.length) filtered = filterByCategories(filtered, filters.categories);
  filtered = sortAppliedJobs(filtered, sort);
  const paginated = toPaginated(filtered, page);
  paginated.jobs = await hydrateFitLevels(subscriberId, paginated.jobs);
  return paginated;
}

export async function getApplicationForJob(subscriberId: string, jobId: number) {
  const { data, error } = await getDb()
    .from('job_applications')
    .select('*')
    .eq('subscriber_id', subscriberId)
    .eq('job_id', jobId)
    .maybeSingle();

  if (error) throw error;
  return data as JobApplication | null;
}

/**
 * Move a job to Started when tailoring begins.
 * Leaves submitted applications (applied and later) untouched.
 */
export async function ensureStartedApplication(input: {
  subscriberId: string;
  jobId: number | null;
  manualJobId: string | null;
  tailoringSessionId: string;
}) {
  const hasJob = input.jobId != null;
  const hasManual = !!input.manualJobId;
  if (hasJob === hasManual) return;

  await removeStartedDuplicates(input.subscriberId);
  const identity = await loadListing(input.subscriberId, input.jobId, input.manualJobId);
  if (identity && (await hasAppliedRole(input.subscriberId, identity))) {
    await dismissListing(input.subscriberId, input.jobId, input.manualJobId);
    return;
  }

  const db = getDb();
  let lookup = db
    .from('job_applications')
    .select('id, stage')
    .eq('subscriber_id', input.subscriberId);
  lookup = input.manualJobId
    ? lookup.eq('manual_job_id', input.manualJobId)
    : lookup.eq('job_id', input.jobId!);

  const { data: existing, error: lookupError } = await lookup.maybeSingle();
  if (lookupError) throw lookupError;

  const now = new Date().toISOString();
  if (existing) {
    if (existing.stage !== STARTED_STAGE) return;
    const { error } = await db
      .from('job_applications')
      .update({
        tailoring_session_id: input.tailoringSessionId,
        updated_at: now,
      })
      .eq('id', existing.id);
    if (error) throw error;
    return;
  }

  const { error } = await db.from('job_applications').insert({
    subscriber_id: input.subscriberId,
    job_id: input.jobId,
    manual_job_id: input.manualJobId,
    stage: STARTED_STAGE,
    tailoring_session_id: input.tailoringSessionId,
    applied_at: now,
    updated_at: now,
  });
  if (error) throw error;
}

export async function getApplicationForManualJob(subscriberId: string, manualJobId: string) {
  const { data, error } = await getDb()
    .from('job_applications')
    .select('*')
    .eq('subscriber_id', subscriberId)
    .eq('manual_job_id', manualJobId)
    .maybeSingle();

  if (error) throw error;
  return data as JobApplication | null;
}
