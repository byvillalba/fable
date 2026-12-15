import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { displayVersion, releaseChannel } from '../src/lib/core/version.js';

const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);
const VERSION = packageJson.version;
const production = { NODE_ENV: 'production' };

test('main on a production server shows the released version', () => {
  assert.equal(releaseChannel({ env: production, branch: 'main' }), 'stable');
  assert.equal(displayVersion({ env: production, branch: 'main' }), VERSION);
});

test('a local main checkout shows a beta version', () => {
  assert.equal(releaseChannel({ env: {}, branch: 'main' }), 'beta');
  assert.equal(displayVersion({ env: {}, branch: 'main' }), `${VERSION}-beta`);
});

test('develop shows a beta version, also in production', () => {
  assert.equal(releaseChannel({ env: {}, branch: 'develop' }), 'beta');
  assert.equal(releaseChannel({ env: production, branch: 'develop' }), 'beta');
  assert.equal(displayVersion({ env: {}, branch: 'develop' }), `${VERSION}-beta`);
});

test('a branch checkout ignores FABLE_RELEASE_CHANNEL', () => {
  assert.equal(
    releaseChannel({ env: { FABLE_RELEASE_CHANNEL: 'stable' }, branch: 'develop' }),
    'beta',
  );
  assert.equal(
    displayVersion({
      env: { FABLE_RELEASE_CHANNEL: 'beta', ...production },
      branch: 'main',
    }),
    VERSION,
  );
});

test('FABLE_RELEASE_CHANNEL can be forced for a server without Git', () => {
  assert.equal(
    releaseChannel({ env: { FABLE_RELEASE_CHANNEL: 'stable' }, branch: '' }),
    'stable',
  );
  assert.equal(
    releaseChannel({ env: { FABLE_RELEASE_CHANNEL: 'beta' }, branch: '' }),
    'beta',
  );
});

test('a checkout without Git falls back to NODE_ENV', () => {
  assert.equal(releaseChannel({ env: production, branch: '' }), 'stable');
  assert.equal(releaseChannel({ env: {}, branch: '' }), 'beta');
});

test('an existing prerelease suffix is not repeated', () => {
  assert.equal(
    displayVersion({ env: {}, branch: 'develop', baseVersion: '1.0.0' }),
    '1.0.0-beta',
  );
  assert.equal(
    displayVersion({ env: production, branch: 'main', baseVersion: '1.0.0-beta' }),
    '1.0.0',
  );
});
