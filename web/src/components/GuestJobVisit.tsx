'use client';

import { useState } from 'react';
import { CoverLetterPreview } from '@/components/CoverLetterPreview';
import { JobDescription } from '@/components/JobDescription';
import { ResumePreviewStatic } from '@/components/ResumePreviewStatic';
import { descriptionIsThin } from '@/lib/job-description';
import { guestTailorResume } from '@/lib/guest-tailor';
import type { LlmProvider } from '@/lib/llm-runtime';
import type { ResumeDraft } from '@/lib/resume-template';

type Tab = 'description' | 'materials';
type VisitStatus = 'active' | 'applied' | null;

type Props = {
  jobId: number;
  title: string;
  company: string | null;
  description: string;
  initialTab?: Tab;
};

export function GuestJobVisit({ jobId, title, company, description, initialTab = 'description' }: Props) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [status, setStatus] = useState<VisitStatus>(null);
  const [resumeText, setResumeText] = useState('');
  const [descriptionText, setDescriptionText] = useState('');
  const [provider, setProvider] = useState<LlmProvider>('anthropic');
  const [apiKey, setApiKey] = useState('');
  const [draft, setDraft] = useState<ResumeDraft | null>(null);
  const [coverLetter, setCoverLetter] = useState('');
  const [draftView, setDraftView] = useState<'resume' | 'cover'>('resume');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsDescription = descriptionIsThin(description, company);

  async function tailor() {
    setPending(true);
    setError(null);
    try {
      const result = await guestTailorResume({
        jobId,
        resumeText,
        descriptionText: needsDescription ? descriptionText : undefined,
        provider,
        apiKey,
      });
      setDraft(result.draft);
      setCoverLetter(result.coverLetter);
      setDraftView('resume');
      setApiKey('');
      if (status !== 'applied') setStatus('active');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tailoring failed.');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-6 space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => setTab('materials')}
          className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-paper hover:bg-brand-soft"
        >
          Tailor resume
        </button>
        <button
          type="button"
          onClick={() => setStatus('active')}
          className="rounded-lg border border-line px-4 py-2 text-sm text-ink-soft hover:border-brand hover:text-brand"
        >
          Mark active
        </button>
        <button
          type="button"
          onClick={() => setStatus('applied')}
          className="rounded-lg border border-line px-4 py-2 text-sm text-ink-soft hover:border-brand hover:text-brand"
        >
          I&apos;ve applied
        </button>
      </div>

      {status === 'active' && (
        <p className="text-sm text-ink-soft">
          Active on this page: {title.trim()}. Leaving this page clears it.
        </p>
      )}
      {status === 'applied' && (
        <p className="text-sm text-ink-soft">
          Applied on this page: {title.trim()}. Leaving this page clears it.
        </p>
      )}

      <div>
        <div className="flex flex-wrap gap-1 border-b border-line">
          {(
            [
              ['description', 'Description'],
              ['materials', 'Resume & cover letter'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`relative px-4 py-2.5 text-sm font-medium transition ${
                tab === id
                  ? 'text-brand after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-brand'
                  : 'text-ink-faint hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="mt-6">
          {tab === 'description' &&
            (needsDescription ? (
              <p className="text-sm text-ink-faint">
                This listing has no description yet. Paste it on the resume tab to tailor. It is not saved.
              </p>
            ) : (
              <JobDescription description={description} />
            ))}

          {tab === 'materials' && (
            <div className="space-y-4">
              <p className="text-sm text-ink-faint">
                Tailor {title}
                {company ? ` at ${company}` : ''} on this page. The draft is not saved. Leaving this page clears it.
              </p>
              {!draft && (
                <div className="space-y-4 rounded-xl border border-line bg-paper p-5">
                  <label className="block text-sm text-ink-soft">
                    Your resume
                    <textarea
                      value={resumeText}
                      onChange={(event) => setResumeText(event.target.value)}
                      rows={8}
                      placeholder="Paste the resume you want tailored"
                      className="mt-1.5 w-full rounded-xl border border-line bg-sheet px-3 py-2 text-sm text-ink"
                    />
                  </label>
                  {needsDescription && (
                    <label className="block text-sm text-ink-soft">
                      Job description
                      <textarea
                        value={descriptionText}
                        onChange={(event) => setDescriptionText(event.target.value)}
                        rows={6}
                        placeholder="Paste the posting. It is not saved."
                        className="mt-1.5 w-full rounded-xl border border-line bg-sheet px-3 py-2 text-sm text-ink"
                      />
                    </label>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm text-ink-soft">
                      Provider
                      <select
                        value={provider}
                        onChange={(event) => setProvider(event.target.value as LlmProvider)}
                        className="mt-1.5 w-full rounded-xl border border-line bg-sheet px-3 py-2.5 text-sm text-ink"
                      >
                        <option value="anthropic">Anthropic</option>
                        <option value="openai">OpenAI</option>
                      </select>
                    </label>
                    <label className="block text-sm text-ink-soft">
                      API key
                      <input
                        type="password"
                        value={apiKey}
                        onChange={(event) => setApiKey(event.target.value)}
                        autoComplete="off"
                        placeholder="Used once, then dropped"
                        className="mt-1.5 w-full rounded-xl border border-line bg-sheet px-3 py-2.5 text-sm text-ink"
                      />
                    </label>
                  </div>
                  {error && <p className="text-sm text-brand">{error}</p>}
                  <button
                    type="button"
                    onClick={() => void tailor()}
                    disabled={pending}
                    className="rounded-full bg-brand px-5 py-2.5 text-sm font-semibold text-paper shadow-sm hover:bg-brand-soft disabled:opacity-60"
                  >
                    {pending ? 'Tailoring…' : 'Tailor resume'}
                  </button>
                </div>
              )}

              {draft && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex rounded-lg border border-line bg-sheet p-0.5">
                      <button
                        type="button"
                        onClick={() => setDraftView('resume')}
                        className={`rounded-md px-3 py-1 text-xs font-medium ${
                          draftView === 'resume' ? 'bg-brand text-paper' : 'text-ink-soft'
                        }`}
                      >
                        Resume
                      </button>
                      {coverLetter && (
                        <button
                          type="button"
                          onClick={() => setDraftView('cover')}
                          className={`rounded-md px-3 py-1 text-xs font-medium ${
                            draftView === 'cover' ? 'bg-brand text-paper' : 'text-ink-soft'
                          }`}
                        >
                          Cover letter
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDraft(null);
                        setCoverLetter('');
                      }}
                      className="text-sm text-ink-faint hover:text-ink"
                    >
                      Start over
                    </button>
                  </div>
                  <div className="overflow-x-auto rounded-xl border border-line bg-white">
                    {draftView === 'resume' ? (
                      <ResumePreviewStatic draft={draft} />
                    ) : (
                      <CoverLetterPreview body={coverLetter} onChange={() => {}} readOnly />
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
