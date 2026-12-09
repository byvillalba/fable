import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { MessageFlags } from 'discord.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import {
  CANDY_INFO_ID,
  CrossChannelTracker,
  SecurityEnforcer,
  SecurityStore,
  candyInfoPayload,
  candyPanelContainer,
  countImageAttachments,
  isNewAccount,
  messageFingerprint,
} from '../src/lib/security/index.js';

const GUILD = '111111111111111111';
const CHANNEL = '222222222222222222';
const OTHER_CHANNEL = '333333333333333333';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-security-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

function user(overrides = {}) {
  return {
    id: '444444444444444444',
    username: 'spammer',
    tag: 'spammer#0001',
    bot: false,
    createdTimestamp: Date.now() - 60 * 60 * 1000,
    send: async () => {},
    ...overrides,
  };
}

function member(overrides = {}) {
  const guild = {
    id: GUILD,
    name: 'Test Server',
    ownerId: '999999999999999999',
    bans: { remove: async () => {} },
    ...overrides.guild,
  };
  return {
    id: user().id,
    guild,
    user: user(),
    bannable: true,
    kickable: true,
    moderatable: true,
    joinedTimestamp: Date.now() - 60 * 60 * 1000,
    isCommunicationDisabled: () => false,
    ban: async () => {},
    kick: async () => {},
    timeout: async () => {},
    ...overrides,
  };
}

function message(overrides = {}) {
  const nextMember = overrides.member ?? member();
  return {
    guild: nextMember.guild,
    channelId: CHANNEL,
    author: nextMember.user,
    member: nextMember,
    content: 'hello',
    attachments: new Map(),
    createdTimestamp: Date.now(),
    partial: false,
    delete: async () => {},
    ...overrides,
  };
}

function fakeSecurity(state = {}) {
  let current = {
    guildId: GUILD,
    enabled: true,
    candyEnabled: false,
    candyChannelId: '',
    candyMessageId: '',
    spamAction: 'timeout',
    checks: {
      newAccount: true,
      firstMessageImages: true,
      duplicateMessages: true,
    },
    softbanCount: 0,
    updatedAt: null,
    ...state,
  };
  return {
    get: () => ({ ...current }),
    recordSoftban() {
      current = { ...current, softbanCount: current.softbanCount + 1 };
      return { ...current };
    },
    setCandyMessageId(_guildId, messageId) {
      current = { ...current, candyMessageId: messageId };
      return { ...current };
    },
  };
}

test('security settings and the softban counter persist per server', async () => {
  await withDatabase(async (db) => {
    const store = new SecurityStore(db);
    await store.load();

    assert.equal(store.get(GUILD).enabled, false);
    assert.equal(store.get(GUILD).candyEnabled, false);
    assert.equal(store.get(GUILD).spamAction, 'timeout');
    assert.deepEqual(store.get(GUILD).checks, {
      newAccount: true,
      firstMessageImages: true,
      duplicateMessages: true,
    });
    assert.equal(store.get(GUILD).softbanCount, 0);

    await store.update(GUILD, {
      enabled: true,
      candyEnabled: true,
      candyChannelId: CHANNEL,
      spamAction: 'kick',
      checks: {
        newAccount: false,
        firstMessageImages: true,
        duplicateMessages: false,
      },
    });
    await store.recordSoftban(GUILD);
    await store.setCandyMessageId(GUILD, '999999999999999999');

    const reopened = new SecurityStore(db);
    await reopened.load();
    assert.equal(reopened.get(GUILD).enabled, true);
    assert.equal(reopened.get(GUILD).candyEnabled, true);
    assert.equal(reopened.get(GUILD).candyChannelId, CHANNEL);
    assert.equal(reopened.get(GUILD).candyMessageId, '999999999999999999');
    assert.equal(reopened.get(GUILD).spamAction, 'kick');
    assert.deepEqual(reopened.get(GUILD).checks, {
      newAccount: false,
      firstMessageImages: true,
      duplicateMessages: false,
    });
    assert.equal(reopened.get(GUILD).softbanCount, 1);

    await reopened.removeForGuild(GUILD);
    assert.equal(reopened.get(GUILD).enabled, false);
    assert.equal(reopened.get(GUILD).spamAction, 'timeout');
    assert.deepEqual(reopened.listGuildIds(), []);
  });
});

test('adds the spam checks and action to an existing security table', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-security-migrate-'));
  const file = path.join(dir, 'fable.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(
    'CREATE TABLE guild_security (' +
      "guild_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, " +
      "candy_enabled INTEGER NOT NULL DEFAULT 0, candy_channel_id TEXT NOT NULL DEFAULT '', " +
      "candy_message_id TEXT NOT NULL DEFAULT '', softban_count INTEGER NOT NULL DEFAULT 0, " +
      'updated_at TEXT NOT NULL)',
  );
  legacy
    .prepare(
      'INSERT INTO guild_security (guild_id, enabled, updated_at) VALUES (?, ?, ?)',
    )
    .run(GUILD, 1, new Date().toISOString());
  legacy.close();

  const db = await openDatabase(dir);
  try {
    const columns = db
      .prepare('PRAGMA table_info(guild_security)')
      .all()
      .map((column) => column.name);
    assert.ok(columns.includes('spam_action'));
    assert.ok(columns.includes('check_new_account'));
    assert.ok(columns.includes('check_first_images'));
    assert.ok(columns.includes('check_duplicates'));

    const store = new SecurityStore(db);
    await store.load();
    const state = store.get(GUILD);
    assert.equal(state.spamAction, 'timeout');
    assert.deepEqual(state.checks, {
      newAccount: true,
      firstMessageImages: true,
      duplicateMessages: true,
    });
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
});

test('new accounts are younger than 30 minutes', () => {
  const now = Date.now();
  assert.equal(isNewAccount({ createdTimestamp: now - 29 * 60 * 1000 }, now), true);
  assert.equal(isNewAccount({ createdTimestamp: now - 31 * 60 * 1000 }, now), false);
  assert.equal(isNewAccount({}, now), false);
});

test('image attachments and duplicate fingerprints ignore link previews', () => {
  const attachments = new Map([
    ['1', { name: 'one.png', contentType: 'image/png', size: 100 }],
    ['2', { name: 'two.jpg', contentType: 'image/jpeg', size: 200 }],
    ['3', { name: 'notes.txt', contentType: 'text/plain', size: 300 }],
  ]);
  assert.equal(countImageAttachments({ attachments }), 2);
  assert.equal(messageFingerprint({ content: '  same   text ', attachments }), 'text:same text');
  assert.equal(
    messageFingerprint({ content: '', attachments }),
    'files:notes.txt:300|one.png:100|two.jpg:200',
  );
  assert.equal(messageFingerprint({ content: '', attachments: new Map() }), '');
});

test('the duplicate tracker only matches the same message in another channel', () => {
  const tracker = new CrossChannelTracker(5_000);
  const base = 1_000_000;
  const fingerprint = 'text:buy followers';

  assert.equal(
    tracker.check({ guildId: GUILD, userId: 'u', channelId: CHANNEL, fingerprint, at: base }),
    false,
  );
  assert.equal(
    tracker.check({
      guildId: GUILD,
      userId: 'u',
      channelId: CHANNEL,
      fingerprint,
      at: base + 1000,
    }),
    false,
  );
  assert.equal(
    tracker.check({
      guildId: GUILD,
      userId: 'u',
      channelId: OTHER_CHANNEL,
      fingerprint,
      at: base + 2000,
    }),
    true,
  );
  assert.equal(
    tracker.check({
      guildId: GUILD,
      userId: 'u',
      channelId: OTHER_CHANNEL,
      fingerprint,
      at: base + 6000,
    }),
    false,
  );
});

test('the trap panel and its button explain the feature', async () => {
  const panel = JSON.stringify(candyPanelContainer(3).toJSON());
  assert.match(panel, /Do not send messages in this channel\./);
  assert.match(panel, /Bans \(3\)/);
  assert.match(panel, new RegExp(CANDY_INFO_ID));

  const reply = candyInfoPayload(3);
  const text = JSON.stringify(reply.components[0].toJSON());
  assert.match(text, /Free Candy for Spammers/);
  assert.match(text, /softban/);
  assert.match(text, /\*\*Softbans so far:\*\* 3/);
  assert.equal(reply.flags & MessageFlags.Ephemeral, MessageFlags.Ephemeral);
});

test('a message in the trap channel softbans the author and counts it', async () => {
  const target = member();
  let banOptions = null;
  let unbanned = false;
  target.ban = async (options) => {
    banOptions = options;
  };
  target.guild.bans.remove = async () => {
    unbanned = true;
  };
  const security = fakeSecurity({ candyEnabled: true, candyChannelId: CHANNEL });
  const enforcer = new SecurityEnforcer({
    client: { user: { id: 'bot', username: 'Fable' }, channels: { fetch: async () => null } },
    security,
    moderation: { getLogChannelId: () => '' },
  });

  const result = await enforcer.handleMessage(message({ member: target, content: 'spam' }));

  assert.equal(result, true);
  assert.equal(banOptions.deleteMessageSeconds, 604800);
  assert.match(banOptions.reason, /Free Candy for Spammers/);
  assert.equal(unbanned, true);
  assert.equal(security.get().softbanCount, 1);
});

test('new members are timed out for new accounts and first-message images', async () => {
  const fresh = member({
    user: user({ createdTimestamp: Date.now() - 60 * 1000 }),
    joinedTimestamp: Date.now() - 60 * 1000,
  });
  let timeout = null;
  fresh.timeout = async (ms) => {
    timeout = ms;
  };
  const enforcer = new SecurityEnforcer({
    client: { user: { id: 'bot', username: 'Fable' }, channels: { fetch: async () => null } },
    security: fakeSecurity(),
    moderation: { getLogChannelId: () => '' },
  });

  assert.equal(await enforcer.handleMemberJoin(fresh), true);
  assert.equal(timeout, 30 * 60 * 1000);

  const imageMember = member({
    user: user({ createdTimestamp: Date.now() - 60 * 60 * 1000 }),
    joinedTimestamp: Date.now() - 60 * 1000,
  });
  timeout = null;
  imageMember.timeout = async (ms) => {
    timeout = ms;
  };
  const images = new Map([
    ['1', { name: 'one.png', contentType: 'image/png', size: 100 }],
    ['2', { name: 'two.png', contentType: 'image/png', size: 100 }],
  ]);
  assert.equal(
    await enforcer.handleMessage(
      message({ member: imageMember, attachments: images, channelId: CHANNEL }),
    ),
    true,
  );
  assert.equal(timeout, 30 * 60 * 1000);
});

test('the same message in two channels times out any member', async () => {
  const target = member({ joinedTimestamp: Date.now() - 60 * 60 * 1000 });
  let timeouts = 0;
  target.timeout = async () => {
    timeouts += 1;
  };
  const enforcer = new SecurityEnforcer({
    client: { user: { id: 'bot', username: 'Fable' }, channels: { fetch: async () => null } },
    security: fakeSecurity(),
    moderation: { getLogChannelId: () => '' },
  });

  const at = Date.now();
  await enforcer.handleMessage(
    message({ member: target, channelId: CHANNEL, content: 'buy followers', createdTimestamp: at }),
  );
  await enforcer.handleMessage(
    message({
      member: target,
      channelId: OTHER_CHANNEL,
      content: 'buy followers',
      createdTimestamp: at + 2000,
    }),
  );

  assert.equal(timeouts, 1);
});

test('the selected spam action is used for a matching check', async () => {
  const banned = member({
    user: user({ createdTimestamp: Date.now() - 60 * 1000 }),
    joinedTimestamp: Date.now() - 60 * 1000,
  });
  let banReason = '';
  banned.ban = async (options) => {
    banReason = options?.reason ?? '';
  };
  const enforcer = new SecurityEnforcer({
    client: { user: { id: 'bot', username: 'Fable' }, channels: { fetch: async () => null } },
    security: fakeSecurity({ spamAction: 'ban' }),
    moderation: { getLogChannelId: () => '' },
  });

  assert.equal(await enforcer.handleMemberJoin(banned), true);
  assert.match(banReason, /Automatic security: Account is less than 30 minutes old/);

  const kicked = member({
    user: user({ createdTimestamp: Date.now() - 60 * 1000 }),
    joinedTimestamp: Date.now() - 60 * 1000,
  });
  let kickReason = '';
  kicked.kick = async (reason) => {
    kickReason = reason;
  };
  const kickEnforcer = new SecurityEnforcer({
    client: { user: { id: 'bot', username: 'Fable' }, channels: { fetch: async () => null } },
    security: fakeSecurity({ spamAction: 'kick' }),
    moderation: { getLogChannelId: () => '' },
  });

  assert.equal(await kickEnforcer.handleMemberJoin(kicked), true);
  assert.match(kickReason, /Automatic security: Account is less than 30 minutes old/);
});

test('disabled checks do not trigger an action', async () => {
  const target = member({
    user: user({ createdTimestamp: Date.now() - 60 * 1000 }),
    joinedTimestamp: Date.now() - 60 * 1000,
  });
  let actions = 0;
  target.timeout = async () => {
    actions += 1;
  };
  target.kick = async () => {
    actions += 1;
  };
  target.ban = async () => {
    actions += 1;
  };
  const enforcer = new SecurityEnforcer({
    client: { user: { id: 'bot', username: 'Fable' }, channels: { fetch: async () => null } },
    security: fakeSecurity({
      checks: {
        newAccount: false,
        firstMessageImages: false,
        duplicateMessages: false,
      },
    }),
    moderation: { getLogChannelId: () => '' },
  });

  assert.equal(await enforcer.handleMemberJoin(target), false);

  const at = Date.now();
  await enforcer.handleMessage(
    message({ member: target, channelId: CHANNEL, content: 'buy followers', createdTimestamp: at }),
  );
  await enforcer.handleMessage(
    message({
      member: target,
      channelId: OTHER_CHANNEL,
      content: 'buy followers',
      createdTimestamp: at + 2000,
    }),
  );

  assert.equal(actions, 0);
});
