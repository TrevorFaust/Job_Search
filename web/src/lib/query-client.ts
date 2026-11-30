'use client';

import { QueryClient, QueryClientContext } from '@tanstack/react-query';
import { useContext, useState } from 'react';

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 5 * 60 * 1000,
        gcTime: 30 * 60 * 1000,
        refetchOnWindowFocus: false,
      },
    },
  });
}

let browserQueryClient: QueryClient | undefined;

/** Browser singleton so board invalidation works outside QueryClientProvider (job pages, overlays). */
export function getQueryClient() {
  if (typeof window === 'undefined') {
    return makeQueryClient();
  }
  if (!browserQueryClient) {
    browserQueryClient = makeQueryClient();
  }
  return browserQueryClient;
}

/**
 * The layout provider when this render is inside it.
 * Server renders of client components sometimes run without that context; a
 * fallback client keeps useQuery from throwing and bailing to a client-only render.
 */
export function useAppQueryClient(): QueryClient {
  const contextual = useContext(QueryClientContext);
  const [fallback] = useState(getQueryClient);
  return contextual ?? fallback;
}
