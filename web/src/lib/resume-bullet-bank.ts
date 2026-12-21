function normalize(text: string) {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function alreadyUsed(existing: string[], candidate: string) {
  const needle = normalize(candidate).slice(0, 48);
  return existing.some((b) => {
    const have = normalize(b);
    return have.includes(needle) || needle.includes(have.slice(0, 48));
  });
}

type BulletPack = {
  match: RegExp;
  bullets: string[];
};

const PACKS: BulletPack[] = [
  {
    match: /practice squad|fantasy-league-blog|fantasy league blog|fantasy blog/i,
    bullets: [
      'Moved a Wix fantasy-league blog to Next.js, with season pages for 23 recaps from 2023-2025.',
      'Built a Playwright crawler that remaps old Wix URLs onto clean year and slug routes.',
      'Moved cover images to the Wix CDN after one PNG exceeded 8 MB.',
      'Parsed commissioner writeups into 12 ranked entries with weekly and quarterly stats.',
      'Matched portraits to rank cards from captions, alt text, and team-name aliases.',
      'Built a photo crop editor that saves each season\'s crop in the browser.',
      'Added a Safe Mode that hides swears and the league nickname.',
      'Kept scrape files out of the Vercel upload after the first deploy ran large.',
    ],
  },
  {
    match: /scoutdna|scout dna|all 32|fantasy digest|nfl digest|camp.?signal|newsletter pipeline/i,
    bullets: [
      'Built a daily NFL digest that collects Reddit, ESPN, YouTube, and podcast notes into Postgres.',
      'Composes a weekly 32-team recap with Claude after a Tuesday usage sync.',
      'Holds camp-battle changes until a person approves the proposed move.',
      'Groups near-duplicate beat notes so the weekly recap is not repeating the same story.',
      'Syncs nflverse rosters, snaps, and weekly stats so recap copy can cite usage.',
      'Runs collect on GitHub Actions as well as the desktop, so ingest continues if the PC is off.',
      'Built a Next.js review screen for rumors, usage, camp notes, and publish.',
      'Pages database reads at 1,000 rows so a full roster pull does not get cut off.',
    ],
  },
  {
    match: /apartment hunt|apartment listing|daily apartment|rental site|craigslist|apartments\.com/i,
    bullets: [
      'Built a daily rental scrape that writes new listings into Supabase Postgres and emails a digest.',
      'Scheduled the scrape on GitHub Actions with a real Chrome window so bot checks do not fail the run.',
      'Added a Next.js board to browse, filter, favorite, and hide listings.',
      'Treats a listing as the same unit on re-scrape, and keeps favorites and hidden flags.',
      'Lets the digest finish even if one rental site blocks the scrape.',
      'Drops listings with no coordinates when a search radius is set.',
    ],
  },
  {
    match: /channel representative/i,
    bullets: [
      'Grew a 7-person inside sales and applications team covering the Pacific Northwest, tying distributor training to weekly Power BI pipeline reviews.',
      'Raised customer retention about 20% by installing a follow-up cadence and quoting playbook for regional distributors.',
      'Built Power BI dashboards for quoting, backlog, and win rate so the team prioritized accounts by margin and activity.',
      'Partnered with plant and product specialists to turn application issues into standard work that channel partners could repeat.',
      'Ran weekly forecast reviews with distributors, reconciling CRM notes against shipments to flag at-risk orders early.',
    ],
  },
  {
    match: /process engineer/i,
    bullets: [
      'Cut about $2M in cost and 700 labor hours by redesigning a production process and locking the new standard into the plant schedule.',
      'Built Excel and VBA tools that scheduled jobs and labor so supervisors could see capacity gaps before the shift started.',
      'Wrote process proposals and walked operations, quality, and sales through tradeoffs so stakeholders signed off before rollout.',
      'Mapped floor bottlenecks, then used the data to sequence changeovers and cut idle time between jobs.',
    ],
  },
  {
    match: /draftdna|draft dna|nfl data platform/i,
    bullets: [
      'Built DraftDNA (draftdna.com), a live fantasy site for 2026 rankings, mocks, leagues, and contests.',
      'Supports 18 ranking formats across scoring, redraft or dynasty, and 1QB or superflex.',
      'Weighted community ranks so a vendor baseline counts as 100 votes and each signed-in board counts as 1.',
      'Wrote a CPU drafter that fills starter holes late and caps reaches at about one round.',
      'Built multiplayer mocks on Postgres, with pick clocks, autodraft, and idle expiry.',
      'Mapped draft pick sequences onto 100 named strategy badges.',
      'Ingests Sleeper, ESPN, and nflverse roster and weekly files into the same Postgres store.',
      'Added league invites, keepers, crowd rankings, and weekly pick\'em with row-level security.',
    ],
  },
  {
    match: /job digest|job newsletter/i,
    bullets: [
      'Built a daily job digest pipeline that scrapes listings, filters by fit and location, and emails a ranked shortlist.',
      'Wrote parsing and deduping logic so the same posting from multiple boards lands as one job instead of noise.',
    ],
  },
  {
    match: /job.?board|job hunt|tailor/i,
    bullets: [
      'Built a personal job board in Next.js that scores listings against a resume corpus and stores tailored drafts per role.',
      'Added one-page Cambria PDF export so each application uses the same template with job-specific bullets.',
    ],
  },
];

export function suggestedBulletsFor(title: string, existingTexts: string[]): string[] {
  const pack = PACKS.find((p) => p.match.test(title));
  if (!pack) return [];
  return pack.bullets.filter((b) => !alreadyUsed(existingTexts, b)).slice(0, 4);
}
