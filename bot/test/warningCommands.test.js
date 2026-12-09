import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { runWarnCommand, runWarningsCommand } from '../src/lib/moderation/warningCommands.js';
import { WarningStore } from '../src/lib/moderation/warnings.js';

const GUILD = '111111111111111111';
const TARGET = '222222222222222222';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-warning-command-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

function interactionFor(store, { warningsEnabled = true, target = null } = {}) {
  const targetUser = target ?? {
    id: TARGET,
    username: 'target',
    globalName: 'Target',
    bot: false,
  };
  const replies = [];
  return {
    replies,
    interaction: {
      inGuild: () => true,
      client: {
        moderation: {
          stateFor: () => ({
            enabled: true,
            warningsEnabled,
            warningRetentionDays: 30,
          }),
        },
        warnings: store,
        user: { id: 'bot' },
      },
      guild: { id: GUILD, ownerId: 'owner' },
      memberPermissions: { has: () => true },
      user: { id: 'mod', username: 'mod' },
      options: {
        getUser: () => targetUser,
        getMember: () => ({ user: targetUser }),
        getString: () => 'Spam',
      },
      deferReply: async () => {},
      editReply: async (body) => replies.push(body),
    },
  };
}

test('warnings disabled rejects both warning commands before changing data', async () => {
  await withDatabase(async (db) => {
    const store = new WarningStore(db);
    const { interaction, replies } = interactionFor(store, { warningsEnabled: false });

    await runWarnCommand(interaction);
    await runWarningsCommand(interaction);

    assert.equal(replies.length, 2);
    assert.match(JSON.stringify(replies[0].components[0].toJSON()), /Warnings are disabled/);
    assert.match(JSON.stringify(replies[1].components[0].toJSON()), /Warnings are disabled/);
    assert.deepEqual(store.listGuildIds(), []);
  });
});

test('warn stores a warning and warnings shows its count and dates', async () => {
  await withDatabase(async (db) => {
    const store = new WarningStore(db);
    const { interaction, replies } = interactionFor(store);

    await runWarnCommand(interaction);
    const warningReply = replies[0].components[0].toJSON();
    const warningText = JSON.stringify(warningReply);
    assert.match(warningText, /Warning added/);
    assert.match(warningText, /now has \*\*1 warning\*\*/);
    assert.match(warningText, /Spam/);
    assert.equal(store.listForUser(GUILD, TARGET, 30).length, 1);

    await runWarningsCommand(interaction);
    const listText = JSON.stringify(replies.at(-1).components[0].toJSON());
    assert.match(listText, /Warnings for/);
    assert.match(listText, /Count:\*\* 1 warning/);
    assert.match(listText, /Warned:/);
    assert.match(listText, /Deletes:/);
    assert.match(listText, /Spam/);
  });
});
