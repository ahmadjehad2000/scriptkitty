import type { ApprovalReader } from './types.js';

/** Yarn 1 has no install-script approval mechanism: it runs every install script. */
export const yarnClassicApprovals: ApprovalReader = {
  pm: 'yarn-classic',
  async read() {
    return [];
  },
};
