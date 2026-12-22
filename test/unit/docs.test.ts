/**
 * Keeps the README and docs honest: the README keeps its hook and its THREAT_MODEL section, offers only
 * version-pinned commands for the npm package, and every relative link or image in README.md, SECURITY.md
 * and docs/*.md points at a file that exists (and, for a link into a markdown file, at a heading it has).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { VERSION } from '../../src/version.js';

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

const BLOB = 'https://github.com/ahmadjehad2000/scriptkitty/blob/main/';
const RAW = 'https://raw.githubusercontent.com/ahmadjehad2000/scriptkitty/main/';

/** Every link and image target: markdown `[x](t)` / `![x](t)`, and HTML `src=` / `href=`. */
function allTargets(md: string): string[] {
  const p = prose(md).replace(/`[^`\n]*`/g, '');
  const out = [...p.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1]!);
  out.push(...[...p.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]!));
  return out;
}

/** The targets without a URL scheme. */
function targets(md: string): string[] {
  return allTargets(md).filter((t) => !/^[a-z][a-z0-9+.-]*:/i.test(t));
}

/** Why `path#hash`, resolved from `base`, does not point at a local file (and heading), or undefined if it does. */
function problem(base: string, path: string, hash: string | undefined): string | undefined {
  const file = join(base, decodeURIComponent(path));
  if (!existsSync(file)) return `no file ${relative(root, file)}`;
  if (hash !== undefined && hash !== '' && file.endsWith('.md') && !anchors(readFileSync(file, 'utf8')).has(hash)) {
    return `no heading #${hash} in ${relative(root, file)}`;
  }
  return undefined;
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

  it('offers the published package only pinned to this version, never floating', () => {
    const spec = `@ahmadjehad2000/scriptkitty@${VERSION}`;
    expect(readme).toContain(`\nnpx --yes ${spec} check --base origin/main\n`);
    expect(readme).toContain(`\nnpm install --save-dev --save-exact --ignore-scripts ${spec}\n`);
    // every npx in a code block runs the installed copy (--no) or downloads exactly this version
    const blocks = [...readme.matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map((m) => m[1]!).join('\n');
    const npx = [...blocks.matchAll(/\bnpx\b.*/g)].map((m) => m[0]);
    expect(npx.length).toBeGreaterThan(0);
    for (const line of npx) {
      expect(line.startsWith('npx --no -- scriptkitty ') || line.startsWith(`npx --yes ${spec} `), line).toBe(true);
    }
    // any install command, npm: specifier or version spec names this version
    for (const m of readme.matchAll(/\b(?:npm|pnpm|yarn|bun) (?:i|install|add)\b[^\n`]*scriptkitty[^\n`]*/g)) expect(m[0]).toContain(spec);
    for (const m of readme.matchAll(/(?:\bnpx (?:--yes )?|npm:)@ahmadjehad2000\/scriptkitty[^\s`]*/g)) expect(m[0]).toContain(spec);
    for (const m of readme.matchAll(/@ahmadjehad2000\/scriptkitty@([^\s/`]+)/g)) expect(m[1]).toBe(VERSION);
    // never the unscoped name npm refused
    expect(readme).not.toMatch(/\bnpx (--yes )?scriptkitty\b|\bscriptkitty@(latest|\^|~)/);
    expect(prose(readme)).not.toMatch(/\b(npm|pnpm|yarn|bun) (i|install|add)\b[^\n]*\sscriptkitty\b/);
  });

  it('no doc still calls the npm package unpublished', () => {
    for (const d of [...DOCS, 'CHANGELOG.md']) expect(read(d), d).not.toMatch(/not (yet )?published yet|will be\s+published as/i);
  });

  it('embeds the demo GIF, which exists and stays small', () => {
    // absolute, because npmjs.com renders the README from the tarball, which has no demo/
    expect(readme).toContain(`src="${RAW}demo/scriptkitty.gif"`);
    const size = statSync(join(root, 'demo', 'scriptkitty.gif')).size;
    expect(size).toBeGreaterThan(10_000);
    expect(size).toBeLessThan(2 * 1024 * 1024);
  });

  it('has no relative link or image, which would break on npmjs.com (same-page #anchors are fine)', () => {
    expect(targets(readme).filter((t) => !t.startsWith('#'))).toEqual([]);
  });

  it('every absolute link into this repository points at a local file and heading', () => {
    const own = allTargets(readme).filter((t) => t.startsWith(BLOB) || t.startsWith(RAW));
    expect(own).toContain(`${BLOB}LICENSE`);
    expect(own).toContain(`${RAW}demo/scriptkitty.gif`);
    const broken: string[] = [];
    for (const t of own) {
      const [path, hash] = t.slice(t.startsWith(BLOB) ? BLOB.length : RAW.length).split('#') as [string, string | undefined];
      const why = path === '' ? 'no path' : problem(root, path, hash);
      if (why !== undefined) broken.push(`${t}: ${why}`);
    }
    expect(broken).toEqual([]);
  });
});

describe('docs/runtimes.md', () => {
  const doc = read('docs/runtimes.md');
  const pkg = JSON.parse(read('package.json')) as { name: string; bin: Record<string, string> };

  it('names the published (scoped) package, pinned to this version, and runs its unchanged scriptkitty command', () => {
    expect(pkg.name).toBe('@ahmadjehad2000/scriptkitty');
    expect(Object.keys(pkg.bin)).toEqual(['scriptkitty']);
    expect(doc).toContain('The npm package is `@ahmadjehad2000/scriptkitty`');
    expect(doc).toContain(`npm install --save-dev --save-exact --ignore-scripts @ahmadjehad2000/scriptkitty@${VERSION}\nnpx --no -- scriptkitty check\n`);
    expect(doc).toContain(`npx --yes @ahmadjehad2000/scriptkitty@${VERSION} check`);
    expect(doc).toContain(`bun add --dev --exact @ahmadjehad2000/scriptkitty@${VERSION}\n`);
    expect(doc).toContain('node_modules/@ahmadjehad2000/scriptkitty/bin/scriptkitty.js');
    // Deno: the explicit <package>@<version>/<bin> form, with every least-privilege flag
    expect(doc).toContain(
      'deno run --no-config --no-prompt \\\n' +
        '  --allow-read --allow-env --allow-sys=homedir --allow-run=git --allow-net=registry.npmjs.org \\\n' +
        `  npm:@ahmadjehad2000/scriptkitty@${VERSION}/scriptkitty check\n`,
    );
    // never the unscoped name npm refused, never a floating version
    expect(doc).not.toMatch(/(npm:|install[^\n]*\s|add[^\n]*\s|npx[^\n]*\s)scriptkitty@/);
    expect(doc).not.toMatch(/@ahmadjehad2000\/scriptkitty@(latest|\^|~)/);
    for (const m of doc.matchAll(/@ahmadjehad2000\/scriptkitty@([^\s/]+)/g)) expect(m[1]).toBe(VERSION);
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
      const why = path === '' ? problem(root, doc, hash) : problem(join(root, dirname(doc)), path, hash);
      if (why !== undefined) broken.push(`${t}: ${why}`);
    }
    expect(broken).toEqual([]);
  });
});
