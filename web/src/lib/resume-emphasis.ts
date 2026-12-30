export type ResumeEmphasis = 'experience' | 'projects' | 'balanced';

const EXPERIENCE_TITLE =
  /\b(crm|customer relationship|sales|account executive|account manager|channel|partnerships?|ticketing|commercial|revenue operations|revops|business development)\b/i;

const PROJECT_TITLE =
  /\b(data engineer|analytics engineer|data scientist|machine learning|ml engineer|software engineer|full[- ]stack|backend|frontend|python developer|etl|data pipeline|platform engineer)\b/i;

const ANALYST_TITLE = /\b(analyst|analytics|business intelligence|\bbi\b)\b/i;

const EXPERIENCE_HINT =
  /\b(crm|salesforce|dynamics|hubspot|ticketing|partnerships?|sponsorship|account management|customer segmentation|sales reporting|stakeholder)\b/gi;

const PROJECT_HINT =
  /\b(python|sql|etl|pipeline|warehouse|spark|airflow|machine learning|tableau|power bi|data model)\b/gi;

function hitCount(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

/** Work-history-led for CRM/sales roles. Project-led for analytics and engineering. */
export function classifyResumeEmphasis(job: {
  title: string;
  description?: string | null;
}): ResumeEmphasis {
  const title = job.title ?? '';
  const blob = `${title}\n${job.description ?? ''}`;
  const titleExperience = EXPERIENCE_TITLE.test(title);
  const titleProjects = PROJECT_TITLE.test(title);

  if (titleExperience && !titleProjects) return 'experience';
  if (titleProjects && !titleExperience) return 'projects';

  if (ANALYST_TITLE.test(title) || titleExperience || titleProjects) {
    const expHits = hitCount(blob, EXPERIENCE_HINT);
    const projHits = hitCount(blob, PROJECT_HINT);
    if (titleExperience && expHits >= projHits) return 'experience';
    if (expHits >= projHits + 2) return 'experience';
    if (/\b(data analyst|analytics)\b/i.test(title)) return 'projects';
    if (projHits >= expHits + 2) return 'projects';
    if (ANALYST_TITLE.test(title)) return 'balanced';
  }

  return 'balanced';
}

export function resumeEmphasisRules(job: {
  title: string;
  description?: string | null;
}): string {
  const emphasis = classifyResumeEmphasis(job);
  const floor =
    'Professional Experience stays a notable section on every resume: at least 6 short Kennametal bullets across the included roles.';

  if (emphasis === 'experience') {
    return `JOB EMPHASIS: work-history-led for "${job.title}".
${floor}
- Lead with Kennametal. Map those bullets to this title and its actual duties.
- Regional Channel Representative: 4-6 bullets. Product Data Analyst: 2-3 bullets when reporting or data quality matters. Process Engineer: 1-2 bullets when operations helps.
- Projects are a sidebar and an interview talking point. One project with 2-3 bullets. A second project with 2 bullets only if it maps tightly and the page still has room.
- Kennametal bullets should outnumber project bullets.`;
  }

  if (emphasis === 'projects') {
    return `JOB EMPHASIS: project-led for "${job.title}".
${floor}
- Lead with the data and analytics projects that match this title and industry.
- Primary project: 4-5 bullets. Second project: 2-3 bullets when it maps to the posting.
- Kennametal still gets at least 6 bullets total. Keep Channel Representative, and add Product Data Analyst or Process Engineer when the posting wants reporting or operations.`;
  }

  return `JOB EMPHASIS: balanced for "${job.title}".
${floor}
- Kennametal: 6-7 bullets across Channel Representative and the supporting role that matches this posting.
- Projects: 1-2 projects, 3-4 bullets on the primary project, 2 on a second if it maps.`;
}
