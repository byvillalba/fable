import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createApiServer } from '../src/api.js';
import { SCHEMA } from '../src/lib/core/database/schema.js';
import { CanvasStore, normalizeCanvasTemplate } from '../src/lib/canvas/index.js';

const SECRET = 'test-session-secret';
const GUILD_ID = '1';
const MEMBER_ID = '111111111111111111';

function sessionToken(guilds, sub = MEMBER_ID) {
  const payload = { sub, username: 'tester', guilds, exp: Math.floor(Date.now() / 1000) + 60 };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', SECRET).update(`v1.${encoded}`).digest('base64url');
  return `v1.${encoded}.${signature}`;
}

function memoryStore() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  return new CanvasStore(db);
}

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function templateInput(overrides = {}) {
  return {
    name: 'News banner',
    sizeId: 'wide',
    width: 1600,
    height: 684,
    background: { type: 'image', color: '#0b1220', image: PNG, fit: 'cover', radius: 24 },
    overlay: { color: '#000000', opacity: 0.3 },
    elements: [
      {
        id: 'headline',
        kind: 'text',
        name: 'Headline',
        groupId: 'hero-copy',
        text: 'Season two is live',
        x: 80,
        y: 120,
        width: 900,
        font: 'Poppins',
        size: 96,
        weight: 700,
        color: '#ffffff',
        align: 'left',
        lineHeight: 1.15,
        uppercase: false,
      },
      {
        id: 'icon',
        kind: 'image',
        name: 'Icon',
        groupId: 'hero-copy',
        image: PNG,
        x: 1300,
        y: 100,
        width: 200,
        height: 200,
      },
    ],
    ...overrides,
  };
}

test('a template keeps its size, background and elements', async () => {
  const store = memoryStore();
  const saved = await store.save(GUILD_ID, templateInput());

  assert.equal(saved.name, 'News banner');
  assert.equal(saved.width, 1600);
  assert.equal(saved.height, 684);
  assert.equal(saved.background.type, 'image');
  assert.equal(saved.background.radius, 24);
  assert.equal(saved.overlay.opacity, 0.3);
  assert.equal(saved.elements.length, 2);
  assert.equal(saved.elements[0].font, 'Poppins');
  assert.equal(saved.elements[0].weight, 700);
  assert.equal(saved.elements[0].groupId, 'hero-copy');
  assert.equal(saved.elements[1].groupId, 'hero-copy');
  assert.equal(saved.elements[1].kind, 'image');

  const reloaded = new CanvasStore(store.db);
  await reloaded.load();
  assert.equal(reloaded.list(GUILD_ID).length, 1);
  assert.equal(reloaded.list('2').length, 0);
});

test('saving the same id updates instead of adding a template', async () => {
  const store = memoryStore();
  const saved = await store.save(GUILD_ID, templateInput());
  const updated = await store.save(GUILD_ID, { ...templateInput(), id: saved.id, name: 'Renamed' });

  assert.equal(updated.id, saved.id);
  assert.equal(store.list(GUILD_ID).length, 1);
  assert.equal(store.list(GUILD_ID)[0].name, 'Renamed');
});

test('a template without a name or size is rejected', () => {
  assert.throws(() => normalizeCanvasTemplate({ width: 1200, height: 630 }), /name/);
  assert.throws(() => normalizeCanvasTemplate({ name: 'X', width: 20, height: 20 }), /100 and 4000/);
});

test('values outside the allowed ranges are clamped, not stored raw', () => {
  const template = normalizeCanvasTemplate({
    name: '  News  ',
    width: 1600,
    height: 684,
    overlay: { opacity: 5 },
    elements: [
      { kind: 'text', text: 'Hi', x: -40, y: 5000, size: 9999, font: 'Comic Sans', color: 'red' },
    ],
  });

  assert.equal(template.name, 'News');
  assert.equal(template.overlay.opacity, 1);
  const element = template.elements[0];
  assert.equal(element.x, 0);
  assert.equal(element.y, 684);
  assert.equal(element.size, 400);
  assert.equal(element.font, 'Poppins');
  assert.equal(element.color, '#ffffff');
  assert.equal(element.variable, true);
  assert.equal(template.background.radius, 0);
});

test('a fixed text keeps its flag and stays out of the variables', () => {
  const template = normalizeCanvasTemplate({
    name: 'Fixed',
    width: 1200,
    height: 630,
    elements: [{ kind: 'text', text: 'Always here', variable: false }],
  });

  assert.equal(template.elements[0].variable, false);
  assert.equal(template.elements[0].text, 'Always here');
});

test('a picture can be a variable, and an old picture stays fixed', () => {
  const template = normalizeCanvasTemplate({
    name: 'Hero',
    width: 1200,
    height: 630,
    elements: [
      { kind: 'image', image: PNG, variable: true },
      { kind: 'image', image: PNG },
    ],
  });

  assert.equal(template.elements[0].variable, true);
  assert.equal(template.elements[1].variable, false);
});

test('a text without a line height keeps the dashboard default', () => {
  const template = normalizeCanvasTemplate({
    name: 'Default',
    width: 1200,
    height: 630,
    elements: [{ kind: 'text', text: 'Hi' }],
  });

  assert.equal(template.elements[0].lineHeight, 0.8);
});

test('duplicating copies the layout under a new name', async () => {
  const store = memoryStore();
  const saved = await store.save(GUILD_ID, templateInput());
  const copy = await store.duplicate(saved.id, GUILD_ID);

  assert.notEqual(copy.id, saved.id);
  assert.equal(copy.name, 'News banner (copy)');
  assert.deepEqual(copy.elements, saved.elements);
  assert.equal(store.list(GUILD_ID).length, 2);

  await store.remove(copy.id);
  assert.equal(store.list(GUILD_ID).length, 1);
});

test('a server keeps at most ten templates, and duplicating counts too', async () => {
  const store = memoryStore();
  for (let index = 0; index < 10; index += 1) {
    await store.save(GUILD_ID, templateInput({ name: `Banner ${index + 1}` }));
  }
  assert.equal(store.list(GUILD_ID).length, 10);

  await assert.rejects(
    () => store.save(GUILD_ID, templateInput({ name: 'Banner 11' })),
    /at most 10 canvas templates/,
  );
  await assert.rejects(
    () => store.duplicate(store.list(GUILD_ID)[0].id, GUILD_ID),
    /at most 10 canvas templates/,
  );
  assert.equal(store.list(GUILD_ID).length, 10);
});

test('canvas templates need a session, the server and the canvas area', async () => {
  const store = memoryStore();
  const context = {
    client: {
      isReady: () => true,
      guilds: {
        cache: new Map([
          [
            GUILD_ID,
            {
              id: GUILD_ID,
              name: 'One',
              ownerId: '999999999999999999',
              channels: { cache: new Map() },
              members: {
                cache: new Map(),
                me: { id: 'bot', permissions: { has: () => true } },
                fetch: async () => ({
                  id: MEMBER_ID,
                  roles: { cache: new Map() },
                  permissions: { has: () => true },
                }),
              },
            },
          ],
        ]),
      },
      application: null,
      user: { id: 'bot' },
    },
    config: { owners: [], dashboard: { token: '', sessionSecret: SECRET, dir: '' } },
    settings: { get: (id) => ({ guildId: id, access: { restricted: false, roles: [], users: [] } }) },
    canvas: store,
    version: 'test',
  };

  const server = createApiServer(context);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { token, method = 'GET', body } = {}) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  try {
    assert.equal((await call('/api/guilds/1/canvas-templates')).status, 401);
    assert.equal(
      (await call('/api/guilds/1/canvas-templates', { token: sessionToken(['2']) })).status,
      403,
    );

    const saved = await call('/api/guilds/1/canvas-templates', {
      token: sessionToken(['1']),
      method: 'POST',
      body: templateInput(),
    });
    assert.equal(saved.status, 200);
    const payload = await saved.json();
    assert.equal(payload.templates.length, 1);
    assert.equal(payload.template.name, 'News banner');
    assert.equal(payload.template.elements[0].groupId, 'hero-copy');

    const listed = await call('/api/guilds/1/canvas-templates', { token: sessionToken(['1']) });
    assert.equal((await listed.json()).templates.length, 1);

    const copy = await call(`/api/guilds/1/canvas-templates/${payload.template.id}/duplicate`, {
      token: sessionToken(['1']),
      method: 'POST',
    });
    assert.equal(copy.status, 200);
    assert.equal((await copy.json()).templates.length, 2);

    const removed = await call(`/api/guilds/1/canvas-templates/${payload.template.id}`, {
      token: sessionToken(['1']),
      method: 'DELETE',
    });
    assert.equal(removed.status, 200);
    assert.equal((await removed.json()).templates.length, 1);
  } finally {
    server.close();
    await once(server, 'close');
  }
});

test('a member without the canvas area is rejected', async () => {
  const store = memoryStore();
  const context = {
    client: {
      isReady: () => true,
      guilds: {
        cache: new Map([
          [
            GUILD_ID,
            {
              id: GUILD_ID,
              name: 'One',
              ownerId: '999999999999999999',
              channels: { cache: new Map() },
              members: {
                cache: new Map(),
                me: { id: 'bot', permissions: { has: () => true } },
                fetch: async () => ({
                  id: MEMBER_ID,
                  roles: { cache: new Map() },
                  permissions: { has: () => true },
                }),
              },
            },
          ],
        ]),
      },
      application: null,
      user: { id: 'bot' },
    },
    config: { owners: [], dashboard: { token: '', sessionSecret: SECRET, dir: '' } },
    settings: {
      get: (id) => ({
        guildId: id,
        access: {
          restricted: true,
          roles: [{ roleIds: ['222222222222222222'], modules: ['canvas'] }],
          users: [],
        },
      }),
    },
    canvas: store,
    version: 'test',
  };

  const server = createApiServer(context);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/guilds/1/canvas-templates`, {
      headers: { Authorization: `Bearer ${sessionToken(['1'])}` },
    });
    assert.equal(response.status, 403);
  } finally {
    server.close();
    await once(server, 'close');
  }
});
