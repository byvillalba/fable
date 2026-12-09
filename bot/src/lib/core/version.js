/**
 * The version the bot shows.
 *
 * Main is the released build and shows the plain version. Develop and local
 * checkouts show the same version with a `-beta` suffix. FABLE_RELEASE_CHANNEL
 * overrides the detection, so a build without a `.git` folder can still be
 * stable.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const packageJson = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
);

/** The branch of this checkout, or an empty string when there is no Git folder. */
export function currentBranch() {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: new URL('../../../', import.meta.url),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/**
 * `stable` on main, `beta` on develop and for local runs.
 *
 * Order: explicit environment value, Git branch, then NODE_ENV. The last step
 * keeps a copied build stable when the server runs it in production.
 */
export function releaseChannel({ env = process.env, branch = currentBranch() } = {}) {
  const configured = String(env.FABLE_RELEASE_CHANNEL ?? '')
    .trim()
    .toLowerCase();
  if (configured === 'stable' || configured === 'beta') return configured;
  if (branch) return branch === 'main' ? 'stable' : 'beta';
  return env.NODE_ENV === 'production' ? 'stable' : 'beta';
}

/** The version as Discord, the API and the dashboard show it. */
export function displayVersion({
  env = process.env,
  branch = currentBranch(),
  baseVersion = packageJson.version,
} = {}) {
  const base = String(baseVersion ?? '')
    .trim()
    .replace(/-.*$/, '');
  const version = base || '0.0.0';
  return releaseChannel({ env, branch }) === 'beta' ? `${version}-beta` : version;
}
