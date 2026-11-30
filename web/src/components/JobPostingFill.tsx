'use client';

import { useQuery } from '@tanstack/react-query';
import { patchBoardJob } from '@/lib/board-cache';
import { useAppQueryClient } from '@/lib/query-client';
import { descriptionIsThin } from '@/lib/job-description';

type FilledPosting = {
  description: string;
  location: string | null;
};

type InitialPosting = {
  jobId?: number;
  description: string;
  location: string | null;
  company?: string | null;
};

async function fetchPosting(jobId: number): Promise<FilledPosting> {
  const res = await fetch(`/api/jobs/${jobId}/description`, { cache: 'no-store' });
  if (!res.ok) throw new Error('Could not load the description');
  return res.json() as Promise<FilledPosting>;
}

export function useFilledJobPosting({ jobId, description, location, company }: InitialPosting) {
  const queryClient = useAppQueryClient();
  const thin = jobId != null && descriptionIsThin(description, company);
  const query = useQuery(
    {
      queryKey: ['job-posting', jobId ?? 'manual'],
      enabled: thin,
      staleTime: Infinity,
      retry: false,
      queryFn: async () => {
        const filled = await fetchPosting(jobId!);
        patchBoardJob(queryClient, jobId!, filled);
        return filled;
      },
    },
    queryClient
  );

  return {
    description: query.data?.description || description,
    location: query.data?.location || location,
    loading: thin && query.isPending,
    failed: thin && query.isError,
  };
}

export function JobLocation({ jobId, location, description, company }: InitialPosting) {
  const filled = useFilledJobPosting({ jobId, location, description, company });
  return <>{filled.location ?? 'Not listed'}</>;
}
