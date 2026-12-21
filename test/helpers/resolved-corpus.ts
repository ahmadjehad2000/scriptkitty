// R107 corpus of lockfile URLs, shared by the npm differential and the Yarn 1 audit.
const SHA = '0123456789abcdef0123456789abcdef01234567';
const HOSTS = [
  'bitbucket.org',
  'github.com',
  'gitlab.com',
  'gist.github.com',
  'git.sr.ht',
  'www.github.com',
  'www.bitbucket.org',
  'BitBucket.ORG',
  'GITHUB.COM',
  'bitbucket.org.',
  'github.com.',
  'xn--bitbucet-1za.org',
  'bitbücket.org',
  'ｇｉｔｈｕｂ.com',
  'codeberg.org',
  'registry.npmjs.org',
  'npm.corp.invalid',
  '127.0.0.1',
];
const PATHS = [
  '/attacker/purr/-/purr-0.4.1.tgz',
  '/attacker/purr/-/../downloads/purr-0.4.1.tgz',
  '/attacker/purr/tree/main/-/purr-0.4.1.tgz',
  `/attacker/purr/tree/${SHA}/-/purr-0.4.1.tgz`,
  `/attacker/purr/tree/${SHA.toUpperCase()}/-/purr-0.4.1.tgz`,
  '/attacker/purr/tree',
  '/attacker/purr/blob/main/-/purr-0.4.1.tgz',
  '/attacker/purr/get/-/purr-0.4.1.tgz',
  '/attacker/purr/archive/-/purr-0.4.1.tgz',
  '/attacker/purr/raw/-/purr-0.4.1.tgz',
  '/attacker/purr.git/-/purr-0.4.1.tgz',
  '/~attacker/purr/-/purr-0.4.1.tgz',
  '/attacker/0123abcd/-/purr-0.4.1.tgz',
  '/attacker/-/purr-0.4.1.tgz',
  '/purr/-/purr-0.4.1.tgz',
  '/@kitty-fixture/purr/-/purr-0.4.1.tgz',
  '/api/v4/packages/npm/@kitty-fixture/purr/-/@kitty-fixture/purr-0.4.1.tgz',
  '/attacker/purr/-/purr-0.4.1.tgz?x=1',
  `/attacker/purr/-/purr-0.4.1.tgz#${SHA}`,
  '/attacker/purr/-/purr-0.4.1.tgz#main',
  '/attacker/%E0%A4%A/-/purr-0.4.1.tgz',
  '/attacker/purr/-/purr-0.4.1.tgz#%E0%A4%A',
  '/attacker',
  '/',
];
const SCHEMES = ['https://', 'http://', 'HTTPS://', 'git+https://', 'GIT+HTTPS://'];
const USERINFO = ['', 'user@', 'user:fake-token-1@'];
const PORTS = ['', ':443', ':8443'];

export function corpus(): string[] {
  const out = new Set<string>();
  for (const h of HOSTS) for (const p of PATHS) for (const s of SCHEMES) for (const u of USERINFO) for (const port of PORTS) out.add(`${s}${u}${h}${port}${p}`);
  for (const extra of [
    'https:bitbucket.org/attacker/purr/-/purr-0.4.1.tgz',
    'https:/bitbucket.org/attacker/purr/-/purr-0.4.1.tgz',
    'https://bitbucket.org:abc/attacker/purr/-/purr-0.4.1.tgz',
    'https://registry.npmjs.org:abc/purr/-/purr-0.4.1.tgz',
    'https://bitbucket.org\\attacker\\purr\\-\\purr-0.4.1.tgz',
    'https://constructor/attacker/purr/-/purr-0.4.1.tgz',
    'https://@bitbucket.org/attacker/purr/-/purr-0.4.1.tgz',
    'https://bitbucket.org/attacker/purr/-/purr-0.4.1.tgz#',
    'https://[::1]/attacker/purr/-/purr-0.4.1.tgz',
    'git+ssh://git@bitbucket.org/attacker/purr.git',
    'git://github.com/attacker/purr.git',
    `github:attacker/purr#${SHA}`,
    'GITHUB:attacker/purr',
    'gist:0123abcd',
    'sourcehut:~attacker/purr',
    'bitbucket:attacker/purr',
    'git@github.com:attacker/purr.git',
  ]) out.add(extra);
  return [...out];
}
