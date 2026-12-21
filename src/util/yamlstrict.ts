import { isAlias, isMap, isScalar, parseDocument, type Node } from 'yaml';

/** A strict-YAML failure. The message carries only a fixed code, never document text (R29). */
export class StrictYamlError extends Error {
  override name = 'StrictYamlError';
}

/**
 * Parse YAML 1.2 (core schema), rejecting aliases/anchors, duplicate keys at any depth and non-scalar keys.
 * `yaml`'s own `uniqueKeys` check is quadratic (8 s for a 20k-entry pnpm lockfile), so uniqueness is
 * checked here with one iterative linear walk. Strips a BOM.
 */
export function parseStrictYaml(content: string): unknown {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const doc = parseDocument(text, { version: '1.2', schema: 'core', merge: false, uniqueKeys: false, strict: true });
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
    if (isMap(n)) {
      const keys = new Set<string>();
      for (const item of n.items) {
        const k = item.key;
        if (!isScalar(k)) throw new StrictYamlError('invalid YAML (NON_SCALAR_KEY)');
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
