import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createApiServer } from '../src/api.js';

const SECRET = 'test-session-secret';
const GUILD_ID = '11111';
const OTHER_GUILD_ID = '99999';
const CHANNEL_ID = '22222';
const MESSAGE_ID = '33333';
const OTHER_MESSAGE_ID = '44444';
const LINK = `https://discord.com/channels/${GUILD_ID}/${CHANNEL_ID}/${MESSAGE_ID}`;

function sessionToken(guilds) {
  const payload = {
    sub: 'user-1',
    username: 'admin',
    guilds,
    exp: Math.floor(Date.now() / 1000) + 60,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', SECRET).update(`v1.${encoded}`).digest('base64url');
  return `v1.${encoded}.${signature}`;
}

function createMessage(id, authorId, content) {
  const edits = [];
  const message = {
    id,
    url: `https://discord.com/channels/${GUILD_ID}/${CHANNEL_ID}/${id}`,
    author: { id: authorId },
    edits,
    toJSON: () => ({ content, flags: 0, embeds: [], components: [], attachments: [] }),
    edit: async (options) => {
      edits.push(options);
      return { id, url: message.url };
    },
  };
  return message;
}

async function withServer(run) {
  const messages = new Map([
    [MESSAGE_ID, createMessage(MESSAGE_ID, 'bot', 'Hello')],
    [OTHER_MESSAGE_ID, createMessage(OTHER_MESSAGE_ID, 'user-1', 'Not the bot')],
  ]);
  const sentActions = [];
  const channel = {
    id: CHANNEL_ID,
    guildId: GUILD_ID,
    isTextBased: () => true,
    messages: { fetch: async (id) => messages.get(id) ?? null },
  };
  const guild = { id: GUILD_ID, name: 'One' };
  const context = {
    client: {
      isReady: () => true,
      user: { id: 'bot' },
      guilds: { cache: new Map([[GUILD_ID, guild]]) },
      channels: { fetch: async (id) => (id === CHANNEL_ID ? channel : null) },
      application: null,
    },
    actions: {
      get: () => null,
      markSent: async (ids) => sentActions.push(ids),
    },
    applications: null,
    roleMenus: { get: () => null },
    stats: null,
    config: {
      owners: [],
      dashboard: { token: '', sessionSecret: SECRET, dir: '' },
    },
    version: 'test',
  };
  const server = createApiServer(context);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    await run({ base: `http://127.0.0.1:${port}`, messages, sentActions });
  } finally {
    server.close();
    await once(server, 'close');
  }
}

function loadLink(base, token, url) {
  return fetch(`${base}/api/message-links`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ url }),
  });
}

function saveMessage(base, token, messageId, part) {
  return fetch(`${base}/api/guilds/${GUILD_ID}/messages/${messageId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ channelId: CHANNEL_ID, part }),
  });
}

const UPDATED_PART = {
  mode: 'embed',
  content: 'Updated',
  embed: null,
  buttons: [],
  select: null,
  roleMenuIds: [],
};

test('a message link needs a session, server access and a message the bot sent', async () => {
  await withServer(async ({ base }) => {
    assert.equal((await loadLink(base, '', LINK)).status, 401);

    const foreign = await loadLink(base, sessionToken([OTHER_GUILD_ID]), LINK);
    assert.equal(foreign.status, 403);

    const notOurs = await loadLink(
      base,
      sessionToken([GUILD_ID]),
      `https://discord.com/channels/${GUILD_ID}/${CHANNEL_ID}/${OTHER_MESSAGE_ID}`,
    );
    assert.equal(notOurs.status, 403);

    const broken = await loadLink(base, sessionToken([GUILD_ID]), 'https://example.com/abc');
    assert.equal(broken.status, 400);
    assert.match((await broken.json()).error, /not a Discord message link/);

    const loaded = await loadLink(base, sessionToken([GUILD_ID]), LINK);
    assert.equal(loaded.status, 200);
    const payload = await loaded.json();
    assert.equal(payload.guildId, GUILD_ID);
    assert.equal(payload.channelId, CHANNEL_ID);
    assert.equal(payload.messageId, MESSAGE_ID);
    assert.deepEqual(payload.part, {
      mode: 'embed',
      content: 'Hello',
      embed: null,
      buttons: [],
      select: null,
      roleMenuIds: [],
    });
  });
});

test('saving a loaded message updates it in Discord', async () => {
  await withServer(async ({ base, messages, sentActions }) => {
    const anonymous = await saveMessage(base, '', MESSAGE_ID, UPDATED_PART);
    assert.equal(anonymous.status, 401);

    const own = await saveMessage(base, sessionToken([GUILD_ID]), MESSAGE_ID, UPDATED_PART);
    assert.equal(own.status, 200);
    const payload = await own.json();
    assert.equal(payload.messageId, MESSAGE_ID);
    assert.equal(payload.url, messages.get(MESSAGE_ID).url);
    assert.deepEqual(messages.get(MESSAGE_ID).edits, [
      { content: 'Updated', components: [], flags: 0 },
    ]);
    assert.deepEqual(sentActions, []);

    const notOurs = await saveMessage(
      base,
      sessionToken([GUILD_ID]),
      OTHER_MESSAGE_ID,
      UPDATED_PART,
    );
    assert.equal(notOurs.status, 403);
    assert.deepEqual(messages.get(OTHER_MESSAGE_ID).edits, []);
  });
});
