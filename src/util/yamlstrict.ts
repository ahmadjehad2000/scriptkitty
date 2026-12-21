import { isAlias, isMap, isScalar, parseDocument, Scalar, type Node } from 'yaml';

/** A strict-YAML failure. The message carries only a fixed code, never document text (R29). */
export class StrictYamlError extends Error {
  override name = 'StrictYamlError';
}

/**
 * Parse YAML 1.2 (core schema), rejecting aliases/anchors, duplicate keys at any depth and non-scalar keys.
 * `yaml`'s own `uniqueKeys` check is quadratic (8 s for a 20k-entry pnpm lockfile), so uniqueness is
 * checked here with one iterative linear walk. Strips a BOM.
 */
export interface StrictYamlOptions {
  /**
   * Read with the FAILSAFE schema (every scalar a string), as js-yaml's `FAILSAFE_SCHEMA` does for Yarn Berry's
   * `parseSyml` (yarn.lock, .yarnrc.yml). Default: the core schema.
   */
  failsafe?: boolean;
  /**
   * Accept only the YAML subset Yarn Berry itself writes (`stringifySyml`): block mappings whose scalars are
   * single-line plain or JSON-style double-quoted strings (also as `? ` explicit keys), comments, and nothing
   * else: no sequences, flow collections, block scalars, single quotes, multi-line scalars, empty values,
   * document markers, tabs, lone CR, or C0/C1/U+2028/U+2029 characters. On that subset js-yaml and `yaml` read
   * the same thing, so a file accepted here is read identically by Yarn.
   */
  yarnSubset?: boolean;
  /** With `yarnSubset`: also accept block sequences (`stringifySyml` writes arrays as `- item` lines, e.g. in .yarnrc.yml). */
  sequences?: boolean;
  /**
   * With `yarnSubset`: also accept single-line single-quoted scalars (hand-written .yarnrc.yml files use them);
   * js-yaml and `yaml` agree on those: the text between the quotes, `''` read as `'`.
   */
  singleQuotes?: boolean;
}

// R29: codes only. Raw characters Yarn never writes and YAML parsers disagree about (lone CR, NEL, LS, PS, C0/C1).
const SUBSET_BAD_CHAR = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029\ufeff\t]|\r(?!\n)/;
// js-yaml takes any line starting with --- or ... as a document marker, even with no space after it
const SUBSET_DOC_MARKER = /^(?:---|\.\.\.)/m;

/** Throws unless `n` is a scalar Yarn's `stringifySyml` could have written, exactly as `yaml` read it. */
function checkSubsetScalar(n: Scalar, text: string, singleQuotes = false): void {
  const r = n.range;
  if (r === undefined || r === null) throw new StrictYamlError('invalid YAML (SUBSET_SCALAR)');
  const raw = text.slice(r[0], r[1]);
  if (raw.includes('\n') || raw.includes('\r')) throw new StrictYamlError('invalid YAML (SUBSET_MULTILINE)');
  if (n.type === Scalar.PLAIN) {
    if (raw === '' || raw !== n.value) throw new StrictYamlError('invalid YAML (SUBSET_PLAIN)');
  } else if (n.type === Scalar.QUOTE_DOUBLE) {
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      throw new StrictYamlError('invalid YAML (SUBSET_QUOTED)');
    }
    if (typeof v !== 'string' || v !== n.value) throw new StrictYamlError('invalid YAML (SUBSET_QUOTED)');
  } else if (singleQuotes && n.type === Scalar.QUOTE_SINGLE) {
    const ok = raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'") && /^(?:[^']|'')*$/.test(raw.slice(1, -1));
    if (!ok || raw.slice(1, -1).replaceAll("''", "'") !== n.value) throw new StrictYamlError('invalid YAML (SUBSET_QUOTED)');
  } else {
    throw new StrictYamlError('invalid YAML (SUBSET_SCALAR_STYLE)');
  }
}

/**
 * Parse YAML 1.2 (core schema, or failsafe), rejecting aliases/anchors, duplicate keys at any depth and non-scalar keys.
 * `yaml`'s own `uniqueKeys` check is quadratic (8 s for a 20k-entry pnpm lockfile), so uniqueness is
 * checked here with one iterative linear walk. Strips a BOM.
 */
export function parseStrictYaml(content: string, opts: StrictYamlOptions = {}): unknown {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const subset = opts.yarnSubset === true;
  if (subset && SUBSET_BAD_CHAR.test(text)) throw new StrictYamlError('invalid YAML (SUBSET_CHAR)');
  if (subset && SUBSET_DOC_MARKER.test(text)) throw new StrictYamlError('invalid YAML (SUBSET_DOCUMENT_MARKER)');
  const schema = opts.failsafe === true ? 'failsafe' : 'core';
  const doc = parseDocument(text, { version: '1.2', schema, merge: false, uniqueKeys: false, strict: true });
  const err = doc.errors[0];
  if (err !== undefined) throw new StrictYamlError(`invalid YAML (${err.code})`);
  // %YAML / %TAG directives can switch the parser to YAML 1.1 semantics (merge keys, yes/no, octal).
  if (doc.directives.yaml.explicit || Object.keys(doc.directives.tags).some((k) => k !== '!' && k !== '!!')) {
    throw new StrictYamlError('invalid YAML (DIRECTIVE)');
  }
  const stack: unknown[] = [doc.contents];
  while (stack.length > 0) {
    const n = stack.pop() as Node | null;
    if (n === null || n === undefined) continue;
    if (isAlias(n)) throw new StrictYamlError('invalid YAML (ALIAS)');
    // explicit tags (!!set, !!omap, !!binary, !!str 1 ...) change the JS value shape or key identity
    if ((n as { tag?: string }).tag !== undefined) throw new StrictYamlError('invalid YAML (TAG)');
    if (subset && (n as { anchor?: string }).anchor !== undefined) throw new StrictYamlError('invalid YAML (SUBSET_ANCHOR)');
    if (subset && isScalar(n)) checkSubsetScalar(n, text, opts.singleQuotes === true);
    if (isMap(n)) {
      if (subset && n.flow === true) throw new StrictYamlError('invalid YAML (SUBSET_FLOW)');
      const keys = new Set<string>();
      for (const item of n.items) {
        const k = item.key;
        if (!isScalar(k)) throw new StrictYamlError('invalid YAML (NON_SCALAR_KEY)');
        if (subset) {
          if (k.anchor !== undefined) throw new StrictYamlError('invalid YAML (SUBSET_ANCHOR)');
          checkSubsetScalar(k, text, opts.singleQuotes === true);
          // `key:` with nothing after it: js-yaml reads null, `yaml` (failsafe) an empty string
          if (item.value === null || item.value === undefined) throw new StrictYamlError('invalid YAML (SUBSET_EMPTY)');
        }
        // js-yaml (pnpm) merges `<<` even where this parser does not
        if (k.value === '<<') throw new StrictYamlError('invalid YAML (MERGE_KEY)');
        if ((k as { tag?: string }).tag !== undefined) throw new StrictYamlError('invalid YAML (TAG)');
        // identity is the JS property name the key collapses to (null -> '', 1 and '1' collide)
        const id = k.value === null ? '' : String(k.value);
        if (keys.has(id)) throw new StrictYamlError('invalid YAML (DUPLICATE_KEY)');
        keys.add(id);
        stack.push(item.value);
      }
    } else if (!isScalar(n) && 'items' in n && Array.isArray((n as { items: unknown[] }).items)) {
      if (subset && (opts.sequences !== true || (n as { flow?: boolean }).flow === true)) throw new StrictYamlError('invalid YAML (SUBSET_SEQUENCE)');
      for (const it of (n as { items: unknown[] }).items) stack.push(it);
    }
  }
  try {
    return doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new StrictYamlError('invalid YAML (ALIAS)');
  }
}

export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
