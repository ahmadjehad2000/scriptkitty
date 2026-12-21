// R85/R85a: npm's validate-npm-package-name `validForOldPackages`, the rule the registry itself applies to names
// that exist on it (so `_sdk`-style scopes, leading `-`, uppercase, `!` and `'` are all real). Every adapter
// uses this one function for registry names (node_modules/ keys and explicit `name` fields). What it still
// rejects is what could carry markup into a report: brackets, braces, `<>`, spaces and control characters.
const SCOPED = /^(?:@([^/]+?)[/])?([^/]+?)$/;
const BLOCKED = ['node_modules', 'favicon.ico'];

export function isValidPackageName(name: unknown): name is string {
  if (typeof name !== 'string' || name.length === 0) return false;
  // Not part of validForOldPackages (npm only warns), kept from the earlier adapters: no registry name is longer.
  if (name.length > 214) return false;
  if (name.startsWith('.') || name.startsWith('_')) return false;
  if (name.trim() !== name) return false;
  if (BLOCKED.includes(name.toLowerCase())) return false;
  try {
    if (encodeURIComponent(name) === name) return true;
    const m = SCOPED.exec(name);
    return m !== null && m[1] !== undefined && encodeURIComponent(m[1]) === m[1] && encodeURIComponent(m[2]!) === m[2];
  } catch {
    return false; // encodeURIComponent throws URIError on a lone surrogate
  }
}
