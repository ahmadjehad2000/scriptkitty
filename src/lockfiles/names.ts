// R85: the npm package-name rules every adapter applies to names it reads from a lockfile (scoped or unscoped,
// at most 214 characters, URL-safe characters only, no leading `.` or `_`), so a name can never carry spaces,
// brackets, braces or markup into a report.
const NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;

export function isValidPackageName(name: string): boolean {
  return name.length <= 214 && NAME.test(name);
}
