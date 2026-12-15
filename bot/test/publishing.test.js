import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createApiServer } from '../src/api.js';
import { fillCanvasImages } from '../src/lib/publishing/canvas.js';
import {
  clearPublishingChannel,
  handlePublishingComponent,
  resetPublishingDrafts,
  setPublishingCleanupDelay,
} from '../src/lib/publishing/interactions.js';
import { toneColor } from '../src/lib/shared/colors.js';
import { SCHEMA } from '../src/lib/core/database/schema.js';
import {
  MAX_PUBLISH_TEMPLATES,
  PublishingStore,
  assignIds,
  clearStalePreviews,
  blockOption,
  blockTitle,
  canUsePublishing,
  insertNode,
  listBlocks,
  listEditableEntries,
  moveButton,
  moveNode,
  normalizeVariables,
  positionChoices,
  publishPanelPayload,
  removeButton,
  removeNode,
  renderLayoutPng,
  renderPart,
  setNodeText,
  setPublishingDraftTtl,
  standardValues,
  validateValues,
  withPing,
} from '../src/lib/publishing/index.js';

const SECRET = 'test-session-secret';
const GUILD_ID = '1';
const MEMBER_ID = '111111111111111111';
const CHANNEL_ID = '10';
const ROLE_ID = '20';

const PART = {
  mode: 'components',
  nodes: [{ type: 'content', content: '## {title}\n{description}', button: null }],
};

function sessionToken(guilds, sub = MEMBER_ID) {
  const payload = { sub, username: 'tester', guilds, exp: Math.floor(Date.now() / 1000) + 60 };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', SECRET).update(`v1.${encoded}`).digest('base64url');
  return `v1.${encoded}.${signature}`;
}

function memoryStore() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  return new PublishingStore(db);
}

function templateInput(overrides = {}) {
  return {
    guildId: GUILD_ID,
    name: 'News',
    channelId: CHANNEL_ID,
    pingRoleIds: [ROLE_ID],
    part: PART,
    variables: [
      { key: 'title', label: 'Title', type: 'text', required: true, maxLength: 100 },
      { key: 'description', label: 'Description', type: 'paragraph', required: false, maxLength: 500 },
    ],
    ...overrides,
  };
}

function fakeChannel(sent, id = CHANNEL_ID, deleted = []) {
  const messages = new Map();
  return {
    id,
    name: id === CHANNEL_ID ? 'announcements' : 'team',
    isTextBased: () => true,
    messages: {
      // A string asks for one message; an object asks for a list, which no
      // publishing path needs in these tests.
      fetch: async (query) => (typeof query === 'string' ? messages.get(query) ?? null : null),
    },
    send: async (payload) => {
      sent.push(payload);
      const message = {
        id: `99-${sent.length}`,
        url: `https://discord.com/channels/${GUILD_ID}/${id}/99-${sent.length}`,
        author: { id: 'bot' },
        components: payload.components ?? [],
        // An edit keeps the same message, so the payload joins the list too.
        edit: async (next) => {
          if (next) sent.push(next);
          return { id: `99-${sent.length}` };
        },
        delete: async () => {
          deleted.push(message.id);
          messages.delete(message.id);
        },
      };
      messages.set(message.id, message);
      return message;
    },
  };
}

function fakeContext(store, sent = [], extra = {}) {
  const deleted = [];
  const channel = fakeChannel(sent, CHANNEL_ID, deleted);
  const teamChannel = fakeChannel(sent, '11', deleted);
  const guild = {
    id: GUILD_ID,
    name: 'One',
    memberCount: 1234,
    ownerId: '999999999999999999',
    channels: { cache: new Map([[CHANNEL_ID, channel], ['11', teamChannel]]) },
    roles: { cache: new Map([[ROLE_ID, { id: ROLE_ID, name: 'News' }]]) },
    members: {
      cache: new Map(),
      me: { id: 'bot', permissions: { has: () => true } },
      fetch: async () => ({
        id: MEMBER_ID,
        roles: { cache: new Map() },
        permissions: { has: () => true },
      }),
    },
  };
  return {
    client: {
      isReady: () => true,
      guilds: { cache: new Map([[GUILD_ID, guild]]) },
      channels: {
        cache: new Map([[CHANNEL_ID, channel], ['11', teamChannel]]),
        fetch: async (id) => ({ [CHANNEL_ID]: channel, 11: teamChannel })[id] ?? null,
      },
      application: null,
      user: { id: 'bot' },
    },
    config: { owners: [], dashboard: { token: '', sessionSecret: SECRET, dir: '' } },
    settings: {
      get: (id) => ({ guildId: id, access: { restricted: false, roles: [], users: [] } }),
    },
    publishing: store,
    actions: { get: () => null, list: () => [], markSent: async () => {} },
    roleMenus: { get: () => null },
    stats: { addMessagesSent: () => {} },
    version: 'test',
    deleted,
    ...extra,
  };
}

async function withServer(context, run) {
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
    await run(call);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

test('variables get a safe key and an unknown type falls back to text', () => {
  const variables = normalizeVariables([
    { label: 'Release Notes', type: 'paragraph', required: true, maxLength: 9000 },
    { key: 'release_notes', label: 'Copy' },
    { label: '' },
  ]);

  assert.equal(variables.length, 1);
  assert.equal(variables[0].key, 'release_notes');
  assert.equal(variables[0].type, 'paragraph');
  assert.equal(variables[0].maxLength, 4000);
  assert.equal(variables[0].required, true);
});

test('a template keeps its variables and survives a reload', async () => {
  const store = memoryStore();
  const saved = await store.saveTemplate(templateInput());
  assert.equal(saved.variables.length, 2);
  assert.equal(saved.channelId, CHANNEL_ID);

  const reloaded = new PublishingStore(store.db);
  await reloaded.load();
  assert.equal(reloaded.listTemplates(GUILD_ID).length, 1);
  assert.equal(reloaded.listTemplates('2').length, 0);
  assert.equal(reloaded.listTemplates(GUILD_ID)[0].variables[0].key, 'title');
});

test('a server keeps at most ten templates', async () => {
  const store = memoryStore();
  for (let index = 0; index < MAX_PUBLISH_TEMPLATES; index += 1) {
    await store.saveTemplate(templateInput({ name: `Template ${index + 1}` }));
  }
  await assert.rejects(store.saveTemplate(templateInput({ name: 'One too many' })), /at most 10/);
});

test('saving the same id updates the template instead of adding one', async () => {
  const store = memoryStore();
  const saved = await store.saveTemplate(templateInput());
  const updated = await store.saveTemplate({ ...templateInput(), id: saved.id, name: 'Renamed' });

  assert.equal(updated.id, saved.id);
  assert.equal(store.listTemplates(GUILD_ID).length, 1);
  assert.equal(store.listTemplates(GUILD_ID)[0].name, 'Renamed');
});

test('removing a server removes its templates and its team channel', async () => {
  const store = memoryStore();
  await store.saveTemplate(templateInput());
  await store.saveSettings(GUILD_ID, { teamChannelId: CHANNEL_ID, panelMessageId: '99' });

  assert.equal(await store.removeForGuild(GUILD_ID), true);
  assert.equal(store.listTemplates(GUILD_ID).length, 0);
  assert.equal(store.settingsFor(GUILD_ID).teamChannelId, '');
  assert.equal(store.listGuildIds().length, 0);
});

test('rendering fills the declared placeholders only', () => {
  const rendered = renderPart(PART, { title: 'Hello', description: 'World', extra: 'x' });
  assert.equal(rendered.nodes[0].content, '## Hello\nWorld');

  const untouched = renderPart(PART, { title: 'Hello' });
  assert.match(untouched.nodes[0].content, /\{description\}/);
});

test('a required value and a URL variable are checked', () => {
  const template = templateInput({
    variables: [
      { key: 'title', label: 'Title', type: 'text', required: true, maxLength: 80 },
      { key: 'link', label: 'Link', type: 'url', required: false, maxLength: 300 },
    ],
  });

  assert.throws(() => validateValues(template, { title: '' }), /required/);
  assert.throws(() => validateValues(template, { title: 'Hi', link: 'not a link' }), /valid URL/);
  assert.deepEqual(validateValues(template, { title: 'Hi', link: 'https://example.com' }), {
    title: 'Hi',
    link: 'https://example.com',
  });
});

test('the ping becomes a text block in front of a Components V2 message', () => {
  const pinged = withPing(renderPart(PART, { title: 'Hi' }), ROLE_ID, true);
  assert.equal(pinged.nodes[0].content, `<@&${ROLE_ID}>`);

  const embed = withPing({ mode: 'embed', content: 'Text', embed: null, buttons: [] }, ROLE_ID, true);
  assert.equal(embed.content, `<@&${ROLE_ID}>\nText`);

  const off = withPing(renderPart(PART, { title: 'Hi' }), ROLE_ID, false);
  assert.equal(off.nodes.length, 1);
});

test('the team panel lists every template and the dropdown', () => {
  const payload = publishPanelPayload([
    {
      id: 'a',
      name: 'Announcement',
      channelId: CHANNEL_ID,
      variables: [{ key: 'title' }],
    },
  ]);
  const json = JSON.stringify(payload);
  assert.match(json, /Announcement/);
  assert.match(json, /publish:pick/);
});

test('only the owner, a manager or a setup role may publish', () => {
  const member = (overrides) => ({
    id: MEMBER_ID,
    guild: { ownerId: '999' },
    permissions: { has: () => false },
    roles: { cache: new Map() },
    ...overrides,
  });

  assert.equal(canUsePublishing(member({ id: '999' }), {}), true);
  assert.equal(canUsePublishing(member({ permissions: { has: () => true } }), {}), true);
  assert.equal(
    canUsePublishing(
      member({ roles: { cache: new Map([['77', {}]]) } }),
      { setup: { roleIds: ['77'] } },
    ),
    true,
  );
  assert.equal(canUsePublishing(member({}), {}), false);
});

test('the API needs a session, the server and the publishing area', async () => {
  const store = memoryStore();
  const context = fakeContext(store);

  await withServer(context, async (call) => {
    assert.equal((await call('/api/guilds/1/publishing')).status, 401);
    assert.equal(
      (await call('/api/guilds/1/publishing', { token: sessionToken(['2']) })).status,
      403,
    );

    const listed = await call('/api/guilds/1/publishing', { token: sessionToken(['1']) });
    assert.equal(listed.status, 200);
    assert.deepEqual((await listed.json()).templates, []);

    const saved = await call('/api/guilds/1/publishing/templates', {
      token: sessionToken(['1']),
      method: 'POST',
      body: templateInput(),
    });
    assert.equal(saved.status, 200);
    const savedPayload = await saved.json();
    assert.equal(savedPayload.templates.length, 1);
    assert.equal(savedPayload.templates[0].channelName, 'announcements');
    assert.deepEqual(savedPayload.templates[0].pingRoleNames, ['News']);

    const crossGuild = await call('/api/guilds/1/publishing/templates', {
      token: sessionToken(['1']),
      method: 'POST',
      body: templateInput({ id: 'missing', name: 'Ghost' }),
    });
    assert.equal(crossGuild.status, 404);
  });
});

test('a post can go to another channel and ping other roles', async () => {
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput());
  const roles = context.client.guilds.cache.get(GUILD_ID).roles.cache;
  roles.set('21', { id: '21', name: 'Events' });
  roles.set('22', { id: '22', name: 'Partners' });

  await withServer(context, async (call) => {
    const response = await call(`/api/guilds/1/publishing/templates/${template.id}/send`, {
      token: sessionToken(['1']),
      method: 'POST',
      body: {
        values: { title: 'Season two' },
        ping: true,
        channelId: '11',
        pingRoleIds: [ROLE_ID, '21', '22'],
      },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).sent.channelId, '11');
    assert.equal(sent.length, 1);
    assert.match(JSON.stringify(sent[0].components), new RegExp(`<@&${ROLE_ID}> <@&21> <@&22>`));
  });
});

test('a post pings at most three roles', async () => {
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput());
  const roles = context.client.guilds.cache.get(GUILD_ID).roles.cache;
  for (const id of ['21', '22', '23']) roles.set(id, { id, name: `Role ${id}` });

  await withServer(context, async (call) => {
    const response = await call(`/api/guilds/1/publishing/templates/${template.id}/send`, {
      token: sessionToken(['1']),
      method: 'POST',
      body: {
        values: { title: 'Season two' },
        ping: true,
        pingRoleIds: [ROLE_ID, '21', '22', '23'],
      },
    });
    assert.equal(response.status, 200);
    // Three roles are mentioned; the fourth one is dropped.
    const payload = JSON.stringify(sent[0].components);
    assert.match(payload, /<@&22>/);
    assert.doesNotMatch(payload, /<@&23>/);
  });
});

test('sending fills the template and pings the saved role', async () => {
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput());

  await withServer(context, async (call) => {
    const response = await call(`/api/guilds/1/publishing/templates/${template.id}/send`, {
      token: sessionToken(['1']),
      method: 'POST',
      body: { values: { title: 'Season two', description: 'It is live' }, ping: true },
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.sent.channelId, CHANNEL_ID);

    assert.equal(sent.length, 1);
    const json = JSON.stringify(sent[0]);
    assert.match(json, /Season two/);
    assert.match(json, /It is live/);
    assert.match(json, new RegExp(`<@&${ROLE_ID}>`));

    const missing = await call(`/api/guilds/1/publishing/templates/${template.id}/send`, {
      token: sessionToken(['1']),
      method: 'POST',
      body: { values: {}, ping: false },
    });
    assert.equal(missing.status, 400);
  });
});

test('a layout edited in the dashboard wins over the stored template', async () => {
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput());

  await withServer(context, async (call) => {
    const response = await call(`/api/guilds/1/publishing/templates/${template.id}/send`, {
      token: sessionToken(['1']),
      method: 'POST',
      body: {
        values: { title: 'Season two', description: 'It is live' },
        ping: false,
        part: {
          mode: 'embed',
          content: 'Added in the dashboard',
          embed: { title: '{title}', description: 'Edited copy', color: '' },
          buttons: [],
          select: null,
        },
      },
    });
    assert.equal(response.status, 200);

    assert.equal(sent.length, 1);
    const json = JSON.stringify(sent[0]);
    assert.match(json, /Added in the dashboard/);
    assert.match(json, /Edited copy/);
    // The values of the form still fill the placeholders of the edited part.
    assert.match(json, /Season two/);
  });
});

test('a canvas block is drawn by the bot with the values of the form', async () => {
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  context.canvas = {
    get: (id) =>
      id === 'canvas-1'
        ? {
            id: 'canvas-1',
            guildId: GUILD_ID,
            name: 'Banner',
            width: 400,
            height: 200,
            background: { type: 'color', color: '#101828', image: '', fit: 'cover', radius: 0 },
            overlay: { color: '#000000', opacity: 0 },
            elements: [
              {
                id: 'head',
                kind: 'text',
                name: 'Headline',
                text: 'Hello',
                x: 10,
                y: 10,
                width: 300,
                font: 'Poppins',
                size: 32,
                weight: 700,
                color: '#ffffff',
                align: 'left',
                lineHeight: 1.15,
                uppercase: false,
              },
            ],
          }
        : null,
  };
  const part = {
    mode: 'components',
    nodes: [
      { type: 'content', content: 'News', button: null },
      { type: 'media', items: [], canvas: { templateId: 'canvas-1', name: 'Banner' } },
    ],
  };
  const template = await store.saveTemplate(templateInput({ part, variables: [] }));

  await withServer(context, async (call) => {
    const response = await call(`/api/guilds/1/publishing/templates/${template.id}/send`, {
      token: sessionToken(['1']),
      method: 'POST',
      body: {
        values: {},
        ping: false,
        canvasValues: { 'canvas-1': { head: 'Season two' } },
      },
    });

    assert.equal(response.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].files.length, 1);
    assert.equal(sent[0].files[0].name, 'banner.png');
    assert.ok(sent[0].files[0].attachment.length > 1000);
  });
});

test('an unknown canvas template refuses the send', async () => {
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  context.canvas = { get: () => null };
  const part = {
    mode: 'components',
    nodes: [{ type: 'media', items: [], canvas: { templateId: 'gone', name: 'Gone' } }],
  };
  const template = await store.saveTemplate(templateInput({ part, variables: [] }));

  await withServer(context, async (call) => {
    const response = await call(`/api/guilds/1/publishing/templates/${template.id}/send`, {
      token: sessionToken(['1']),
      method: 'POST',
      body: { values: {}, ping: false },
    });
    assert.equal(response.status, 400);
    assert.equal(sent.length, 0);
  });
});

test('the team channel is saved and the panel message is remembered', async () => {
  const store = memoryStore();
  const context = fakeContext(store);

  await withServer(context, async (call) => {
    const saved = await call('/api/guilds/1/publishing', {
      token: sessionToken(['1']),
      method: 'POST',
      body: { teamChannelId: CHANNEL_ID },
    });
    assert.equal(saved.status, 200);
    const payload = await saved.json();
    assert.equal(payload.settings.teamChannelId, CHANNEL_ID);
    assert.equal(payload.settings.panelMessageId, '99-1');
  });
});

function fakeInteraction(context, overrides = {}) {
  const guild = context.client.guilds.cache.get(GUILD_ID);
  const interaction = {
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    guild,
    member: {
      id: MEMBER_ID,
      guild,
      permissions: { has: () => true },
      roles: { cache: new Map() },
    },
    user: { id: MEMBER_ID },
    client: context.client,
    customId: '',
    values: [],
    replies: [],
    deferred: false,
    isStringSelectMenu: () => false,
    isButton: () => false,
    isModalSubmit: () => false,
    reply: async (payload) => interaction.replies.push(payload),
    followUp: async (payload) => interaction.replies.push(payload),
    update: async (payload) => interaction.replies.push(payload),
    deferReply: async () => {
      interaction.deferred = true;
    },
    showModal: async (modal) => {
      interaction.modal = modal;
    },
    ...overrides,
  };
  return interaction;
}

test('the fill form shows a preview in the team channel and sends to the target channel', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput({ channelId: '11' }));

  const form = fakeInteraction(context, {
    customId: `publish:fill:${template.id}`,
    isModalSubmit: () => true,
    fields: {
      getTextInputValue: (key) =>
        ({ 'v:title': 'Season two', 'v:description': 'It is live' })[key] ?? '',
    },
  });
  await handlePublishingComponent(form, { client: context.client, stores: context });

  assert.equal(form.deferred, true);
  assert.equal(sent.length, 1);
  assert.equal(form.replies.length, 1);
  const previewJson = JSON.stringify(sent[0]);
  assert.match(previewJson, /Season two/);
  assert.match(previewJson, /publish:send:/);

  const draftId = /publish:send:([0-9a-f-]+)/.exec(previewJson)?.[1];
  assert.ok(draftId);

  const send = fakeInteraction(context, {
    customId: `publish:send:${draftId}`,
    isButton: () => true,
  });
  await handlePublishingComponent(send, { client: context.client, stores: context });

  assert.equal(sent.length, 2);
  assert.match(JSON.stringify(sent[1]), /Season two/);
  assert.match(JSON.stringify(send.replies[0]), /Sent to/);
  assert.equal(
    JSON.parse(JSON.stringify(send.replies[0])).components[0].accent_color,
    toneColor('success'),
  );
});

test('an empty required value is refused before a preview exists', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput());

  const form = fakeInteraction(context, {
    customId: `publish:fill:${template.id}`,
    isModalSubmit: () => true,
    fields: { getTextInputValue: () => '' },
  });
  await handlePublishingComponent(form, { client: context.client, stores: context });

  assert.equal(sent.length, 0);
  assert.match(JSON.stringify(form.replies[0]), /required/);
});

test('the dropdown opens the preview directly when a template has no variables', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput({ variables: [] }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  assert.equal(sent.length, 1);
  assert.equal(pick.deferred, true);
});

test('picking a template clears the dropdown so it can be picked again', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput());

  for (const variables of [template.variables, []]) {
    resetPublishingDrafts();
    const current = variables.length ? template : await store.saveTemplate(templateInput({ variables: [] }));
    const edits = [];
    const pick = fakeInteraction(context, {
      customId: 'publish:pick',
      values: [current.id],
      isStringSelectMenu: () => true,
      message: { edit: async (payload) => edits.push(payload) },
    });

    await handlePublishingComponent(pick, { client: context.client, stores: context });

    assert.equal(edits.length, 1);
    const panel = JSON.stringify(edits[0]);
    assert.match(panel, /Pick a template/);
    assert.equal(panel.includes('"default":true'), false);
  }
});

test('the preview keeps buttons but does not run their action', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  context.actions = {
    get: (id) => ({ id, name: 'Edit message', type: 'message', ephemeral: false }),
    list: () => [],
    markSent: async () => {},
  };
  const part = {
    mode: 'components',
    nodes: [
      { type: 'content', content: 'News', button: null },
      {
        type: 'row',
        buttons: [{ label: 'Edit message', style: 'primary', actionId: 'a1' }],
      },
    ],
  };
  const template = await store.saveTemplate(templateInput({ part, variables: [] }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  assert.equal(sent.length, 1);
  const preview = JSON.stringify(sent[0]);
  assert.equal(preview.includes('act:'), false);
  assert.match(preview, /publish:preview/);
  assert.match(preview, /Edit message/);

  // A press on the preview button answers a note instead of running the action.
  const press = fakeInteraction(context, {
    customId: 'publish:preview',
    isButton: () => true,
  });
  await handlePublishingComponent(press, { client: context.client, stores: context });
  assert.equal(press.replies.length, 1);
  assert.match(JSON.stringify(press.replies[0]), /only a preview/);
  assert.equal(sent.length, 1);
});

test('a member without the publishing permission is refused', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput());

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    member: {
      id: MEMBER_ID,
      guild: context.client.guilds.cache.get(GUILD_ID),
      permissions: { has: () => false },
      roles: { cache: new Map() },
    },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  assert.equal(sent.length, 0);
  assert.match(JSON.stringify(pick.replies[0]), /Manage Server/);
});

test('the panel dropdown shows the channel name instead of its id', () => {
  const client = {
    channels: { cache: new Map([[CHANNEL_ID, { id: CHANNEL_ID, name: 'announcements' }]]) },
  };
  const payload = publishPanelPayload(
    [{ id: 'a', name: 'Announcement', channelId: CHANNEL_ID, variables: [] }],
    { client },
  );
  const json = JSON.stringify(payload);
  assert.match(json, /Sends to #announcements/);
  assert.equal(json.includes(`Sends to #${CHANNEL_ID}`), false);

  const unknown = JSON.stringify(
    publishPanelPayload([{ id: 'a', name: 'Announcement', channelId: '404', variables: [] }], {
      client,
    }),
  );
  assert.match(unknown, /Sends to the saved channel/);
});

test('a block can be added inside a container and moved out of it', () => {
  const nodes = [
    { type: 'content', content: 'Intro', button: null },
    { type: 'container', items: [{ type: 'content', content: 'Inside', button: null }] },
  ];
  assignIds(nodes);
  const container = nodes[1];

  assert.equal(
    insertNode(nodes, { containerId: container.id, index: null }, {
      type: 'content',
      content: 'More',
      button: null,
    }),
    true,
  );
  assignIds(nodes);
  assert.equal(container.items.length, 2);
  assert.equal(container.items[1].content, 'More');

  const blocks = listBlocks(nodes);
  assert.deepEqual(
    blocks.map((entry) => entry.number),
    ['1', '2', '2.1', '2.2'],
  );
  assert.equal(blockTitle(blocks[0].node), 'Text');
  assert.equal(blockTitle(blocks[1].node), 'Container');
  assert.equal(blocks[2].depth, 1);

  assert.equal(moveNode(nodes, container.items[1].id, -1), true);
  assert.equal(container.items[0].content, 'More');

  assert.equal(setNodeText(nodes, container.items[0].id, 'Edited'), true);
  assert.equal(container.items[0].content, 'Edited');

  removeNode(nodes, container.items[0].id);
  removeNode(nodes, container.items[0].id);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].type, 'content');
});

test('the layout map is drawn as a PNG', async () => {
  const png = await renderLayoutPng({
    template: { name: 'Announcement' },
    channelName: 'announcements',
    ping: true,
    nodes: [
      { id: 'b1', type: 'content', content: '## Season two\nIt is live', button: null },
      { id: 'b2', type: 'container', items: [{ id: 'b3', type: 'content', content: 'Inner' }] },
      { id: 'b4', type: 'row', buttons: [{ label: 'Read more', style: 'link', url: 'https://example.com' }] },
    ],
  });
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.ok(png.length > 2000);
});

test('the layout editor lists the blocks and moves one', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const part = {
    mode: 'components',
    nodes: [
      { type: 'content', content: 'First', button: null },
      { type: 'content', content: 'Second', button: null },
    ],
  };
  const template = await store.saveTemplate(templateInput({ part, variables: [] }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const draftId = /publish:layout:([0-9a-f-]+)/.exec(JSON.stringify(sent[0]))?.[1];
  assert.ok(draftId, 'the preview offers the layout button');

  const editor = fakeInteraction(context, {
    customId: `publish:layout:${draftId}`,
    isButton: () => true,
  });
  await handlePublishingComponent(editor, { client: context.client, stores: context });

  assert.equal(editor.replies.length, 1);
  const panel = editor.replies[0];
  assert.equal(panel.files.length, 1);
  const panelJson = JSON.stringify(panel.components);
  assert.match(panelJson, /publish:pickblock:/);
  assert.match(panelJson, /attachment:\/\/layout.png/);
  assert.match(panelJson, /1 · Text/);

  const move = fakeInteraction(context, {
    customId: `publish:block:${draftId}:b2:up`,
    isButton: () => true,
  });
  await handlePublishingComponent(move, { client: context.client, stores: context });

  assert.equal(move.replies.length, 1);
  const moved = JSON.stringify(move.replies[0].components);
  assert.ok(moved.indexOf('Second') < moved.indexOf('First'));
});

test('content can be added inside an existing container', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const part = {
    mode: 'components',
    nodes: [
      { type: 'content', content: 'Intro', button: null },
      { type: 'container', items: [{ type: 'content', content: 'Inside', button: null }] },
    ],
  };
  const template = await store.saveTemplate(templateInput({ part, variables: [] }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const draftId = /publish:add:([0-9a-f-]+)/.exec(JSON.stringify(sent[0]))?.[1];
  assert.ok(draftId);

  const form = fakeInteraction(context, {
    customId: `publish:content:${draftId}`,
    isModalSubmit: () => true,
    fields: {
      getTextInputValue: () => 'Added inside',
      getStringSelectValues: () => ['in:b2'],
    },
  });
  await handlePublishingComponent(form, { client: context.client, stores: context });

  assert.equal(sent.length, 2);
  const added = JSON.stringify(sent[1]);
  assert.match(added, /Added inside/);
  assert.match(added, /Intro/);
});

test('the preview offers one Add dropdown with every block type', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput({ variables: [] }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const preview = JSON.stringify(sent[0]);
  assert.match(preview, /publish:add:/);
  assert.match(preview, /Add a block/);
  assert.match(preview, /Edit this post/);
  for (const label of ['Add content', 'Add container', 'Add media', 'Add file', 'Add button']) {
    assert.equal(preview.includes(label), true, `${label} is missing`);
  }
  assert.equal(preview.includes('publish:addcontent'), false);
});

test('a button beside a text is its own block and moves to another text', () => {
  const nodes = [
    { type: 'content', content: 'One', button: { label: 'Read', style: 'link', url: 'https://a.example' } },
    { type: 'content', content: 'Two', button: null },
    { type: 'content', content: 'Three', button: { label: 'Write', style: 'secondary' } },
  ];
  assignIds(nodes);

  const entries = listEditableEntries(nodes);
  assert.deepEqual(
    entries.map((entry) => entry.number),
    ['1', '1b', '2', '3', '3b'],
  );
  assert.equal(blockOption(entries[1]).label, '1b · Button');
  assert.equal(blockOption(entries[1]).description, '"Read" beside block 1');

  assert.equal(moveButton(nodes, 'button~b1', 1), 'button~b2');
  assert.equal(nodes[0].button, null);
  assert.equal(nodes[1].button.label, 'Read');

  // A text that already has a button trades place, so no button is lost.
  assert.equal(moveButton(nodes, 'button~b2', 1), 'button~b3');
  assert.equal(nodes[2].button.label, 'Read');
  assert.equal(nodes[1].button.label, 'Write');
  assert.equal(moveButton(nodes, 'button~b3', 1), '');

  assert.equal(removeButton(nodes, 'button~b3'), true);
  assert.equal(nodes[2].button, null);
  assert.equal(removeButton(nodes, 'button~b3'), false);
  assert.equal(removeButton(nodes, 'button~b2'), true);
  assert.equal(nodes[1].button, null);
});

test('the container form offers no place inside another container', () => {
  const nodes = [{ type: 'container', items: [{ type: 'content', content: 'In' }] }];
  assignIds(nodes);

  const all = positionChoices(nodes).map((option) => option.value);
  assert.equal(all.includes(`in:${nodes[0].id}`), true);

  const flat = positionChoices(nodes, { containers: false }).map((option) => option.value);
  assert.deepEqual(flat, ['end', 'start']);
});

test('the layout editor moves a button to the next text block', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const part = {
    mode: 'components',
    nodes: [
      { type: 'content', content: 'One', button: { label: 'Go', style: 'secondary', actionId: 'a1' } },
      { type: 'content', content: 'Two', button: null },
    ],
  };
  const template = await store.saveTemplate(templateInput({ part, variables: [] }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const draftId = /publish:layout:([0-9a-f-]+)/.exec(JSON.stringify(sent[0]))?.[1];
  assert.ok(draftId);

  const editor = fakeInteraction(context, {
    customId: `publish:layout:${draftId}`,
    isButton: () => true,
  });
  await handlePublishingComponent(editor, { client: context.client, stores: context });
  assert.match(JSON.stringify(editor.replies[0].components), /1b · Button/);

  const move = fakeInteraction(context, {
    customId: `publish:block:${draftId}:button~b1:down`,
    isButton: () => true,
  });
  await handlePublishingComponent(move, { client: context.client, stores: context });

  assert.equal(move.replies.length, 1);
  assert.match(JSON.stringify(move.replies[0].components), /beside block 2/);
});

test('a canvas block keeps the text stored in the template', async () => {
  const banner = {
    id: 'c1',
    guildId: GUILD_ID,
    name: 'Banner',
    width: 60,
    height: 30,
    background: { type: 'color', color: '#101828', image: '', fit: 'cover', radius: 0 },
    overlay: { color: '#000000', opacity: 0 },
    elements: [
      {
        id: 'head',
        kind: 'text',
        name: 'Headline',
        text: 'Banner',
        x: 2,
        y: 2,
        width: 56,
        font: 'Poppins',
        size: 8,
        weight: 700,
        color: '#ffffff',
        align: 'left',
        lineHeight: 1.15,
        uppercase: false,
      },
    ],
  };
  const canvasStore = { get: (id) => (id === 'c1' ? banner : null) };

  const draw = async (stored, sent) => {
    const part = await fillCanvasImages(
      {
        mode: 'components',
        nodes: [
          { type: 'media', items: [], canvas: { templateId: 'c1', name: 'Banner', values: stored } },
        ],
      },
      { canvasStore, guildId: GUILD_ID, values: sent },
    );
    return part.nodes[0].items[0].upload.dataUrl;
  };

  const first = await draw({ head: 'One' });
  const second = await draw({ head: 'Two' });
  assert.ok(first.startsWith('data:image/png;base64,'));
  assert.notEqual(first, second);

  // A value of the publish form wins over the stored text.
  assert.equal(await draw({ head: 'One' }, { c1: { head: 'Two' } }), second);

  // An empty stored text keeps the text of the canvas.
  assert.equal(await draw({ head: '   ' }), await draw({}));
});

test('a template keeps its default color', async () => {
  const store = memoryStore();
  const saved = await store.saveTemplate(templateInput({ color: '#5865F2' }));
  assert.equal(saved.color, '#5865f2');

  const reloaded = new PublishingStore(store.db);
  await reloaded.load();
  assert.equal(reloaded.listTemplates(GUILD_ID)[0].color, '#5865f2');

  const plain = await store.saveTemplate(templateInput({ name: 'Other', color: 'nope' }));
  assert.equal(plain.color, '');
});

test('the API refuses a color that is not a hex value', async () => {
  const store = memoryStore();
  const context = fakeContext(store);

  await withServer(context, async (call) => {
    const bad = await call('/api/guilds/1/publishing/templates', {
      token: sessionToken(['1']),
      method: 'POST',
      body: templateInput({ color: 'blue' }),
    });
    assert.equal(bad.status, 400);

    const good = await call('/api/guilds/1/publishing/templates', {
      token: sessionToken(['1']),
      method: 'POST',
      body: templateInput({ color: '#ABCDEF' }),
    });
    assert.equal(good.status, 200);
    assert.equal((await good.json()).templates[0].color, '#abcdef');
  });
});

test('the preview keeps every control in one edit box', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput({ variables: [] }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const components = sent[0].components;
  // The message boxes come first; the last box holds the whole editor.
  for (const box of components.slice(0, -1)) {
    assert.equal(JSON.stringify(box).includes('publish:send:'), false);
    assert.equal(JSON.stringify(box).includes('Edit this post'), false);
  }

  const editBox = JSON.stringify(components[components.length - 1]);
  for (const button of ['publish:add:', 'publish:send:', 'publish:layout:', 'publish:cancel:']) {
    assert.match(editBox, new RegExp(button));
  }
  assert.match(editBox, /Edit this post/);
  assert.match(editBox, /Add a block or use the buttons below/);
  assert.match(editBox, /not sent with the message/);
  assert.equal(editBox.includes('accent_color'), false);
});

function bannerTemplate() {
  return {
    id: 'cv1',
    guildId: GUILD_ID,
    name: 'Banner',
    width: 120,
    height: 60,
    background: { type: 'color', color: '#101828', image: '', fit: 'cover', radius: 0 },
    overlay: { color: '#000000', opacity: 0 },
    elements: [
      {
        id: 'head',
        kind: 'text',
        name: 'Headline',
        text: 'Banner',
        x: 2,
        y: 2,
        width: 116,
        font: 'Poppins',
        size: 12,
        weight: 700,
        color: '#ffffff',
        align: 'left',
        lineHeight: 1.15,
        uppercase: false,
      },
    ],
  };
}

/** A context whose canvas store holds the banner of `bannerTemplate()`. */
function canvasContext(part, sent) {
  const store = memoryStore();
  const banner = bannerTemplate();
  const context = fakeContext(store, sent, {
    canvas: { get: (id) => (id === banner.id ? banner : null) },
  });
  return { store, context };
}

function canvasPart(blocks = 1) {
  const nodes = [{ type: 'content', content: '## {title}', button: null }];
  for (let index = 0; index < blocks; index += 1) {
    nodes.push({ type: 'media', items: [], canvas: { templateId: 'cv1', name: 'Banner', values: {} } });
  }
  return { mode: 'components', nodes };
}

async function pickTemplate(context, template) {
  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });
}

test('a canvas of the template can be written in Discord', async () => {
  resetPublishingDrafts();
  const sent = [];
  const { store, context } = canvasContext(canvasPart(), sent);
  const template = await store.saveTemplate(
    templateInput({ part: canvasPart(), variables: [] }),
  );

  await pickTemplate(context, template);

  const draftId = /publish:canvas:([0-9a-f-]+)/.exec(JSON.stringify(sent[0]))?.[1];
  assert.ok(draftId, 'the preview offers Edit canvas');

  const open = fakeInteraction(context, {
    customId: `publish:canvas:${draftId}`,
    isButton: () => true,
  });
  await handlePublishingComponent(open, { client: context.client, stores: context });

  const customId = open.modal?.data?.custom_id ?? '';
  assert.match(customId, /^publish:canvasfill:/);
  const modal = JSON.stringify(open.modal);
  assert.match(modal, /c:head/);
  assert.match(modal, /Headline/);

  const submit = fakeInteraction(context, {
    customId,
    isModalSubmit: () => true,
    fields: { getTextInputValue: (key) => (key === 'c:head' ? 'Season three' : '') },
  });
  await handlePublishingComponent(submit, { client: context.client, stores: context });
  assert.match(JSON.stringify(submit.replies[0]), /Canvas updated/);

  // The value stays on the block, so the form shows it again.
  const again = fakeInteraction(context, {
    customId: `publish:canvas:${draftId}`,
    isButton: () => true,
  });
  await handlePublishingComponent(again, { client: context.client, stores: context });
  assert.match(JSON.stringify(again.modal), /Season three/);
});

test('a post with two canvases asks which one to change', async () => {
  resetPublishingDrafts();
  const sent = [];
  const { store, context } = canvasContext(canvasPart(2), sent);
  const template = await store.saveTemplate(
    templateInput({ part: canvasPart(2), variables: [] }),
  );

  await pickTemplate(context, template);
  const draftId = /publish:canvas:([0-9a-f-]+)/.exec(JSON.stringify(sent[0]))?.[1];
  assert.ok(draftId);

  const open = fakeInteraction(context, {
    customId: `publish:canvas:${draftId}`,
    isButton: () => true,
  });
  await handlePublishingComponent(open, { client: context.client, stores: context });

  assert.equal(open.modal, undefined, 'the button asks first');
  const picker = JSON.stringify(open.replies[0]);
  assert.match(picker, /more than one canvas/);
  const options = [...picker.matchAll(/"value":"(b\d+)"/g)].map((match) => match[1]);
  assert.equal(options.length, 2);

  const choose = fakeInteraction(context, {
    customId: `publish:canvaspick:${draftId}`,
    values: [options[1]],
    isStringSelectMenu: () => true,
  });
  await handlePublishingComponent(choose, { client: context.client, stores: context });
  assert.match(choose.modal?.data?.custom_id ?? '', new RegExp(`:${options[1]}$`));
});

test('an expired preview takes its message out of the channel', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput({ variables: [] }));

  try {
    setPublishingDraftTtl(30);
    await pickTemplate(context, template);
    assert.equal(sent.length, 1);

    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.deepEqual(context.deleted, ['99-1']);
  } finally {
    setPublishingDraftTtl(30 * 60 * 1000);
    resetPublishingDrafts();
  }
});

test('a press on a dead preview removes the message', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const context = fakeContext(store, []);
  const deleted = [];
  const message = {
    id: 'm1',
    author: { id: 'bot' },
    components: [{ components: [{ customId: 'publish:send:gone' }] }],
    delete: async () => {
      deleted.push('m1');
    },
  };

  const press = fakeInteraction(context, {
    customId: 'publish:send:gone',
    isButton: () => true,
    message,
  });
  await handlePublishingComponent(press, { client: context.client, stores: context });

  assert.match(JSON.stringify(press.replies[0]), /expired/);
  assert.deepEqual(deleted, ['m1']);
});

test('a restart removes the previews of the team channel', async () => {
  const removed = [];
  const preview = {
    id: 'p1',
    author: { id: 'bot' },
    components: [{ components: [{ customId: 'publish:send:abc' }] }],
    delete: async () => {
      removed.push('p1');
    },
  };
  const panel = {
    id: 'p2',
    author: { id: 'bot' },
    components: [{ components: [{ customId: 'publish:pick' }] }],
    delete: async () => {
      removed.push('p2');
    },
  };
  const fromAMember = {
    id: 'p3',
    author: { id: 'someone' },
    components: [],
    delete: async () => {
      removed.push('p3');
    },
  };

  const channel = {
    id: '11',
    messages: {
      fetch: async () => ({ values: () => [preview, panel, fromAMember].values() }),
    },
  };
  const client = { user: { id: 'bot' }, channels: { fetch: async () => channel } };
  const publishing = { settingsFor: () => ({ teamChannelId: '11' }) };

  assert.equal(await clearStalePreviews(client, publishing, GUILD_ID), 1);
  assert.deepEqual(removed, ['p1']);

  // A server without a team channel has nothing to clean.
  assert.equal(await clearStalePreviews(client, { settingsFor: () => ({}) }, GUILD_ID), 0);
});

test('the Add dropdown clears after a pick', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput({ variables: [] }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const draftId = /publish:add:([0-9a-f-]+)/.exec(JSON.stringify(sent[0]))?.[1];
  assert.ok(draftId);

  const edits = [];
  const add = fakeInteraction(context, {
    customId: `publish:add:${draftId}`,
    values: ['content'],
    isStringSelectMenu: () => true,
    message: { edit: async (payload) => edits.push(payload) },
  });
  await handlePublishingComponent(add, { client: context.client, stores: context });

  assert.ok(add.modal, 'the pick opens the form');
  assert.equal(edits.length, 1);
  assert.equal(JSON.stringify(edits[0]).includes('"default"'), false);
});

test('a container added in Discord gets the template color', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput({ variables: [], color: '#5865f2' }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const draftId = /publish:add:([0-9a-f-]+)/.exec(JSON.stringify(sent[0]))?.[1];
  assert.ok(draftId);

  const form = fakeInteraction(context, {
    customId: `publish:container:${draftId}`,
    isModalSubmit: () => true,
    fields: {
      getTextInputValue: () => 'Box text',
      getStringSelectValues: () => ['end'],
    },
  });
  await handlePublishingComponent(form, { client: context.client, stores: context });

  assert.equal(sent.length, 2);
  assert.match(JSON.stringify(sent[1]), new RegExp(`"accent_color":${0x5865f2}`));
});

test('media can be uploaded instead of linked', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput({ variables: [] }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const draftId = /publish:add:([0-9a-f-]+)/.exec(JSON.stringify(sent[0]))?.[1];
  assert.ok(draftId);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, arrayBuffer: async () => Buffer.from('fake-image') });
  try {
    const form = fakeInteraction(context, {
      customId: `publish:media:${draftId}`,
      isModalSubmit: () => true,
      fields: {
        getTextInputValue: () => '',
        getStringSelectValues: () => ['end'],
        getUploadedFiles: () =>
          new Map([
            [
              '0',
              {
                name: 'shot.png',
                contentType: 'image/png',
                size: 10,
                url: 'https://cdn.example.com/shot.png',
              },
            ],
          ]),
      },
    });
    await handlePublishingComponent(form, { client: context.client, stores: context });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(sent.length, 2);
  assert.equal(sent[1].files.length, 1);
  assert.equal(sent[1].files[0].name, 'shot.png');
  assert.match(JSON.stringify(sent[1].components), /attachment:\/\/shot\.png/);
});

test('a media form without links and without images is refused', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(templateInput({ variables: [] }));

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const draftId = /publish:add:([0-9a-f-]+)/.exec(JSON.stringify(sent[0]))?.[1];
  const form = fakeInteraction(context, {
    customId: `publish:media:${draftId}`,
    isModalSubmit: () => true,
    fields: {
      getTextInputValue: () => '',
      getStringSelectValues: () => ['end'],
      getUploadedFiles: () => new Map(),
    },
  });
  await handlePublishingComponent(form, { client: context.client, stores: context });

  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(form.replies[0]), /at least one image/);
});

test('the cleanup keeps the panel and a message it is told to keep', async () => {
  const deleted = [];
  const channel = {
    messages: {
      fetch: async () =>
        new Map([
          ['panel-1', { id: 'panel-1', author: { id: 'bot' }, delete: async () => deleted.push('panel-1') }],
          ['sent-1', { id: 'sent-1', author: { id: 'bot' }, delete: async () => deleted.push('sent-1') }],
          ['preview-1', { id: 'preview-1', author: { id: 'bot' }, delete: async () => deleted.push('preview-1') }],
        ]),
    },
  };
  const client = { user: { id: 'bot' }, channels: { fetch: async () => channel } };
  const publishing = { settingsFor: () => ({ panelMessageId: 'panel-1' }) };

  const removed = await clearPublishingChannel(client, publishing, GUILD_ID, CHANNEL_ID, [
    'sent-1',
  ]);

  assert.equal(removed, 1);
  assert.deepEqual(deleted, ['preview-1']);
});

test('the panel shows whether a template has a canvas', () => {
  const withCanvas = JSON.stringify(
    publishPanelPayload([
      {
        id: 'a',
        name: 'Announcement',
        channelId: CHANNEL_ID,
        variables: [],
        part: {
          mode: 'components',
          nodes: [{ type: 'media', items: [], canvas: { templateId: 'c1', name: 'Banner' } }],
        },
      },
    ]),
  );
  assert.match(withCanvas, /1 canvas/);

  const plain = JSON.stringify(
    publishPanelPayload([
      { id: 'a', name: 'Announcement', channelId: CHANNEL_ID, variables: [], part: PART },
    ]),
  );
  assert.match(plain, /no canvas/);
});

test('cancel clears the channel and keeps the panel', async () => {
  resetPublishingDrafts();
  setPublishingCleanupDelay(0);
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  await store.saveSettings(GUILD_ID, { teamChannelId: CHANNEL_ID, panelMessageId: 'panel-1' });
  const template = await store.saveTemplate(templateInput({ variables: [] }));

  const channel = context.client.guilds.cache.get(GUILD_ID).channels.cache.get(CHANNEL_ID);
  const deleted = [];
  channel.messages.fetch = async (arg) => {
    if (arg && typeof arg === 'object') {
      return new Map([
        [
          'panel-1',
          { id: 'panel-1', author: { id: 'bot' }, delete: async () => deleted.push('panel-1') },
        ],
        [
          'preview-1',
          { id: 'preview-1', author: { id: 'bot' }, delete: async () => deleted.push('preview-1') },
        ],
        [
          'user-1',
          { id: 'user-1', author: { id: 'user' }, delete: async () => deleted.push('user-1') },
        ],
      ]);
    }
    return null;
  };

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const draftId = /publish:cancel:([0-9a-f-]+)/.exec(JSON.stringify(sent[0]))?.[1];
  assert.ok(draftId);

  const cancel = fakeInteraction(context, {
    customId: `publish:cancel:${draftId}`,
    isButton: () => true,
  });
  await handlePublishingComponent(cancel, { client: context.client, stores: context });
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.deepEqual(deleted, ['preview-1']);
  assert.match(JSON.stringify(cancel.replies[0]), /cancelled/);
  assert.equal(
    JSON.parse(JSON.stringify(cancel.replies[0])).components[0].accent_color,
    toneColor('error'),
  );
  setPublishingCleanupDelay(10_000);
});

const STANDARD_PART = {
  mode: 'components',
  nodes: [
    {
      type: 'content',
      content:
        '{server.name} | {server.member_count} | {channel.name} | {channel.mention} | ' +
        '{author.mention} | {author.name} | {author.username} | {timestamp.relative} | ' +
        'Fable {version.fable} | Zepp {version.zepp}',
      button: null,
    },
  ],
};

test('standard values fill what they know and skip the rest', () => {
  const values = standardValues({
    guild: { name: 'One', memberCount: 1234 },
    channel: { id: '10', name: 'news' },
    author: { id: '5', name: 'Ada', username: 'ada' },
    version: '1.0.0-beta',
  });

  assert.equal(values['server.name'], 'One');
  assert.equal(values['server.member_count'], '1,234');
  assert.equal(values['channel.name'], 'news');
  assert.equal(values['channel.mention'], '<#10>');
  assert.equal(values['author.mention'], '<@5>');
  assert.equal(values['author.name'], 'Ada');
  assert.equal(values['author.username'], 'ada');
  assert.match(values['timestamp.full'], /^\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}$/);
  assert.match(values['timestamp.date'], /^\d{2}\.\d{2}\.\d{4}$/);
  assert.match(values['timestamp.time'], /^\d{2}:\d{2}$/);
  assert.match(values['timestamp.relative'], /^<t:\d+:R>$/);
  assert.equal(values['version.fable'], '1.0.0-beta');
  assert.equal(values['version.zepp'], undefined);
  assert.equal(values['server.missing'], undefined);
});

test('a dashboard post fills the standard variables', async () => {
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(
    templateInput({ part: STANDARD_PART, variables: [] }),
  );

  await withServer(context, async (call) => {
    const response = await call(`/api/guilds/1/publishing/templates/${template.id}/send`, {
      token: sessionToken(['1']),
      method: 'POST',
      body: { values: {}, standardValues: { 'version.zepp': '2.3.4' } },
    });
    assert.equal(response.status, 200);

    const json = JSON.stringify(sent[0]);
    assert.match(json, /One/);
    assert.match(json, /1,234/);
    assert.match(json, /announcements/);
    assert.match(json, /<#10>/);
    assert.match(json, new RegExp(`<@${MEMBER_ID}>`));
    assert.match(json, /tester/);
    assert.match(json, /<t:\d+:R>/);
    assert.match(json, /Fable test/);
    assert.match(json, /Zepp 2\.3\.4/);
    assert.doesNotMatch(json, /\{version\.zepp\}/);
  });
});

test('a missing Zepp version keeps its token', async () => {
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(
    templateInput({ part: STANDARD_PART, variables: [] }),
  );

  await withServer(context, async (call) => {
    const response = await call(`/api/guilds/1/publishing/templates/${template.id}/send`, {
      token: sessionToken(['1']),
      method: 'POST',
      body: { values: {} },
    });
    assert.equal(response.status, 200);
    assert.match(JSON.stringify(sent[0]), /\{version\.zepp\}/);
  });
});

test('the Discord panel fills the standard variables too', async () => {
  resetPublishingDrafts();
  const store = memoryStore();
  const sent = [];
  const context = fakeContext(store, sent);
  const template = await store.saveTemplate(
    templateInput({ part: STANDARD_PART, variables: [] }),
  );

  const pick = fakeInteraction(context, {
    customId: 'publish:pick',
    values: [template.id],
    isStringSelectMenu: () => true,
    message: { edit: async () => {} },
  });
  await handlePublishingComponent(pick, { client: context.client, stores: context });

  const preview = JSON.stringify(sent[0]);
  assert.match(preview, /One/);
  assert.match(preview, /announcements/);
  assert.match(preview, /<#10>/);
  assert.match(preview, new RegExp(`<@${MEMBER_ID}>`));
  assert.doesNotMatch(preview, /\{version\.fable\}/);

  const draftId = /publish:send:([0-9a-f-]+)/.exec(preview)?.[1];
  assert.ok(draftId);

  const send = fakeInteraction(context, {
    customId: `publish:send:${draftId}`,
    isButton: () => true,
  });
  await handlePublishingComponent(send, { client: context.client, stores: context });

  const json = JSON.stringify(sent[1]);
  assert.match(json, /One/);
  assert.doesNotMatch(json, /\{version\.fable\}/);
});
