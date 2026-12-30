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
      'Moved a Wix fantasy-league blog to Next.js with season pages for 23 recaps.',
      'Built a Playwright crawler that remaps old Wix URLs onto clean year routes.',
      'Moved cover images to the Wix CDN after one PNG exceeded 8 MB.',
      'Parsed commissioner writeups into 12 ranked entries with weekly stats.',
      'Matched portraits to rank cards from captions and team-name aliases.',
      'Built a photo crop editor that saves each season\'s crop in the browser.',
      'Added a Safe Mode that hides swears and the league nickname.',
      'Kept scrape files out of the Vercel upload after the first deploy ran large.',
    ],
  },
  {
    match: /scoutdna|scout dna|all 32|fantasy digest|nfl digest|camp.?signal|newsletter pipeline/i,
    bullets: [
      'Built a daily NFL digest that collects beat notes into Postgres.',
      'Composes a weekly 32-team recap with Claude after a Tuesday usage sync.',
      'Holds camp-battle changes until a person approves the proposed move.',
      'Groups near-duplicate beat notes so the weekly recap is not repeating the same story.',
      'Syncs nflverse weekly stats so recap copy can cite usage.',
      'Runs collect on GitHub Actions so ingest continues if the PC is off.',
      'Built a Next.js review screen for rumors and camp notes.',
      'Pages database reads at 1,000 rows so a full roster pull does not get cut off.',
    ],
  },
  {
    match: /apartment hunt|apartment listing|daily apartment|rental site|craigslist|apartments\.com/i,
    bullets: [
      'Built a daily rental scrape that writes new listings into Supabase Postgres and emails a digest.',
      'Scheduled the scrape on GitHub Actions with a real Chrome window so bot checks do not fail the run.',
      'Added a Next.js board to browse and filter listings.',
      'Treats a listing as the same unit on re-scrape and keeps favorite flags.',
      'Lets the digest finish even if one rental site blocks the scrape.',
      'Drops listings with no coordinates when a search radius is set.',
    ],
  },
  {
    match: /channel representative/i,
    bullets: [
      'Grew a 7-person inside sales and applications team covering the Pacific Northwest.',
      'Raised customer retention about 20% with a follow-up cadence and quoting playbook.',
      'Built Power BI dashboards for quoting and win rate so the team could prioritize accounts.',
      'Turned application issues into standard work that channel partners could repeat.',
      'Ran weekly forecast reviews with distributors to flag at-risk orders early.',
    ],
  },
  {
    match: /product data analyst/i,
    bullets: [
      'Structured 500+ product datasets across internal systems.',
      'Raised product page traffic about 80% with cleaner product data.',
      'Built reports for product lifecycle and portfolio reviews.',
      'Raised team productivity about 15% by restructuring reporting workflows.',
    ],
  },
  {
    match: /process engineer/i,
    bullets: [
      'Cut about $2M in cost and 700 labor hours by redesigning a production process.',
      'Built Excel and VBA tools so supervisors could see capacity gaps before the shift started.',
      'Wrote process proposals and walked plant stakeholders through tradeoffs before rollout.',
      'Mapped floor bottlenecks and used the data to sequence changeovers.',
    ],
  },
  {
    match: /draftdna|draft dna|nfl data platform/i,
    bullets: [
      'Built DraftDNA (draftdna.com), a live fantasy site for rankings and mock drafts.',
      'Supports 18 ranking formats across scoring and roster type.',
      'Weighted community ranks so a vendor baseline counts as 100 votes and each signed-in board counts as 1.',
      'Wrote a CPU drafter that fills starter holes late and caps reaches at about one round.',
      'Built multiplayer mocks on Postgres with pick clocks and autodraft.',
      'Mapped draft pick sequences onto 100 named strategy badges.',
      'Ingests Sleeper and nflverse roster files into the same Postgres store.',
      'Added league keepers and weekly pick\'em with row-level security.',
    ],
  },
  {
    match: /job digest|job newsletter/i,
    bullets: [
      'Built a daily job digest that scrapes listings and emails a ranked shortlist.',
      'Wrote parsing and deduping logic so the same posting from multiple boards lands as one job.',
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
