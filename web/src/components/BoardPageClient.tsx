'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useAppQueryClient } from '@/lib/query-client';
import type { BoardPayload, BoardView } from '@/lib/board-data';
import { normalizeBoardView } from '@/lib/board-data';
import { boardTabSearch, canonicalBoardSearch } from '@/lib/board-search';
import { saveBoardHref } from '@/lib/board-state';
import { normalizeApplicationStage } from '@/lib/applications';
import { JobBoard } from './JobBoard';
import { BoardSkeleton } from './BoardSkeleton';
import { DigestRunNotice } from './DigestRunNotice';

const TAB_VIEWS: BoardView[] = ['all', 'preferred', 'priority', 'started', 'applied'];

async function fetchBoard(search: string): Promise<BoardPayload> {
  const qs = search ? `?${search}` : '';
  const res = await fetch(`/api/board${qs}`, { credentials: 'same-origin' });
  if (res.status === 401) {
    throw new Error('SIGN_IN_REQUIRED');
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? 'Failed to load jobs');
  }
  return res.json() as Promise<BoardPayload>;
}

function rememberBoardUrl(search: string) {
  const href = search ? `/?${search}` : '/';
  const state = window.history.state as { __NA?: boolean; _N?: boolean } | null;
  // Keep Next from treating this as a navigation. A real route change reloads the page.
  if (state && (state.__NA || state._N)) {
    window.history.replaceState(state, '', href);
  } else {
    window.history.replaceState({ __NA: true }, '', href);
  }
  saveBoardHref(href);
}

export function BoardPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlSearch = searchParams.toString();
  const queryClient = useAppQueryClient();
  const [search, setSearch] = useState(() => canonicalBoardSearch(urlSearch));
  const shellRef = useRef<BoardPayload | null>(null);

  useEffect(() => {
    const cleaned = canonicalBoardSearch(urlSearch);
    setSearch(cleaned);
    if (cleaned !== urlSearch && new URLSearchParams(urlSearch).has('cat')) {
      rememberBoardUrl(cleaned);
    }
  }, [urlSearch]);

  const { data, isPending, isError, error, isPlaceholderData } = useQuery(
    {
      queryKey: ['board', search],
      queryFn: () => fetchBoard(search),
      placeholderData: keepPreviousData,
    },
    queryClient
  );

  if (data) shellRef.current = data;
  const shell = data ?? shellRef.current;
  const signedIn = shell?.signedIn ?? false;

  const prefetchKey = boardTabSearch(
    search,
    normalizeBoardView(new URLSearchParams(search).get('view') ?? undefined)
  );

  useEffect(() => {
    if (!data) return;

    const views = signedIn
      ? TAB_VIEWS
      : TAB_VIEWS.filter((view) => view !== 'applied' && view !== 'started');
    const others = views
      .map((view) => boardTabSearch(prefetchKey, view))
      .filter((key) => key !== prefetchKey);

    let cancelled = false;
    let idleId = 0;
    const cancelIdle =
      typeof requestIdleCallback === 'function'
        ? () => cancelIdleCallback(idleId)
        : () => window.clearTimeout(idleId);

    const prefetchOthers = async () => {
      for (const key of others) {
        if (cancelled) return;
        await queryClient.prefetchQuery({
          queryKey: ['board', key],
          queryFn: () => fetchBoard(key),
        });
      }
    };

    // Wait until this tab is on screen, then warm the rest one at a time so
    // All/Preferred/Priority don't compete with the request the user is waiting on.
    if (typeof requestIdleCallback === 'function') {
      idleId = requestIdleCallback(() => {
        void prefetchOthers();
      }, { timeout: 2500 });
    } else {
      idleId = window.setTimeout(() => {
        void prefetchOthers();
      }, 400);
    }

    return () => {
      cancelled = true;
      cancelIdle();
    };
  }, [data, prefetchKey, signedIn, queryClient]);

  useEffect(() => {
    if (isError && error instanceof Error && error.message === 'SIGN_IN_REQUIRED') {
      router.replace('/sign-in');
    }
  }, [isError, error, router]);

  function selectView(view: BoardView) {
    const next = boardTabSearch(search, view);
    if (next === search) return;
    setSearch(next);
    rememberBoardUrl(next);
  }

  function navigateBoard(href: string) {
    const qs = href.includes('?') ? href.slice(href.indexOf('?') + 1) : '';
    const next = canonicalBoardSearch(qs);
    if (next === search) return;
    setSearch(next);
    rememberBoardUrl(next);
  }

  if (!shell) {
    if (isError) {
      return (
        <p className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
          {error instanceof Error && error.message !== 'SIGN_IN_REQUIRED'
            ? error.message
            : 'Could not load the job board. Try refreshing the page.'}
        </p>
      );
    }
    return <BoardSkeleton />;
  }

  const boardParams = new URLSearchParams(search);
  const activeView = normalizeBoardView(boardParams.get('view') ?? undefined);
  const urlPage = Math.max(1, Number(boardParams.get('page')) || 1);
  const activeStage =
    activeView === 'applied'
      ? normalizeApplicationStage(boardParams.get('stage') ?? undefined)
      : undefined;

  return (
    <div>
      {signedIn ? <DigestRunNotice /> : null}
      <JobBoard
        jobs={data?.jobs ?? []}
        total={data?.total ?? 0}
        page={isPlaceholderData ? urlPage : (data?.page ?? urlPage)}
        totalPages={data?.totalPages ?? shell.totalPages}
        view={activeView}
        stage={data?.stage ?? activeStage}
        sort={data?.sort ?? shell.sort}
        q={data?.q ?? shell.q}
        filters={data?.filters ?? shell.filters}
        signedIn={signedIn}
        priorityJobIds={data?.priorityJobIds ?? shell.priorityJobIds}
        organizations={data?.organizations ?? shell.organizations}
        locations={data?.locations ?? shell.locations}
        preferredCategories={data?.preferredCategories ?? shell.preferredCategories}
        settingsToken={data?.settingsToken ?? shell.settingsToken}
        listPending={!data || isPending || isPlaceholderData}
        onSelectView={selectView}
        onNavigate={navigateBoard}
      />
    </div>
  );
}
