import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Pulls career and project notes from the local Second Brain vault
 * (and, if that app is running, from its recall API, which refreshes Cursor chats first).
 * Keep the search in sync with Second Brain `src/lib/recall.ts`.
 */

export type BrainExcerpt = {
  label: string;
  excerpt: string;
};

export type BrainPack = {
  source: 'app' | 'vault';
  identity: string;
  excerpts: BrainExcerpt[];
};

const STOP = new Set([
  'about', 'above', 'ability', 'across', 'after', 'against', 'also', 'analytics', 'and', 'application',
  'applications', 'architect', 'architecture', 'are', 'around', 'been', 'being', 'between', 'bonus',
  'build', 'building', 'built', 'business', 'candidate', 'collaboration', 'communication', 'company',
  'could', 'customer', 'customers', 'data', 'design', 'designed', 'developer', 'development', 'during',
  'engineer', 'engineering', 'environment', 'environments', 'experience', 'experiences', 'from', 'have',
  'including', 'into', 'javascript', 'knowledge', 'leadership', 'management', 'manager', 'more', 'most',
  'opportunity', 'other', 'over', 'platform', 'plus', 'preferred', 'principal', 'process', 'processes',
  'product', 'project', 'projects', 'python', 'qualifications', 'react', 'required', 'requirements',
  'responsibilities', 'role', 'roles', 'senior', 'should', 'skills', 'software', 'solutions', 'staff',
  'stakeholder', 'stakeholders', 'strong', 'support', 'system', 'systems', 'team', 'teams', 'technical',
  'technology', 'than', 'that', 'their', 'then', 'they', 'this', 'through', 'tools', 'typescript',
  'under', 'using', 'were', 'what', 'when', 'where', 'which', 'while', 'will', 'with', 'within',
  'without', 'work', 'working', 'would', 'years', 'your', 'search', 'pipeline', 'input', 'query',
  'queries', 'pattern', 'file', 'files', 'content', 'message', 'string', 'model', 'prompt', 'local',
  'production', 'source', 'sources', 'result', 'results', 'function', 'error', 'description',
  'command', 'offset', 'limit', 'path', 'name', 'type', 'text', 'code', 'coding',
]);

const ACRONYM_SKIP = new Set(['ai', 'it', 'us', 'or', 'am', 'pm', 'hr', 'ok', 'id', 'tv', 'pc', 'os', 'ui']);

type Doc = { label: string; text: string; identity: boolean };

let cache: { at: number; key: string; docs: Doc[] } | null = null;

function searchTerms(text: string): string[] {
  const weight = new Map<string, number>();
  const add = (term: string, extra: number) => {
    if (!term || STOP.has(term) || ACRONYM_SKIP.has(term)) return;
    weight.set(term, (weight.get(term) ?? 0) + extra);
  };
  for (const raw of text.match(/\b[A-Z][A-Z0-9]{2,10}\b/g) ?? []) {
    add(raw.toLowerCase(), 4);
  }
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 4) continue;
    add(raw, raw.length >= 7 ? 2 : 1);
  }
  return [...weight.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, 16)
    .map(([term]) => term);
}

function findTerm(haystack: string, term: string, from = 0): number {
  let at = from;
  while (at <= haystack.length) {
    const found = haystack.indexOf(term, at);
    if (found < 0) return -1;
    const before = found === 0 ? ' ' : haystack[found - 1];
    const after = haystack[found + term.length] ?? ' ';
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return found;
    at = found + term.length;
  }
  return -1;
}

function termForms(term: string): string[] {
  if (term.endsWith('s') && term.length > 5) return [term, term.slice(0, -1)];
  return [term];
}

function hasTerm(haystack: string, term: string): boolean {
  return termForms(term).some((form) => findTerm(haystack, form) >= 0);
}

function cleanWindow(raw: string): string {
  return raw
    .replace(/\\n/g, ' ')
    .replace(/\\t/g, ' ')
    .replace(/\\r/g, ' ')
    .replace(/\\"/g, '"')
    .replace(/<user_query>|<\/user_query>/g, ' ')
    .replace(/<timestamp>[^<]*<\/timestamp>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function clipAround(text: string, terms: string[]): string {
  const folded = text.toLowerCase();
  let at = -1;
  for (const term of terms) {
    for (const form of termForms(term)) {
      const found = findTerm(folded, form);
      if (found >= 0 && (at < 0 || found < at)) at = found;
    }
  }
  if (at < 0) return cleanWindow(text).slice(0, 700);
  const from = Math.max(0, at - 280);
  const to = Math.min(text.length, at + 420);
  return cleanWindow(text.slice(from, to)).slice(0, 700);
}

function proseAround(rawSlice: string, terms: string[]): string {
  const bits: string[] = [];
  const pattern = /"text"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(rawSlice))) {
    let text = match[1];
    try {
      text = JSON.parse(`"${match[1]}"`) as string;
    } catch {
      text = match[1];
    }
    const folded = text.toLowerCase();
    if (!terms.some((term) => hasTerm(folded, term))) continue;
    const cleaned = clipAround(text, terms);
    if (cleaned.length > 40) bits.push(cleaned);
  }
  if (bits.length) return bits.join(' ').slice(0, 900);
  return cleanWindow(rawSlice).slice(0, 900);
}

function isIdentityLabel(label: string): boolean {
  const name = label.toLowerCase();
  return name === 'user.md' || name.includes('linkedin') || name.includes('portfolio');
}

function labelFor(root: string, file: string): string {
  const rel = path.relative(root, file).replaceAll('\\', '/');
  const parts = rel.split('/');
  if (parts[0] === 'intake' && parts[1] === 'cursor' && parts[2]) return `cursor/${parts[2]}`;
  if (parts[0] === 'intake' && parts[1]) return `${parts[1]}/${path.basename(file)}`;
  const projectsAt = parts.indexOf('projects');
  if (projectsAt >= 0 && parts[projectsAt + 1]) return `cursor/${parts[projectsAt + 1]}`;
  return rel;
}

function skipFile(rel: string): boolean {
  const name = path.basename(rel).toLowerCase();
  if (name === 'soul.md' || name === 'taste.md' || name === 'index.md' || name === 'manifest.txt') return true;
  const folded = rel.replaceAll('\\', '/').toLowerCase();
  if (folded.includes('/email/') || folded.startsWith('email/')) return true;
  if (folded.includes('/digest/') || folded.startsWith('digest/')) return true;
  return false;
}

function walkDocs(root: string, docs: Doc[]) {
  const pending = [root];
  while (pending.length) {
    const dir = pending.pop();
    if (!dir || !existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'email' || entry.name === 'digest') continue;
        pending.push(full);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (ext !== '.md' && ext !== '.txt' && ext !== '.json' && ext !== '.jsonl') continue;
      const rel = path.relative(root, full);
      if (skipFile(rel)) continue;
      let size = 0;
      try {
        size = statSync(full).size;
      } catch {
        continue;
      }
      if (size < 40 || size > 15_000_000) continue;
      let text = '';
      try {
        text = readFileSync(full, 'utf8');
      } catch {
        continue;
      }
      const label = labelFor(root, full);
      docs.push({ label, text, identity: isIdentityLabel(label) || isIdentityLabel(path.basename(full)) });
    }
  }
}

function vaultRoots(): string[] {
  const home = process.env.USERPROFILE ?? '';
  const candidates = [
    process.env.SECOND_BRAIN_VAULT,
    path.resolve(process.cwd(), '..', 'Second Brain', 'vault'),
    path.resolve(process.cwd(), '..', '..', 'Second Brain', 'vault'),
    home ? path.join(home, 'Desktop', 'Personal Projects', 'Coding', 'Second Brain', 'vault') : '',
  ].filter((item): item is string => Boolean(item));
  const roots: string[] = [];
  for (const candidate of candidates) {
    if (existsSync(candidate) && !roots.includes(path.resolve(candidate))) roots.push(path.resolve(candidate));
  }
  if (home) {
    const live = path.join(home, '.cursor', 'projects');
    if (existsSync(live)) roots.push(live);
  }
  return roots;
}

function loadDocs(roots: string[]): Doc[] {
  const key = roots.join('|');
  if (cache && cache.key === key && Date.now() - cache.at < 5 * 60_000) return cache.docs;
  const docs: Doc[] = [];
  for (const root of roots) walkDocs(root, docs);
  cache = { at: Date.now(), key, docs };
  return docs;
}

function identityText(docs: Doc[]): string {
  const chunks: string[] = [];
  for (const doc of docs) {
    if (!doc.identity) continue;
    const body = cleanWindow(doc.text.replace(/^---[\s\S]*?---/, ' ')).slice(0, 4500);
    if (body.length < 40) continue;
    chunks.push(body);
    if (chunks.join('\n').length > 7000) break;
  }
  return chunks.join('\n\n').slice(0, 7000);
}

export function searchNotes(queries: string[], roots: string[]): BrainPack {
  const terms = searchTerms(queries.join('\n'));
  const docs = loadDocs(roots);
  const identity = identityText(docs);
  const hits: { score: number; anchors: number; label: string; excerpt: string }[] = [];
  const seen = new Set<string>();

  const anchors = terms.filter((term) => term.length >= 5);
  if (terms.length) {
    for (const doc of docs) {
      if (doc.identity) continue;
      const lower = doc.text.toLowerCase();
      const spots: number[] = [];
      for (const term of terms) {
        for (const form of termForms(term)) {
          let from = 0;
          for (let guard = 0; guard < 6; guard += 1) {
            const at = findTerm(lower, form, from);
            if (at < 0) break;
            spots.push(at);
            from = at + form.length;
          }
        }
      }
      if (!spots.length) continue;
      spots.sort((a, b) => a - b);
      const clusters: number[][] = [];
      for (const spot of spots) {
        const last = clusters[clusters.length - 1];
        if (last && spot - last[last.length - 1] < 700) last.push(spot);
        else clusters.push([spot]);
      }
      let best: { score: number; anchors: number; label: string; excerpt: string } | null = null;
      for (const cluster of clusters.slice(0, 8)) {
        const from = Math.max(0, cluster[0] - 500);
        const to = Math.min(doc.text.length, cluster[cluster.length - 1] + 700);
        const excerpt = proseAround(doc.text.slice(from, to), terms);
        if (excerpt.length < 40) continue;
        const folded = excerpt.toLowerCase();
        let score = 0;
        let matchedAnchors = 0;
        for (const term of terms) {
          if (!hasTerm(folded, term)) continue;
          if (term.length >= 5) {
            matchedAnchors += 1;
            score += 12;
          } else score += 4;
        }
        if (anchors.length > 0 && matchedAnchors < 1) continue;
        if (score < 8) continue;
        if (/tool_use|glob_pattern|"pattern"/.test(excerpt)) score -= 14;
        if (/easy apply|must-have skills|experience required|years of hands-on|popular skills|presented by/i.test(excerpt)) {
          continue;
        }
        if (score < 8) continue;
        if (!best || score > best.score) best = { score, anchors: matchedAnchors, label: doc.label, excerpt };
      }
      if (best) {
        const key = best.excerpt.slice(0, 120);
        if (!seen.has(key)) {
          seen.add(key);
          hits.push(best);
        }
      }
    }
  }

  hits.sort((a, b) => b.score - a.score || b.anchors - a.anchors);
  const strong = hits.filter((hit) => hit.anchors >= 2);
  const chosen = (anchors.length >= 3 && strong.length >= 1 ? strong : hits).slice(0, 8);
  return {
    source: 'vault',
    identity,
    excerpts: chosen.map(({ label, excerpt }) => ({ label, excerpt })),
  };
}

export function formatBrainNotes(pack: BrainPack | null): string {
  if (!pack) return '';
  const parts: string[] = [];
  if (pack.identity.trim()) parts.push(`Career and identity notes:\n${pack.identity.trim()}`);
  if (pack.excerpts.length) {
    parts.push(
      pack.excerpts.map((item) => `[${item.label}]\n${item.excerpt}`).join('\n\n')
    );
  }
  return parts.join('\n\n').slice(0, 14000);
}

async function recallViaApp(queries: string[]): Promise<BrainPack | null> {
  const base = (process.env.SECOND_BRAIN_URL || 'http://127.0.0.1:3847').replace(/\/$/, '');
  try {
    const response = await fetch(`${base}/api/recall`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queries }),
      signal: AbortSignal.timeout(12000),
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      identity?: unknown;
      excerpts?: { label?: unknown; excerpt?: unknown }[];
    };
    if (typeof body.identity !== 'string' || !Array.isArray(body.excerpts)) return null;
    const excerpts = body.excerpts
      .map((item) => ({
        label: typeof item.label === 'string' ? item.label : 'note',
        excerpt: typeof item.excerpt === 'string' ? item.excerpt : '',
      }))
      .filter((item) => item.excerpt.trim());
    if (!body.identity.trim() && !excerpts.length) return null;
    return { source: 'app', identity: body.identity, excerpts };
  } catch {
    return null;
  }
}

export async function recallSecondBrain(queries: string[]): Promise<BrainPack | null> {
  const cleaned = queries.map((query) => query.trim()).filter(Boolean);
  if (!cleaned.length) return null;
  const viaApp = await recallViaApp(cleaned);
  if (viaApp) return viaApp;
  const roots = vaultRoots();
  if (!roots.length) return null;
  const pack = searchNotes(cleaned, roots);
  if (!pack.identity.trim() && !pack.excerpts.length) return null;
  return pack;
}
