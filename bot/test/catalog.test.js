/**
 * Checks that the public command catalog covers every slash command.
 *
 * The catalog must stay current: commands come from the bot, and options and
 * permissions are generated, so a missing description or a stale generated file
 * is a release problem.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadCommands } from '../src/lib/core/commands.js';
import { buildCatalog, readCatalogContent } from '../src/lib/core/catalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const botDir = path.join(__dirname, '..');
const contentDir = path.join(botDir, '../content');

test('the command catalog covers every slash command', async () => {
  const [commands, content] = await Promise.all([
    loadCommands(path.join(botDir, 'src/commands')),
    readCatalogContent(path.join(contentDir, 'commands.json')),
  ]);
  const { groups, missing, stale } = await buildCatalog({ commands, content });

  assert.deepEqual(missing, [], 'every slash command needs an entry in content/commands.json');
  assert.deepEqual(stale, [], 'content/commands.json must not list removed commands');

  const generated = JSON.parse(
    await readFile(path.join(contentDir, 'commands.generated.json'), 'utf8'),
  );
  assert.deepEqual(generated, groups, 'run npm run catalog and commit the result');

  const all = groups.flatMap((group) => group.commands);
  const ban = all.find((command) => command.name === '/ban');
  assert.deepEqual(ban.options, ['user', 'reason', 'delete_messages']);
  assert.equal(ban.permission, 'Ban Members');

  const invites = all.find((command) => command.name === '/invites user');
  assert.deepEqual(invites.options, ['member']);
  assert.equal(invites.permission, undefined);
});
