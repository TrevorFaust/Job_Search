'use client';

import type { QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';

type CachedBoard = {
  jobs?: {
    id: number;
    isManual?: boolean;
    description?: string | null;
    location?: string | null;
  }[];
};

export function useInvalidateBoardCache() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ['board'] });
}

/** Update one card in the open board lists without refetching the whole page. */
export function patchBoardJob(
  queryClient: QueryClient,
  jobId: number,
  patch: { description?: string | null; location?: string | null }
) {
  queryClient.setQueriesData<CachedBoard>({ queryKey: ['board'] }, (current) => {
    if (!current?.jobs?.some((job) => job.id === jobId && !job.isManual)) return current;
    return {
      ...current,
      jobs: current.jobs.map((job) => {
        if (job.id !== jobId || job.isManual) return job;
        return {
          ...job,
          description: patch.description ?? job.description,
          location: patch.location || job.location,
        };
      }),
    };
  });
}
