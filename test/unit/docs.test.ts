/**
 * Keeps the README and docs honest: the README keeps its hook and its THREAT_MODEL section, offers no install
 * command for a package that is not published yet, and every relative link or image in README.md, SECURITY.md
 * and docs/*.md points at a file that exists (and, for a link into a markdown file, at a heading it has).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8');
const DOCS = [
  'README.md',
  'SECURITY.md',
  ...readdirSync(join(root, 'docs'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/${f}`),
];

/** The text outside fenced code blocks. */
function prose(md: string): string {
  return md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '');
}

/** GitHub's heading anchors: lowercase, drop punctuation except `-` and `_`, spaces to `-`, `-1`… for repeats. */
function anchors(md: string): Set<string> {
  const out = new Set<string>();
  const seen = new Map<string, number>();
  for (const m of prose(md).matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*#*$/gm)) {
    const text = m[1]!.replace(/<[^>]+>/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    const slug = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .replace(/ /g, '-');
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    out.add(n === 0 ? slug : `${slug}-${n}`);
  }
  return out;
}

/** Relative link and image targets: markdown `[x](t)` / `![x](t)`, and HTML `src=` / `href=`. */
function targets(md: string): string[] {
  const p = prose(md).replace(/`[^`\n]*`/g, '');
  const out = [...p.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1]!);
  out.push(...[...p.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]!));
  return out.filter((t) => !/^[a-z][a-z0-9+.-]*:/i.test(t));
}

describe('README', () => {
  const readme = read('README.md');

  it('keeps its hook and its THREAT_MODEL section with the three parts', () => {
    expect(readme).toContain('**Your allowlist trusts the name. scriptkitty checks the code.**');
    const tm = readme.split(/^## THREAT_MODEL$/m);
    expect(tm).toHaveLength(2);
    const section = tm[1]!.split(/^## /m)[0]!;
    for (const part of ['**It catches**', '**It does *not* catch**', '**Network use**']) expect(section).toContain(part);
    expect(section).toContain('Code loaded *by* the launched file');
  });

  it('THREAT_MODEL says detection needs a pin or a base, and what happens without either', () => {
    const catches = readme.split(/^## THREAT_MODEL$/m)[1]!.split('**It does *not* catch**')[0]!;
    expect(catches).toContain('against a **pin** in `scriptkitty.lock.json` or against a **base** (`--base <ref>`');
    expect(catches).toContain('Without either, only pinned digests are enforced.');
    expect(catches).toContain('`--fail-on` still exits 0');
    // every catch that depends on the base says so
    for (const line of catches.split('\n').filter((l) => l.startsWith('- ') && /new scripted|approves|committed|allowlist/.test(l))) {
      expect(line).toMatch(/^- With `--base`:/);
    }
    expect(readme).toContain('Always pass `--base`.');
    expect(read('docs/usage.md')).toContain('only pinned digests are enforced');
  });

  it('offers no install command for the unpublished package, and says so', () => {
    expect(prose(readme)).not.toMatch(/\b(npm|pnpm|yarn|bun) (i|install|add)\b[^\n]*\bscriptkitty\b/);
    expect(readme).not.toMatch(/\bnpx (--yes )?scriptkitty\b/);
    expect(readme).toMatch(/after the first release/i);
  });

  it('embeds the demo GIF, which exists and stays small', () => {
    expect(readme).toContain('src="demo/scriptkitty.gif"');
    const size = statSync(join(root, 'demo', 'scriptkitty.gif')).size;
    expect(size).toBeGreaterThan(10_000);
    expect(size).toBeLessThan(2 * 1024 * 1024);
  });
});

describe('docs/why.md', () => {
  const why = read('docs/why.md');

  it('every citation names a listed source, and every source has a link', () => {
    const sources = why.split(/^## Sources$/m)[1]!;
    const listed = new Map([...sources.matchAll(/^(\d+)\. ([^\n]+)\n\s+<(https:\/\/[^>]+)>$/gm)].map((m) => [m[1]!, m[3]!]));
    expect(listed.size).toBeGreaterThan(0);
    expect([...sources.matchAll(/^\d+\. /gm)]).toHaveLength(listed.size);
    const cited = new Set([...why.matchAll(/\[\[(\d+)\]\]\(#sources\)/g)].map((m) => m[1]!));
    expect([...cited].sort()).toEqual([...listed.keys()].sort());
  });
});

describe('relative links', () => {
  it('finds links to check', () => {
    expect(DOCS.flatMap((d) => targets(read(d))).length).toBeGreaterThan(20);
  });

  it('the anchor rule matches GitHub on our headings', () => {
    expect(anchors('## THREAT_MODEL\n## Why two stages\n## What `--deep` adds\n## Getting SCRIPTKITTY_SHA256\n## Node.js')).toEqual(
      new Set(['threat_model', 'why-two-stages', 'what---deep-adds', 'getting-scriptkitty_sha256', 'nodejs']),
    );
  });

  it.each(DOCS)('%s: every relative link resolves', (doc) => {
    const broken: string[] = [];
    for (const t of targets(read(doc))) {
      const [path, hash] = t.split('#') as [string, string | undefined];
      const file = path === '' ? join(root, doc) : join(root, dirname(doc), decodeURIComponent(path));
      if (!existsSync(file)) {
        broken.push(`${t}: no file ${relative(root, file)}`);
        continue;
      }
      if (hash !== undefined && hash !== '' && file.endsWith('.md') && !anchors(readFileSync(file, 'utf8')).has(hash)) {
        broken.push(`${t}: no heading #${hash} in ${relative(root, file)}`);
      }
    }
    expect(broken).toEqual([]);
  });
});
