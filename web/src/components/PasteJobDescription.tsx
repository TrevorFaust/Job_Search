'use client';

import { useActionState, useState } from 'react';
import { saveScrapedJobDescription } from '@/lib/resume-actions';

type Props = {
  jobId: number;
  title: string;
  company: string | null;
  url: string;
  intent: 'tailor' | 'save';
  returnTo?: string;
};

export function PasteJobDescription({ jobId, title, company, url, intent, returnTo }: Props) {
  const [state, action, pending] = useActionState(saveScrapedJobDescription, null);
  const [draft, setDraft] = useState('');
  const where = company ? `${title} at ${company}` : title;

  return (
    <section className={intent === 'tailor' ? 'mt-6' : ''}>
      {intent === 'tailor' ? (
        <header className="mb-6">
          <p className="text-xs uppercase tracking-wide text-brand">Tailor resume</p>
          <h1 className="mt-2 font-[family-name:var(--font-display)] text-3xl font-bold text-ink">
            Paste the job description
          </h1>
          <p className="mt-2 text-sm text-ink-faint">
            We couldn&apos;t read this posting from the company site. Paste the description from the
            listing and tailoring will use it.
          </p>
        </header>
      ) : (
        <p className="text-sm text-ink-faint">
          We couldn&apos;t read this posting from the company site. Paste the description and it stays
          on this job.
        </p>
      )}

      <p className="mt-4 text-sm font-medium text-ink">{where}</p>
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1 inline-block text-sm text-brand hover:underline"
        >
          Open the listing ↗
        </a>
      ) : null}

      <form action={action} className="mt-5 space-y-4">
        <input type="hidden" name="jobId" value={jobId} />
        <input type="hidden" name="intent" value={intent} />
        {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
        <label className="block text-sm">
          <span className="text-ink-soft">Full job description</span>
          <textarea
            name="description"
            required
            rows={intent === 'tailor' ? 16 : 12}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Paste the posting — responsibilities, qualifications, and the rest."
            className="mt-1 w-full rounded-lg border border-line bg-sheet px-3 py-2 font-mono text-sm text-ink"
          />
        </label>
        {state?.error ? <p className="text-sm text-red-800">{state.error}</p> : null}
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-paper hover:bg-brand-soft disabled:opacity-60"
        >
          {pending ? 'Saving…' : intent === 'tailor' ? 'Save and start tailoring' : 'Save description'}
        </button>
      </form>
    </section>
  );
}
