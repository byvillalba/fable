import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Every module starts with a short header that says what it is and what it is
 * responsible for. The list below is the last part of the migration: remove a
 * line when the file gets its header. The goal is an empty set.
 */
const PENDING = new Set([
  'lib/actions/index.js',
  'lib/applications/constants.js',
  'lib/applications/flow.js',
  'lib/applications/modal/constants.js',
  'lib/applications/modal/normalize.js',
  'lib/applications/modal/render.js',
  'lib/applications/normalize.js',
  'lib/applications/review.js',
  'lib/applications/store.js',
  'lib/dynamicSlowMode/index.js',
  'lib/invites/index.js',
  'lib/joinRoles/index.js',
  'lib/messages/constants.js',
  'lib/messages/messageLink.js',
  'lib/messages/normalize.js',
  'lib/messages/store.js',
  'lib/moderation/index.js',
  'lib/moderation/warningCommands.js',
  'lib/monitoring/actions.js',
  'lib/monitoring/classify.js',
  'lib/monitoring/constants.js',
  'lib/monitoring/normalize.js',
  'lib/monitoring/review.js',
  'lib/monitoring/rows.js',
  'lib/monitoring/store.js',
  'lib/presence/index.js',
  'lib/roleSelection/constants.js',
  'lib/roleSelection/interactions.js',
  'lib/roleSelection/payload.js',
  'lib/roleSelection/render.js',
  'lib/roleSelection/store.js',
  'lib/security/checks.js',
  'lib/security/enforcer.js',
  'lib/security/panels.js',
  'lib/security/store.js',
  'lib/security/tracker.js',
  'lib/settings/index.js',
  'lib/shared/components.js',
  'lib/shared/componentsV2.js',
  'lib/shared/embedV2.js',
  'lib/team/index.js',
  'lib/team/linkChannel.js',
  'lib/voiceChannels/manager.js',
  'lib/voiceChannels/naming.js',
  'lib/voiceChannels/store.js',
  'lib/welcome/index.js',
]);

const srcDir = fileURLToPath(new URL('../src/', import.meta.url));

async function walk(dir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const relative = (file) => path.relative(srcDir, file).split(path.sep).join('/');

test('every module starts with a purpose header', async () => {
  const missing = [];
  for (const file of await walk(srcDir)) {
    const rel = relative(file);
    if (PENDING.has(rel)) continue;

    const source = await readFile(file, 'utf8');
    if (!source.startsWith('/**')) {
      missing.push(`${rel}: no header`);
      continue;
    }
    const end = source.indexOf('*/');
    if (end < 0) {
      missing.push(`${rel}: unclosed header`);
      continue;
    }
    const header = source.slice(0, end);
    // One purpose line is the minimum. A second line is for the trap, the
    // ordering rule or the ownership boundary - not for repeating the name.
    const lines = header.split('\n').filter((line) => /^\s*\*\s+\S/.test(line));
    if (!lines.length) missing.push(`${rel}: header has no description`);
    if (/@author|@version/.test(header)) {
      missing.push(`${rel}: drop @author/@version, the repository tracks history`);
    }
  }
  assert.deepEqual(missing, []);
});

test('the pending list only names files that still exist', async () => {
  const files = new Set((await walk(srcDir)).map(relative));
  for (const rel of PENDING) {
    assert.ok(files.has(rel), `${rel} no longer exists, remove it from PENDING`);
  }
});
