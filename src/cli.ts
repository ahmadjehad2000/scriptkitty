import { VERSION } from './version.js';

export interface Io {
  stdout(s: string): void;
  stderr(s: string): void;
  cwd: string;
  env: Record<string, string | undefined>;
}

export function defaultIo(): Io {
  return {
    stdout: (s) => {
      process.stdout.write(s);
    },
    stderr: (s) => {
      process.stderr.write(s);
    },
    cwd: process.cwd(),
    env: process.env,
  };
}

const HELP = `scriptkitty ${VERSION}

Usage: scriptkitty <command> [options]

Options:
  --version   print the version
  --help      print this help
`;

export async function main(argv: string[], io: Io = defaultIo()): Promise<number> {
  const first = argv[0];
  if (first === '--version') {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (first === undefined || first === '--help' || first === '-h') {
    io.stdout(HELP);
    return 0;
  }
  io.stderr(`unknown command: ${first}\n`);
  return 2;
}
