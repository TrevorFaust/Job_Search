import { ensureJobDescription, needsJobDescription } from '@/lib/fetch-job-description';
import { getJobById } from '@/lib/resume-queries';

type Params = Promise<{ jobId: string }>;

export async function GET(_request: Request, { params }: { params: Params }) {
  const { jobId: jobIdRaw } = await params;
  const jobId = Number(jobIdRaw);
  if (!Number.isFinite(jobId)) {
    return Response.json({ error: 'Invalid job' }, { status: 400 });
  }

  const job = await getJobById(jobId);
  if (!job) return Response.json({ error: 'Not found' }, { status: 404 });

  const filled = needsJobDescription(job) ? await ensureJobDescription(job) : job;
  return Response.json(
    {
      description: filled.description ?? '',
      location: filled.location,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
