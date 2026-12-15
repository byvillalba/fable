/**
 * The version the bot shows.
 *
 * Main is the released build and shows the plain version. Develop and local
 * checkouts show the same version with a `-beta` suffix. FABLE_RELEASE_CHANNEL
 * overrides the detection, so a build without a `.git` folder can still be
 * stable.
 */

import { readFileSync } from 'node:fs';

const packageJson = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
);

/**
 * The branch of this checkout, or an empty string when there is no Git folder.
 *
 * Reads `.git/HEAD` directly. The service user may not own the clone, and Git
 * refuses a repository with a different owner unless it is marked as safe; the
 * plain file has no such restriction.
 */
export function currentBranch() {
  try {
    const head = readFileSync(
      new URL('../../../../.git/HEAD', import.meta.url),
      'utf8',
    ).trim();
    const match = /^ref: refs\/heads\/(.+)$/.exec(head);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

/**
 * `stable` on a production `main` checkout, `beta` everywhere else.
 *
 * A Git checkout follows its branch: any branch other than `main` is beta, and
 * `main` is stable only when NODE_ENV is production. A local `main` run stays
 * beta. FABLE_RELEASE_CHANNEL applies only to a build without a `.git` folder,
 * so a server checkout cannot turn a release into a beta build.
 */
export function releaseChannel({ env = process.env, branch = currentBranch() } = {}) {
  if (branch) {
    if (branch !== 'main') return 'beta';
    return env.NODE_ENV === 'production' ? 'stable' : 'beta';
  }

  const configured = String(env.FABLE_RELEASE_CHANNEL ?? '')
    .trim()
    .toLowerCase();
  if (configured === 'stable' || configured === 'beta') return configured;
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
