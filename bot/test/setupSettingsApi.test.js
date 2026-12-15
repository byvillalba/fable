/**
 * General settings: the /setup block and the date/time format.
 */

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApiServer } from '../src/api.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { SettingsStore } from '../src/lib/settings/index.js';

const DEFAULT_DATETIME = { datePattern: 'DD.MM.YYYY', timePattern: 'HH:mm' };
const DEFAULT_MENTION_REACTION = { enabled: false, emoji: '👋' };

const SECRET = 'test-session-secret';
const GUILD_ID = '123456789012345678';
const ROLE_A = '222222222222222222';
const ROLE_B = '333333333333333333';

function sessionToken(guilds, sub = '111111111111111111') {
  const payload = {
    sub,
    username: 'tester',
    guilds,
    exp: Math.floor(Date.now() / 1000) + 60,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', SECRET).update(`v1.${encoded}`).digest('base64url');
  return `v1.${encoded}.${signature}`;
}

function fakeGuild() {
  return {
    id: GUILD_ID,
    name: 'One',
    ownerId: '111111111111111111',
    memberCount: 2,
    joinedAt: null,
    createdAt: null,
    iconURL: () => null,
    channels: { cache: new Map() },
    roles: { cache: new Map() },
    members: { cache: new Map(), me: { id: 'bot' }, fetch: async () => null },
  };
}

/** Starts the real API on a temporary database and hands over its store. */
async function withServer(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-setup-'));
  const db = await openDatabase(dir);
  const settings = new SettingsStore(db);
  await settings.load();

  const context = {
    client: {
      isReady: () => true,
      guilds: { cache: new Map([[GUILD_ID, fakeGuild()]]) },
      channels: { cache: new Map(), fetch: async () => null },
      application: null,
      user: { id: 'bot' },
    },
    config: { owners: [], dashboard: { token: '', sessionSecret: SECRET, dir: '' } },
    settings,
    version: 'test',
  };

  const server = createApiServer(context);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();

  try {
    await run({ base: `http://127.0.0.1:${port}`, settings, db });
  } finally {
    server.close();
    await once(server, 'close');
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

function call(base, pathname, { token, method = 'GET', body, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined || raw !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${base}${pathname}`, {
    method,
    headers,
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
}

const settingsPath = `/api/guilds/${GUILD_ID}/settings`;

test('a fresh server allows /setup with no extra role', async () => {
  await withServer(async ({ base, settings }) => {
    const response = await call(base, settingsPath, { token: sessionToken([GUILD_ID]) });
    assert.equal(response.status, 200);

    const payload = await response.json();
    assert.deepEqual(payload.settings.setup, { enabled: true, roleIds: [] });
    assert.deepEqual(settings.get(GUILD_ID).setup, { enabled: true, roleIds: [] });
  });
});

test('the /setup settings are saved per server and survive a reload', async () => {
  await withServer(async ({ base, settings, db }) => {
    const token = sessionToken([GUILD_ID]);
    const saved = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { setup: { enabled: false, roleIds: [ROLE_A, ROLE_A, ROLE_B] } },
    });
    assert.equal(saved.status, 200);

    const savedPayload = await saved.json();
    assert.deepEqual(savedPayload.settings.setup, { enabled: false, roleIds: [ROLE_A, ROLE_B] });

    const reloaded = new SettingsStore(db);
    await reloaded.load();
    assert.deepEqual(settings.get(GUILD_ID).setup, { enabled: false, roleIds: [ROLE_A, ROLE_B] });
    assert.deepEqual(reloaded.get(GUILD_ID).setup, { enabled: false, roleIds: [ROLE_A, ROLE_B] });
    // Another server keeps the default.
    assert.deepEqual(reloaded.get('999999999999999999').setup, { enabled: true, roleIds: [] });
  });
});

test('a partial /setup update keeps the other part', async () => {
  await withServer(async ({ base, settings }) => {
    const token = sessionToken([GUILD_ID]);
    await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { setup: { roleIds: [ROLE_A] } },
    });
    assert.equal(settings.get(GUILD_ID).setup.enabled, true);

    await call(base, settingsPath, { token, method: 'POST', body: { setup: { enabled: false } } });
    assert.deepEqual(settings.get(GUILD_ID).setup, { enabled: false, roleIds: [ROLE_A] });

    await call(base, settingsPath, { token, method: 'POST', body: { setup: { roleIds: [] } } });
    assert.deepEqual(settings.get(GUILD_ID).setup, { enabled: false, roleIds: [] });

    // A request without a setup block changes nothing.
    await call(base, settingsPath, { token, method: 'POST', body: { confirmBeforeSend: true } });
    assert.deepEqual(settings.get(GUILD_ID).setup, { enabled: false, roleIds: [] });
    assert.equal(settings.get(GUILD_ID).confirmBeforeSend, true);
  });
});

test('an invalid /setup value is rejected with 400', async () => {
  await withServer(async ({ base, settings }) => {
    const token = sessionToken([GUILD_ID]);

    const notAnObject = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { setup: 'on' },
    });
    assert.equal(notAnObject.status, 400);
    assert.match((await notAnObject.json()).error, /setup must be an object/);

    const notEnabled = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { setup: { enabled: 'yes' } },
    });
    assert.equal(notEnabled.status, 400);
    assert.match((await notEnabled.json()).error, /setup\.enabled/);

    const notAList = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { setup: { roleIds: ROLE_A } },
    });
    assert.equal(notAList.status, 400);
    assert.match((await notAList.json()).error, /setup\.roleIds/);

    const badRole = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { setup: { roleIds: ['everyone'] } },
    });
    assert.equal(badRole.status, 400);
    assert.match((await badRole.json()).error, /role IDs/);

    // Nothing of a rejected request is stored.
    assert.deepEqual(settings.get(GUILD_ID).setup, { enabled: true, roleIds: [] });
  });
});

test('the /setup settings need a session and the matching server', async () => {
  await withServer(async ({ base }) => {
    const anonymous = await call(base, settingsPath);
    assert.equal(anonymous.status, 401);

    // A different account that does not manage this server is refused.
    const stranger = '555555555555555555';
    const foreign = await call(base, settingsPath, {
      token: sessionToken(['999999999999999999'], stranger),
    });
    assert.equal(foreign.status, 403);

    const post = await call(base, settingsPath, {
      token: sessionToken(['999999999999999999'], stranger),
      method: 'POST',
      body: { setup: { enabled: false } },
    });
    assert.equal(post.status, 403);

    const noGuildClaim = await call(base, settingsPath, {
      token: sessionToken([], stranger),
    });
    assert.equal(noGuildClaim.status, 403);
  });
});

test('a fresh server uses the Swiss date and time format', async () => {
  await withServer(async ({ base, settings }) => {
    const response = await call(base, settingsPath, { token: sessionToken([GUILD_ID]) });
    assert.equal(response.status, 200);

    const payload = await response.json();
    assert.deepEqual(payload.settings.datetime, DEFAULT_DATETIME);
    assert.deepEqual(settings.get(GUILD_ID).datetime, DEFAULT_DATETIME);
  });
});

test('the date and time format is saved per server and survives a reload', async () => {
  await withServer(async ({ base, settings, db }) => {
    const token = sessionToken([GUILD_ID]);
    const custom = { datePattern: 'YYYY-MM-DD', timePattern: 'hh:mm A' };
    const saved = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { datetime: custom },
    });
    assert.equal(saved.status, 200);
    assert.deepEqual((await saved.json()).settings.datetime, custom);
    assert.deepEqual(settings.get(GUILD_ID).datetime, custom);

    const reloaded = new SettingsStore(db);
    await reloaded.load();
    assert.deepEqual(reloaded.get(GUILD_ID).datetime, custom);
    assert.deepEqual(reloaded.get('999999999999999999').datetime, DEFAULT_DATETIME);

    // A request without a datetime block changes nothing.
    await call(base, settingsPath, { token, method: 'POST', body: { confirmBeforeSend: true } });
    assert.deepEqual(settings.get(GUILD_ID).datetime, custom);
  });
});

test('one date or time field can change without the other', async () => {
  await withServer(async ({ base, settings }) => {
    const token = sessionToken([GUILD_ID]);

    await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { datetime: { timePattern: 'HH:mm:ss' } },
    });
    assert.deepEqual(settings.get(GUILD_ID).datetime, {
      datePattern: DEFAULT_DATETIME.datePattern,
      timePattern: 'HH:mm:ss',
    });

    await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { datetime: { datePattern: 'DD/MM/YYYY' } },
    });
    assert.deepEqual(settings.get(GUILD_ID).datetime, {
      datePattern: 'DD/MM/YYYY',
      timePattern: 'HH:mm:ss',
    });
  });
});

test('an invalid date or time format is rejected with 400', async () => {
  await withServer(async ({ base, settings }) => {
    const token = sessionToken([GUILD_ID]);

    const notAnObject = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { datetime: 'CH' },
    });
    assert.equal(notAnObject.status, 400);
    assert.match((await notAnObject.json()).error, /datetime must be an object/);

    const missingYear = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { datetime: { datePattern: 'DD.MM', timePattern: 'HH:mm' } },
    });
    assert.equal(missingYear.status, 400);
    assert.match((await missingYear.json()).error, /DD, MM and YYYY/);

    const amPmOn24Hour = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { datetime: { datePattern: 'DD.MM.YYYY', timePattern: 'HH:mm A' } },
    });
    assert.equal(amPmOn24Hour.status, 400);
    assert.match((await amPmOn24Hour.json()).error, /only with hh/);

    const unknownToken = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { datetime: { datePattern: 'DD.MM.YY', timePattern: 'HH:mm' } },
    });
    assert.equal(unknownToken.status, 400);
    assert.match((await unknownToken.json()).error, /may only use/);

    // Nothing of a rejected request is stored.
    assert.deepEqual(settings.get(GUILD_ID).datetime, DEFAULT_DATETIME);
  });
});

test('a fresh server turns the mention reaction off', async () => {
  await withServer(async ({ base, settings }) => {
    const response = await call(base, settingsPath, { token: sessionToken([GUILD_ID]) });
    assert.equal(response.status, 200);

    const payload = await response.json();
    assert.deepEqual(payload.settings.mentionReaction, DEFAULT_MENTION_REACTION);
    assert.deepEqual(settings.get(GUILD_ID).mentionReaction, DEFAULT_MENTION_REACTION);
  });
});

test('the mention reaction is saved per server and survives a reload', async () => {
  await withServer(async ({ base, settings, db }) => {
    const token = sessionToken([GUILD_ID]);
    const saved = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { mentionReaction: { enabled: true, emoji: '🔥' } },
    });
    assert.equal(saved.status, 200);
    assert.deepEqual((await saved.json()).settings.mentionReaction, {
      enabled: true,
      emoji: '🔥',
    });

    const reloaded = new SettingsStore(db);
    await reloaded.load();
    assert.deepEqual(reloaded.get(GUILD_ID).mentionReaction, {
      enabled: true,
      emoji: '🔥',
    });
    assert.deepEqual(reloaded.get('999999999999999999').mentionReaction, DEFAULT_MENTION_REACTION);

    // A partial update keeps the switch state.
    await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { mentionReaction: { emoji: '✅' } },
    });
    assert.deepEqual(settings.get(GUILD_ID).mentionReaction, {
      enabled: true,
      emoji: '✅',
    });
  });
});

test('an invalid mention reaction is rejected with 400', async () => {
  await withServer(async ({ base, settings }) => {
    const token = sessionToken([GUILD_ID]);

    const notAnObject = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { mentionReaction: 'on' },
    });
    assert.equal(notAnObject.status, 400);
    assert.match((await notAnObject.json()).error, /mentionReaction must be an object/);

    const notEnabled = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { mentionReaction: { enabled: 'yes' } },
    });
    assert.equal(notEnabled.status, 400);
    assert.match((await notEnabled.json()).error, /mentionReaction\.enabled/);

    const empty = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { mentionReaction: { enabled: true, emoji: ' ' } },
    });
    assert.equal(empty.status, 400);
    assert.match((await empty.json()).error, /Choose an emoji/);

    const brokenCustom = await call(base, settingsPath, {
      token,
      method: 'POST',
      body: { mentionReaction: { enabled: true, emoji: '<:broken>' } },
    });
    assert.equal(brokenCustom.status, 400);
    assert.match((await brokenCustom.json()).error, /custom emoji code/);

    // Nothing of a rejected request is stored.
    assert.deepEqual(settings.get(GUILD_ID).mentionReaction, DEFAULT_MENTION_REACTION);
  });
});
