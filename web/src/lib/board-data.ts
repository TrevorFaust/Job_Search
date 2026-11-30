import { getAllJobs, getPriorityJobIds, getSubscriberByToken, normalizeSortKey, type JobView, type SortKey } from './queries';
import {
  getAppliedJobExclusions,
  getAppliedJobs,
  getDismissedJobExclusions,
  mergeJobBoardExclusions,
  normalizeApplicationStage,
  type ApplicationStage,
} from './applications';
import { parseJobFilters, type JobFilters } from './filters';
import type { Subscriber } from './queries';
import { getOrCreateUserProfile } from './user-profile';

export type BoardView = 'all' | 'preferred' | 'priority' | 'started' | 'applied';

export type BoardPayload = {
  jobs: JobView[];
  total: number;
  page: number;
  totalPages: number;
  view: BoardView;
  stage?: ApplicationStage;
  sort: SortKey;
  q: string;
  filters: JobFilters;
  signedIn: boolean;
  priorityJobIds: number[];
  organizations: string[];
  locations: string[];
  preferredCategories: string[];
  settingsToken?: string;
};

export function normalizeBoardView(value: string | undefined): BoardView {
  if (value === 'applied') return 'applied';
  if (value === 'started') return 'started';
  if (value === 'preferred') return 'preferred';
  if (value === 'priority') return 'priority';
  return 'all';
}

export function searchParamsToRecord(searchParams: URLSearchParams): Record<string, string | string[]> {
  const record: Record<string, string | string[]> = {};
  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    record[key] = values.length === 1 ? values[0]! : values;
  }
  return record;
}

export async function fetchBoardPayload(
  params: Record<string, string | string[] | undefined>,
  subscriber: Subscriber | null
): Promise<BoardPayload> {
  const signedIn = !!subscriber;
  const view = normalizeBoardView(typeof params.view === 'string' ? params.view : undefined);
  const stage = normalizeApplicationStage(typeof params.stage === 'string' ? params.stage : undefined);
  const sort = normalizeSortKey(typeof params.sort === 'string' ? params.sort : 'date');
  const q = typeof params.q === 'string' ? params.q : '';
  const page = typeof params.page === 'string' ? Math.max(1, Number(params.page) || 1) : 1;
  const filters = parseJobFilters(params);
  const profile = signedIn ? await getOrCreateUserProfile(subscriber!.id) : null;
  const preferredCategories = profile?.preferred_categories ?? [];

  if ((view === 'applied' || view === 'started') && !signedIn) {
    return {
      jobs: [],
      total: 0,
      page: 1,
      totalPages: 1,
      view,
      stage,
      sort,
      q,
      filters,
      signedIn,
      priorityJobIds: [],
      organizations: [],
      locations: [],
      preferredCategories,
    };
  }

  // Preferred interests and priority jobs come from a profile. Guests can open the tabs.
  if (!signedIn && (view === 'priority' || view === 'preferred')) {
    filters.categories = [];
    return {
      jobs: [],
      total: 0,
      page: 1,
      totalPages: 1,
      view,
      stage,
      sort,
      q,
      filters,
      signedIn,
      priorityJobIds: [],
      organizations: [],
      locations: [],
      preferredCategories,
    };
  }

  // Interest areas belong to the Preferred tab. All and Priority ignore them
  // even if an old link still has cat params.
  if (view !== 'preferred') {
    filters.categories = [];
  } else if (!filters.categories.length) {
    filters.categories = preferredCategories;
  }

  if (view === 'preferred' && signedIn && !filters.categories.length) {
    const [priorityJobIds] = await Promise.all([getPriorityJobIds(undefined)]);
    return {
      jobs: [],
      total: 0,
      page: 1,
      totalPages: 1,
      view,
      stage,
      sort,
      q,
      filters,
      signedIn,
      priorityJobIds,
      organizations: [],
      locations: [],
      preferredCategories,
      settingsToken: subscriber?.edit_token,
    };
  }

  const boardExclusions = signedIn
    ? mergeJobBoardExclusions(
        await getAppliedJobExclusions(subscriber!.id),
        await getDismissedJobExclusions(subscriber!.id)
      )
    : undefined;

  const [result, priorityJobIds] = await Promise.all([
    view === 'applied'
      ? getAppliedJobs(subscriber!.id, sort, page, q, filters, stage)
      : view === 'started'
        ? getAppliedJobs(subscriber!.id, sort, page, q, filters, 'started')
        : getAllJobs(
          sort,
          page,
          q,
          filters,
          boardExclusions?.scrapedIds,
          subscriber?.id,
          boardExclusions?.manualIds,
          view === 'priority'
            ? { specialOnly: true }
            : view === 'all'
              ? { excludeSpecial: true }
              : undefined
        ),
    // Match Priority tab visibility: don't count started, applied, or dismissed jobs.
    // Guests never see the badge, so skip the id lookup.
    signedIn ? getPriorityJobIds(boardExclusions?.scrapedIds) : Promise.resolve([]),
  ]);

  return {
    ...result,
    view,
    stage,
    sort,
    q,
    filters,
    signedIn,
    priorityJobIds,
    organizations: result.organizations ?? [],
    locations: result.locations ?? [],
    preferredCategories,
    settingsToken: subscriber?.edit_token,
  };
}

export async function fetchBoardPayloadFromToken(
  params: Record<string, string | string[] | undefined>,
  token?: string
): Promise<BoardPayload> {
  const subscriber = token ? await getSubscriberByToken(token) : null;
  return fetchBoardPayload(params, subscriber);
}
