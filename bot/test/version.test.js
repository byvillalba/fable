import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { displayVersion, releaseChannel } from '../src/lib/core/version.js';

const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);
const VERSION = packageJson.version;

test('main shows the released version', () => {
  assert.equal(releaseChannel({ env: {}, branch: 'main' }), 'stable');
  assert.equal(displayVersion({ env: {}, branch: 'main' }), VERSION);
});

test('develop shows a beta version', () => {
  assert.equal(releaseChannel({ env: {}, branch: 'develop' }), 'beta');
  assert.equal(displayVersion({ env: {}, branch: 'develop' }), `${VERSION}-beta`);
});

test('the channel can be forced for a server without Git', () => {
  assert.equal(
    releaseChannel({ env: { FABLE_RELEASE_CHANNEL: 'stable' }, branch: 'develop' }),
    'stable',
  );
  assert.equal(
    displayVersion({ env: { FABLE_RELEASE_CHANNEL: 'stable' }, branch: 'develop' }),
    VERSION,
  );
  assert.equal(
    displayVersion({ env: { FABLE_RELEASE_CHANNEL: 'beta' }, branch: 'main' }),
    `${VERSION}-beta`,
  );
});

test('a checkout without Git falls back to NODE_ENV', () => {
  assert.equal(releaseChannel({ env: { NODE_ENV: 'production' }, branch: '' }), 'stable');
  assert.equal(releaseChannel({ env: {}, branch: '' }), 'beta');
});

test('an existing prerelease suffix is not repeated', () => {
  assert.equal(
    displayVersion({ env: {}, branch: 'develop', baseVersion: '1.0.0' }),
    '1.0.0-beta',
  );
  assert.equal(
    displayVersion({ env: {}, branch: 'main', baseVersion: '1.0.0-beta' }),
    '1.0.0',
  );
});
