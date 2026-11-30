import { stripHtml } from './job-description';

export type JobLevel =
  | 'Intern'
  | 'Entry'
  | 'Mid'
  | 'Senior'
  | 'Lead'
  | 'Principal'
  | 'Staff'
  | 'Manager'
  | 'Director'
  | 'Executive';

export const JOB_LEVELS: readonly JobLevel[] = [
  'Intern',
  'Entry',
  'Mid',
  'Senior',
  'Lead',
  'Principal',
  'Staff',
  'Manager',
  'Director',
  'Executive',
];

/** Card label when the posting never names a rank. Also a filter choice. */
export const UNSTATED_LEVEL = 'Not stated';

export type LevelChoice = JobLevel | typeof UNSTATED_LEVEL;

export type JobCardFacts = {
  location: string | null;
  level: JobLevel | null;
  requirements: string[];
  experience: string | null;
  blurb: string | null;
};

const STATE_ABBR: Record<string, string> = {
  alabama: 'AL',
  alaska: 'AK',
  arizona: 'AZ',
  arkansas: 'AR',
  california: 'CA',
  colorado: 'CO',
  connecticut: 'CT',
  delaware: 'DE',
  florida: 'FL',
  georgia: 'GA',
  hawaii: 'HI',
  idaho: 'ID',
  illinois: 'IL',
  indiana: 'IN',
  iowa: 'IA',
  kansas: 'KS',
  kentucky: 'KY',
  louisiana: 'LA',
  maine: 'ME',
  maryland: 'MD',
  massachusetts: 'MA',
  michigan: 'MI',
  minnesota: 'MN',
  mississippi: 'MS',
  missouri: 'MO',
  montana: 'MT',
  nebraska: 'NE',
  nevada: 'NV',
  'new hampshire': 'NH',
  'new jersey': 'NJ',
  'new mexico': 'NM',
  'new york': 'NY',
  'north carolina': 'NC',
  'north dakota': 'ND',
  ohio: 'OH',
  oklahoma: 'OK',
  oregon: 'OR',
  pennsylvania: 'PA',
  'rhode island': 'RI',
  'south carolina': 'SC',
  'south dakota': 'SD',
  tennessee: 'TN',
  texas: 'TX',
  utah: 'UT',
  vermont: 'VT',
  virginia: 'VA',
  washington: 'WA',
  'west virginia': 'WV',
  wisconsin: 'WI',
  wyoming: 'WY',
  'district of columbia': 'DC',
};

const CITY = "(?:St\\.\\s+)?[A-Z][A-Za-z'-]+(?:\\s+(?:St\\.\\s+)?[A-Z][A-Za-z'-]+){0,2}";
const ABBR_STATES = new Set(Object.values(STATE_ABBR));

/** Home city for team boards that often leave the location field empty. */
const TEAM_HOME: Record<string, string> = {
  cardinals: 'Glendale, AZ',
  falcons: 'Atlanta, GA',
  ravens: 'Owings Mills, MD',
  bills: 'Orchard Park, NY',
  panthers: 'Charlotte, NC',
  chicagobears: 'Lake Forest, IL',
  bengals: 'Cincinnati, OH',
  browns: 'Berea, OH',
  cowboys: 'Frisco, TX',
  broncos: 'Englewood, CO',
  lions: 'Detroit, MI',
  packers: 'Green Bay, WI',
  texans: 'Houston, TX',
  colts: 'Indianapolis, IN',
  jaguars: 'Jacksonville, FL',
  chiefs: 'Kansas City, MO',
  raiders: 'Henderson, NV',
  rams: 'Los Angeles, CA',
  dolphins: 'Miami Gardens, FL',
  patriots: 'Foxborough, MA',
  saints: 'New Orleans, LA',
  giants: 'East Rutherford, NJ',
  jets: 'Florham Park, NJ',
  eagles: 'Philadelphia, PA',
  steelers: 'Pittsburgh, PA',
  '49ers': 'Santa Clara, CA',
  seahawks: 'Renton, WA',
  buccaneers: 'Tampa, FL',
  titans: 'Nashville, TN',
  commanders: 'Ashburn, VA',
  'cubs-fo': 'Chicago, IL',
  'cubs-seasonal': 'Chicago, IL',
  bulls: 'Chicago, IL',
  blackhawks: 'Chicago, IL',
  chicagofire: 'Chicago, IL',
  'nfl-league': 'New York, NY',
  'mlb-league': 'New York, NY',
};

const FIELD_BREAK =
  'position type|education level|salary range|job shift|job category|summary|department|reports to|hours|status|job title|duties';

function plain(raw: string) {
  return stripHtml(raw)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function isUselessLocation(value: string) {
  const t = value.trim();
  if (!t || t.length < 2) return true;
  if (/^(n\/?a|na|not listed|location n\/?a|tbd|various|multiple|united states|usa|us|remote \/ us startups)$/i.test(t)) {
    return true;
  }
  return /(?:\$|USD|EUR|GBP)\s*\d|\bper\s+(?:year|hour|month)\b/i.test(t);
}

function shortenPlace(value: string) {
  let place = value.replace(/\s+/g, ' ').trim();
  place = place.replace(/\s+\d{5}(?:-\d{4})?$/, '');
  place = place.replace(/,\s*united states$/i, '');
  place = place.replace(/\s*\((?:in-office|onsite|on-site|remote|hybrid)\)\s*/gi, ' ').trim();
  const fullState = place.match(/^(.*?),\s*([A-Za-z][A-Za-z .]+)$/);
  if (fullState) {
    const abbr = STATE_ABBR[fullState[2].trim().toLowerCase()];
    if (abbr) place = `${fullState[1].trim()}, ${abbr}`;
  }
  return place.replace(/\s{2,}/g, ' ').replace(/[,\s]+$/, '');
}

function cityStateIn(value: string) {
  const match = value.match(new RegExp(`\\b(${CITY}),\\s*([A-Z]{2})\\b`));
  if (!match || !ABBR_STATES.has(match[2])) return null;
  return `${match[1]}, ${match[2]}`;
}

function locationFromText(text: string) {
  const labeled = text.match(
    new RegExp(
      `(?:job\\s+location|location)\\s*:\\s*(.+?)(?=\\s*(?:,\\s*)?(?:${FIELD_BREAK})\\b|$)`,
      'i'
    )
  );
  if (labeled?.[1]) {
    const field = shortenPlace(labeled[1].replace(/^[-–]\s*/, ''));
    const city = cityStateIn(field);
    if (city) return city;
    if (field && !isUselessLocation(field) && field.length <= 60) return field;
  }

  const cityOf = text.match(new RegExp(`\\bcity of (${CITY})`, 'i'));
  if (cityOf) return cityOf[1].replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

  const based = text.match(new RegExp(`\\b(?:based|located|headquartered) in (${CITY}(?:,\\s*[A-Z]{2})?)`));
  if (based) return shortenPlace(based[1]);

  const head = text.slice(0, 500);
  return cityStateIn(head);
}

function resolveLocation(location: string | null | undefined, text: string, source: string) {
  const stored = location?.trim() ? shortenPlace(location) : '';
  if (stored && !isUselessLocation(stored)) {
    return cityStateIn(stored) ?? stored;
  }

  const fromText = locationFromText(text);
  if (fromText) {
    const home = TEAM_HOME[source];
    if (home && home.toLowerCase().startsWith(fromText.toLowerCase())) return home;
    return fromText;
  }

  if (/\bremote\b/i.test(text) && !/\bnot remote\b/i.test(text)) return 'Remote';
  return TEAM_HOME[source] ?? null;
}

function inferLevel(title: string, text: string): JobLevel | null {
  const t = title.toLowerCase();
  if (/\bintern(ship)?\b|\bco-?op\b/.test(t)) return 'Intern';
  if (/\b(vice president|\bvp\b|svp|evp|chief|ceo|cfo|cto|coo|cmo|cio|president)\b/.test(t)) {
    return 'Executive';
  }
  if (/\bdirector\b|\bhead of\b/.test(t)) return 'Director';
  if (/\b(manager|supervisor)\b/.test(t)) return 'Manager';
  if (/\bprincipal\b/.test(t)) return 'Principal';
  if (/\bstaff\b/.test(t)) return 'Staff';
  if (/\blead\b/.test(t)) return 'Lead';
  if (/\b(senior|sr\.?)\b/.test(t)) return 'Senior';
  if (
    /\b(junior|jr\.?|entry|coordinator|representative|associate|assistant)\b/.test(t) ||
    /\b(account|sales) executive\b/.test(t)
  ) {
    return 'Entry';
  }
  if (/\b(engineer|developer|analyst|specialist|designer|scientist|architect)\b/.test(t)) return 'Mid';

  const years = text.match(/\b(\d{1,2})\s*\+?\s*years?\b/i);
  if (!years) return null;
  const n = Number(years[1]);
  if (n <= 2) return 'Entry';
  if (n <= 5) return 'Mid';
  return 'Senior';
}

/** Same rank the board card shows, including "Not stated". */
export function displayedJobLevel(job: {
  title: string;
  description?: string | null;
}): LevelChoice {
  return inferLevel(job.title, plain(job.description ?? '')) ?? UNSTATED_LEVEL;
}

function prettyDegree(raw: string) {
  const value = raw.toLowerCase();
  if (/ph\.?d|doctorate/.test(value)) return 'PhD';
  if (/m\.?b\.?a/.test(value)) return 'MBA';
  if (/m\.?\s?arch/.test(value)) return 'M.Arch';
  if (/b\.?\s?arch/.test(value)) return 'B.Arch';
  if (/master/.test(value)) return "Master's degree";
  if (/bachelor/.test(value)) return "Bachelor's degree";
  if (/associate/.test(value)) return 'Associate degree';
  if (/high school/.test(value)) return 'High school diploma';
  return raw;
}

function requirementsFrom(text: string) {
  const found: string[] = [];
  const degree = text.match(
    /\b(ph\.?d|doctorate|m\.?b\.?a|master'?s(?:\s+degree)?|bachelor'?s(?:\s+degree)?|associate'?s(?:\s+degree)?|m\.?\s?arch|b\.?\s?arch|high school diploma)\b/i
  );
  if (degree) found.push(prettyDegree(degree[1]));

  const cert = text.match(
    /\b(PMP|CPA|CFA|CISSP|SHRM(?:-CP|-SCP)?|PHR|SPHR|Series\s*[67]|CDL|PE|RA|RN|LPN)\b/
  );
  if (cert && found.length < 2) {
    found.push(cert[1].replace(/\s+/g, ' ').toUpperCase());
  } else if (found.length < 2 && /\blicen[sc]ure\b|\blicensed\b/i.test(text)) {
    found.push('License required');
  }

  return found.slice(0, 2);
}

function experienceFrom(text: string): string | null {
  const re =
    /\b(\d{1,2})\s*(\+|plus)?\s*(?:(?:-|–|to)\s*(\d{1,2})\s*(\+|plus)?\s*)?(?:years?|yrs?\.?)\b/gi;
  const hits: { label: string; preferred: boolean }[] = [];
  let match: RegExpExecArray | null;

  while ((match = re.exec(text))) {
    const start = Math.max(0, match.index - 56);
    const end = Math.min(text.length, match.index + match[0].length + 40);
    const before = text.slice(start, match.index).toLowerCase();
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 16).toLowerCase();
    const window = text.slice(start, end).toLowerCase();
    if (/\b(last|past|over the|next|within the|for the past)\s*$/.test(before)) continue;
    if (/^\s*(old|of age)\b/.test(after)) continue;

    const low = Number(match[1]);
    const high = match[3] ? Number(match[3]) : null;
    const aboutExperience =
      /experience|prefer|requir|minimum|at least|qualif|years? (?:in|of|with)|progressive/.test(window);
    if (!aboutExperience) continue;
    if (low > 25 || (high ?? 0) > 30) continue;

    const plus = Boolean(match[2] || match[4]);
    const label = high ? `${low}–${high} years` : plus ? `${low}+ years` : `${low} years`;
    const preferred = /prefer|ideal|nice to have|a plus|bonus/.test(window);
    if (!hits.some((hit) => hit.label === label && hit.preferred === preferred)) {
      hits.push({ label, preferred });
    }
    if (hits.length >= 4) break;
  }

  const required = hits.find((hit) => !hit.preferred);
  const preferred = hits.find((hit) => hit.preferred);
  if (required && preferred && required.label !== preferred.label) {
    return `${required.label} · ${preferred.label} preferred`;
  }
  if (preferred) return `${preferred.label} preferred`;
  return required?.label ?? null;
}

function cardBlurb(text: string) {
  const summaryAt = text.search(/\b(position summary|summary|about the role|the role)\b/i);
  let body = summaryAt >= 0 ? text.slice(summaryAt) : text;
  body = body.replace(/^(position summary|summary|about the role|the role)\b[:\s-]*/i, '');
  const sentences = body
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

  for (const sentence of sentences) {
    if (sentence.length < 60 || (sentence.match(/:/g) || []).length >= 2) continue;
    if (/^(job details|key responsibilities|duties and responsibilities|education level|position type)\b/i.test(sentence)) {
      continue;
    }
    if (/core values|give back to others|great place to work|equal opportunity employer/i.test(sentence)) {
      continue;
    }
    const clipped = sentence.length > 200 ? `${sentence.slice(0, 197).trimEnd()}…` : sentence;
    return clipped;
  }
  return null;
}

export function jobCardFacts(job: {
  title: string;
  location?: string | null;
  description?: string | null;
  source?: string | null;
}): JobCardFacts {
  const text = plain(job.description ?? '');
  const source = job.source ?? '';
  return {
    location: resolveLocation(job.location, text, source),
    level: inferLevel(job.title, text),
    requirements: requirementsFrom(text),
    experience: experienceFrom(text),
    blurb: cardBlurb(text),
  };
}
