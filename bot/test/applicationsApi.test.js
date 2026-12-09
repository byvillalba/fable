import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChannelType, Collection, PermissionsBitField } from 'discord.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { ActionStore } from '../src/lib/actions/index.js';
import { ApplicationStore } from '../src/lib/applications/index.js';
import { createApiServer } from '../src/api.js';

const SECRET = 'application-test-secret';
const GUILD = '111111111111111111';
const OTHER_GUILD = '333333333333333333';
const ROLE = '222222222222222222';
const CATEGORY = '444444444444444444';
const USER_A = '666666666666666666';
const USER_B = '777777777777777777';
const TICKET = '888888888888888888';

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

async function withServer(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-applications-api-'));
  const db = await openDatabase(dir);
  const actions = new ActionStore(db);
  await actions.load();
  const applications = new ApplicationStore(db);
  const everyone = { id: GUILD, name: '@everyone' };
  const role = {
    id: ROLE,
    name: 'Moderator',
    hexColor: '#5865f2',
    managed: false,
    position: 1,
    editable: true,
  };
  const roles = new Collection([
    [everyone.id, everyone],
    [role.id, role],
  ]);
  roles.everyone = everyone;
  const channels = new Collection([
    [
      CATEGORY,
      { id: CATEGORY, name: 'Applications', type: ChannelType.GuildCategory, rawPosition: 0 },
    ],
  ]);
  const guild = {
    id: GUILD,
    name: 'Test Server',
    iconURL: () => null,
    description: null,
    memberCount: 2,
    ownerId: '999999999999999999',
    createdAt: new Date(),
    joinedAt: new Date(),
    channels: {
      cache: channels,
      create: async ({ name, type }) => {
        const channel = { id: '555555555555555555', name, type, rawPosition: channels.size };
        channels.set(channel.id, channel);
        return channel;
      },
    },
    roles: { cache: roles, everyone },
    members: {
      me: {
        permissions: new PermissionsBitField([PermissionsBitField.Flags.ManageChannels]),
        roles: { highest: { position: 10 } },
      },
      fetch: async (id) => ({
        id,
        displayName: 'Applicant',
        displayAvatarURL: () => null,
        user: { tag: 'applicant#0001', displayAvatarURL: () => null },
        roles: { add: async () => {} },
      }),
    },
  };
  const ticket = {
    id: TICKET,
    send: async () => {},
    delete: async () => {},
    setParent: async () => {},
    permissionOverwrites: { edit: async () => {} },
  };
  const client = {
    isReady: () => true,
    guilds: { cache: new Collection([[GUILD, guild]]) },
    channels: { fetch: async (id) => (id === TICKET ? ticket : null) },
    users: { cache: new Collection() },
    user: { id: '999999999999999998' },
    application: null,
  };
  const server = createApiServer({
    client,
    config: {
      clientId: '999999999999999998',
      owners: [],
      dashboard: { token: '', sessionSecret: SECRET, dir: '', host: '127.0.0.1', port: 0 },
    },
    actions,
    applications,
    messages: {},
    presence: {},
    stats: { forGuild: () => ({ messagesSent: 0, actionRuns: 0 }) },
    version: 'test',
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ base, applications, actions });
  } finally {
    server.close();
    await once(server, 'close');
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

async function api(base, token, route, options = {}) {
  return fetch(`${base}${route}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
}

const ruleBody = {
  roleId: ROLE,
  questions: ['Why do you want to join?'],
  modal: {
    title: 'Join the team',
    components: [
      {
        type: 'textInput',
        label: 'About you',
        description: '',
        style: 'paragraph',
        placeholder: '',
        minLength: 0,
        maxLength: 1000,
        required: true,
      },
    ],
  },
  ticketMessage: {
    mode: 'components',
    nodes: [
      { type: 'content', content: 'Application from {user}', button: null },
      {
        type: 'row',
        buttons: [
          {
            label: 'Accept',
            style: 'success',
            emoji: '',
            actionId: 'application-review:accept',
            url: '',
            ephemeral: false,
          },
          {
            label: 'Reject',
            style: 'danger',
            emoji: '',
            actionId: 'application-review:reject',
            url: '',
            ephemeral: false,
          },
        ],
      },
    ],
  },
  closesAt: null,
  maxApplications: 10,
  categoryId: CATEGORY,
  archiveMode: 'delete',
  archiveDeleteDays: 7,
  reviewerRoleIds: [],
};

test('application rules require a session, create their action and clean it up', async () => {
  await withServer(async ({ base, actions }) => {
    assert.equal((await api(base, null, `/api/guilds/${GUILD}/applications`)).status, 401);
    assert.equal(
      (await api(base, sessionToken([OTHER_GUILD]), `/api/guilds/${GUILD}/applications`)).status,
      403,
    );

    const token = sessionToken([GUILD]);
    const empty = await api(base, token, `/api/guilds/${GUILD}/applications`);
    assert.equal(empty.status, 200);
    assert.deepEqual((await empty.json()).rules, []);

    const categories = await api(base, token, `/api/guilds/${GUILD}/categories`);
    assert.equal(categories.status, 200);
    assert.equal((await categories.json()).categories[0].name, 'Applications');

    const invalid = await api(base, token, `/api/guilds/${GUILD}/applications/rules`, {
      method: 'POST',
      body: JSON.stringify({ ...ruleBody, archiveMode: 'archive', archiveCategoryId: '' }),
    });
    assert.equal(invalid.status, 400);

    const missingReview = await api(base, token, `/api/guilds/${GUILD}/applications/rules`, {
      method: 'POST',
      body: JSON.stringify({
        ...ruleBody,
        ticketMessage: {
          mode: 'components',
          nodes: [{ type: 'content', content: 'Application from {user}', button: null }],
        },
      }),
    });
    assert.equal(missingReview.status, 400);
    assert.match((await missingReview.json()).error, /Accept and Reject review buttons/);

    const created = await api(base, token, `/api/guilds/${GUILD}/applications/rules`, {
      method: 'POST',
      body: JSON.stringify(ruleBody),
    });
    assert.equal(created.status, 200);
    const payload = await created.json();
    assert.equal(payload.rules.length, 1);
    assert.equal(payload.rule.actionName, 'Application: Moderator');
    assert.equal(payload.rule.categoryName, 'Applications');
    assert.equal(payload.rule.active, false);
    assert.equal(payload.rule.modal.title, 'Join the team');
    assert.equal(payload.rule.modal.components[0].label, 'About you');
    assert.equal(payload.rule.ticketMessageMode, 'custom');
    assert.equal(payload.rule.ticketMessage.mode, 'components');
    assert.equal(payload.rule.maxApplications, 10);
    assert.equal(payload.rule.applicationCount, 0);

    const allActions = actions.list(GUILD);
    assert.equal(allActions.length, 1);
    assert.equal(allActions[0].type, 'application');

    const blockedAction = await api(
      base,
      token,
      `/api/guilds/${GUILD}/actions/${allActions[0].id}`,
      { method: 'DELETE' },
    );
    assert.equal(blockedAction.status, 409);

    const duplicate = await api(base, token, `/api/guilds/${GUILD}/applications/rules`, {
      method: 'POST',
      body: JSON.stringify(ruleBody),
    });
    assert.equal(duplicate.status, 400);

    const deleted = await api(
      base,
      token,
      `/api/guilds/${GUILD}/applications/rules/${payload.rule.id}`,
      { method: 'DELETE' },
    );
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).rules.length, 0);
    assert.equal(actions.list(GUILD).length, 0);
  });
});

test('application modals are saved per server and limited to three', async () => {
  await withServer(async ({ base }) => {
    const token = sessionToken([GUILD]);
    const route = `/api/guilds/${GUILD}/applications/modals`;

    assert.equal((await api(base, null, route)).status, 401);
    assert.equal((await api(base, sessionToken([OTHER_GUILD]), route)).status, 403);

    const empty = await api(base, token, route);
    assert.equal(empty.status, 200);
    assert.deepEqual((await empty.json()).modals, []);

    const ids = [];
    for (const name of ['Moderator form', 'Helper form', 'Builder form']) {
      const saved = await api(base, token, route, {
        method: 'POST',
        body: JSON.stringify({ name, modal: ruleBody.modal }),
      });
      assert.equal(saved.status, 200);
      const payload = await saved.json();
      assert.equal(payload.modals.length, ids.length + 1);
      ids.push(payload.modal.id);
    }

    const fourth = await api(base, token, route, {
      method: 'POST',
      body: JSON.stringify({ name: 'Fourth form', modal: ruleBody.modal }),
    });
    assert.equal(fourth.status, 400);
    assert.match((await fourth.json()).error, /at most 3 application modals/);

    const updated = await api(base, token, route, {
      method: 'POST',
      body: JSON.stringify({
        id: ids[0],
        name: 'Renamed form',
        modal: { ...ruleBody.modal, title: 'Updated title' },
      }),
    });
    assert.equal(updated.status, 200);
    const updatedPayload = await updated.json();
    assert.equal(updatedPayload.modal.name, 'Renamed form');
    assert.equal(updatedPayload.modal.modal.title, 'Updated title');

    const deleted = await api(base, token, `${route}/${ids[0]}`, { method: 'DELETE' });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).modals.length, 2);
  });
});

test('category quick setup creates a category and rejects duplicate names', async () => {
  await withServer(async ({ base }) => {
    const token = sessionToken([GUILD]);
    const created = await api(base, token, `/api/guilds/${GUILD}/categories`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Team Tickets' }),
    });
    assert.equal(created.status, 200);
    const payload = await created.json();
    assert.equal(payload.category.name, 'team-tickets');
    assert.ok(payload.category.id);

    const duplicate = await api(base, token, `/api/guilds/${GUILD}/categories`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Team Tickets' }),
    });
    assert.equal(duplicate.status, 409);
  });
});

test('dashboard decisions close tickets through the same flow', async () => {
  await withServer(async ({ base, applications, actions }) => {
    const token = sessionToken([GUILD]);
    const action = await actions.create(GUILD, {
      name: 'Application: Moderator',
      type: 'application',
      guildId: GUILD,
    });
    const rule = applications.createRule(
      GUILD,
      { ...ruleBody, categoryId: '', maxApplications: 2 },
      action.id,
    );
    const first = applications.createApplication({
      guildId: GUILD,
      ruleId: rule.id,
      userId: USER_A,
      userTag: 'a#0001',
      channelId: TICKET,
      answers: [],
      text: 'First',
    });
    const second = applications.createApplication({
      guildId: GUILD,
      ruleId: rule.id,
      userId: USER_B,
      userTag: 'b#0001',
      channelId: TICKET,
      answers: [],
      text: 'Second',
    });

    const accepted = await api(
      base,
      token,
      `/api/guilds/${GUILD}/applications/${first.id}/accept`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(accepted.status, 200);
    assert.equal(applications.getApplication(GUILD, first.id), null);

    const denied = await api(
      base,
      token,
      `/api/guilds/${GUILD}/applications/${second.id}/deny`,
      { method: 'POST', body: JSON.stringify({ reason: 'Not enough experience.' }) },
    );
    assert.equal(denied.status, 200);
    assert.equal(applications.listOpen(GUILD).length, 0);
    assert.equal(applications.getApplication(GUILD, second.id), null);

    await actions.markSent([action.id]);
    const closed = await api(base, token, `/api/guilds/${GUILD}/applications`);
    assert.equal(closed.status, 200);
    const closedRule = (await closed.json()).rules.find((entry) => entry.id === rule.id);
    assert.equal(closedRule.applicationCount, 2);
    assert.equal(closedRule.maxApplications, 2);
    assert.equal(closedRule.active, false);
    assert.equal(closedRule.closed, true);
    assert.equal(closedRule.reopenPending, false);

    const updated = await api(
      base,
      token,
      `/api/guilds/${GUILD}/applications/rules`,
      {
        method: 'POST',
        body: JSON.stringify({
          ...ruleBody,
          id: rule.id,
          categoryId: '',
          maxApplications: 2,
        }),
      },
    );
    assert.equal(updated.status, 200);
    const updatedRule = (await updated.json()).rule;
    assert.equal(updatedRule.applicationCount, 2);
    assert.equal(updatedRule.active, false);
    assert.equal(updatedRule.closed, true);
    assert.equal(updatedRule.reopenPending, true);

    const again = await api(
      base,
      token,
      `/api/guilds/${GUILD}/applications/${second.id}/deny`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(again.status, 409);
  });
});
