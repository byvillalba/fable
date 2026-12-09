import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PermissionsBitField } from 'discord.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import {
  WARNINGS_ACTION_PREFIX,
  handleWarningsComponent,
  isWarningsAction,
  runWarningsCommand,
} from '../src/lib/moderation/index.js';
import { WarningStore } from '../src/lib/moderation/index.js';
import { setupReplyText } from '../src/lib/setup/replies.js';

const GUILD_ID = '111111111111111111';
const TARGET_ID = '222222222222222222';
const MODERATOR_ID = '333333333333333333';

function clientFor(store, { warningsEnabled = true } = {}) {
  return {
    moderation: {
      stateFor: () => ({ enabled: true, warningsEnabled, warningRetentionDays: 30 }),
    },
    warnings: store,
  };
}

function press({ action = 'last', allowed = true } = {}) {
  const replies = [];
  return {
    customId: `${WARNINGS_ACTION_PREFIX}${action}:${TARGET_ID}`,
    guildId: GUILD_ID,
    guild: { id: GUILD_ID },
    user: { id: MODERATOR_ID },
    memberPermissions: {
      has: (flag) => allowed && flag === PermissionsBitField.Flags.ModerateMembers,
    },
    replies,
    inGuild: () => true,
    reply: async (payload) => {
      replies.push(payload);
      return payload;
    },
    update: async (payload) => {
      replies.push(payload);
      return payload;
    },
  };
}

function buttonsOf(payload) {
  const children = payload.components[0].toJSON().components;
  return children.find((child) => child.type === 1)?.components ?? [];
}

async function withStore(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-warnings-'));
  const db = await openDatabase(dir);
  try {
    const store = await new WarningStore(db).load();
    await run(store);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('the store deletes only the newest warning', async () => {
  await withStore(async (store) => {
    const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'one', createdAt: daysAgo(2) });
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'two', createdAt: daysAgo(1) });

    assert.equal(store.removeLatest(GUILD_ID, TARGET_ID, 30), 1);

    const active = store.listForUser(GUILD_ID, TARGET_ID, 30);
    assert.equal(active.length, 1);
    assert.equal(active[0].reason, 'one');
    assert.equal(store.removeLatest(GUILD_ID, TARGET_ID, 30), 1);
    assert.equal(store.removeLatest(GUILD_ID, TARGET_ID, 30), 0);
  });
});

test('the store deletes every warning of one member only', async () => {
  await withStore(async (store) => {
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'one' });
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'two' });
    store.add(GUILD_ID, { userId: 'someone-else', reason: 'three' });

    assert.equal(store.removeAllForUser(GUILD_ID, TARGET_ID), 2);
    assert.equal(store.listForUser(GUILD_ID, TARGET_ID, 30).length, 0);
    assert.equal(store.listForUser(GUILD_ID, 'someone-else', 30).length, 1);
  });
});

test('the panel offers both delete buttons', async () => {
  await withStore(async (store) => {
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'one' });
    const replies = [];
    const interaction = {
      guildId: GUILD_ID,
      guild: { id: GUILD_ID },
      client: clientFor(store),
      user: { id: MODERATOR_ID },
      memberPermissions: {
        has: (flag) => flag === PermissionsBitField.Flags.ModerateMembers,
      },
      inGuild: () => true,
      options: { getUser: () => ({ id: TARGET_ID, username: 'member' }) },
      deferReply: async () => {},
      editReply: async (payload) => {
        replies.push(payload);
        return payload;
      },
      reply: async (payload) => {
        replies.push(payload);
        return payload;
      },
    };

    await runWarningsCommand(interaction);

    const labels = buttonsOf(replies[0]).map((button) => button.label);
    assert.deepEqual(labels, ['Delete last', 'Delete all']);
    assert.equal(buttonsOf(replies[0])[1].style, 4);
  });
});

test('Delete last removes the newest warning and shows the rest', async () => {
  await withStore(async (store) => {
    const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'one', createdAt: daysAgo(2) });
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'two', createdAt: daysAgo(1) });

    const interaction = press({ action: 'last' });
    const handled = await handleWarningsComponent(interaction, clientFor(store));

    assert.equal(handled, true);
    assert.equal(store.listForUser(GUILD_ID, TARGET_ID, 30).length, 1);
    const text = setupReplyText(interaction.replies[0]);
    assert.match(text, /Deleted the last warning/);
    assert.match(text, /\*\*Count:\*\* 1 warning/);
  });
});

test('Delete all removes every warning and disables the buttons', async () => {
  await withStore(async (store) => {
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'one' });
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'two' });

    const interaction = press({ action: 'all' });
    await handleWarningsComponent(interaction, clientFor(store));

    assert.equal(store.listForUser(GUILD_ID, TARGET_ID, 30).length, 0);
    const text = setupReplyText(interaction.replies[0]);
    assert.match(text, /Deleted all 2 warnings/);
    assert.match(text, /No active warnings/);
    assert.equal(buttonsOf(interaction.replies[0]).every((button) => button.disabled), true);
  });
});

test('a member without Moderate Members cannot delete warnings', async () => {
  await withStore(async (store) => {
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'one' });

    const interaction = press({ action: 'all', allowed: false });
    await handleWarningsComponent(interaction, clientFor(store));

    assert.equal(store.listForUser(GUILD_ID, TARGET_ID, 30).length, 1);
    assert.match(setupReplyText(interaction.replies[0]), /Moderate Members/);
  });
});

test('a server with warnings off cannot delete warnings', async () => {
  await withStore(async (store) => {
    store.add(GUILD_ID, { userId: TARGET_ID, reason: 'one' });

    const interaction = press({ action: 'all' });
    await handleWarningsComponent(interaction, clientFor(store, { warningsEnabled: false }));

    assert.equal(store.listForUser(GUILD_ID, TARGET_ID, 30).length, 1);
    assert.match(setupReplyText(interaction.replies[0]), /Warnings are disabled/);
  });
});

test('another custom id is left to the other handlers', async () => {
  assert.equal(isWarningsAction({ customId: 'act:1:1' }), false);
  const handled = await handleWarningsComponent({ customId: 'act:1:1' }, {});
  assert.equal(handled, false);
});
