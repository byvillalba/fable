import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { ActionStore } from '../src/lib/actions/index.js';
import { GuildRetentionStore, RETENTION_MS } from '../src/lib/core/guildRetention.js';
import { ApplicationStore } from '../src/lib/applications/index.js';
import { sendMessage } from '../src/api.js';

const GUILD_A = '111111111111111111';
const GUILD_B = '333333333333333333';
const ROLE_A = '222222222222222222';
const CATEGORY_A = '444444444444444444';
const CHANNEL_A = '555555555555555555';
const USER_A = '666666666666666666';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-applications-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('application rules and open applications stay per server', async () => {
  await withDatabase(async (db) => {
    const store = new ApplicationStore(db);
    const rule = store.createRule(
      GUILD_A,
      {
        roleId: ROLE_A,
        questions: ['Why do you want to join?'],
        closesAt: '2030-01-01T00:00:00.000Z',
        categoryId: CATEGORY_A,
        archiveMode: 'archive',
        archiveCategoryId: CATEGORY_A,
        archiveDeleteDays: 7,
        reviewerRoleIds: [ROLE_A],
      },
      'action-1',
    );

    assert.equal(rule.guildId, GUILD_A);
    assert.equal(rule.questions.length, 2);
    assert.equal(rule.modal.components.length, 2);
    assert.equal(rule.modal.components[0].label, 'Why do you want to join?');
    assert.equal(rule.archiveMode, 'archive');
    assert.equal(store.listRules(GUILD_B).length, 0);
    assert.throws(
      () => store.createRule(GUILD_A, { roleId: ROLE_A }, 'action-2'),
      /already an application rule/,
    );

    const application = store.createApplication({
      guildId: GUILD_A,
      ruleId: rule.id,
      userId: USER_A,
      userTag: 'applicant#0001',
      channelId: CHANNEL_A,
      answers: [{ question: 'Why do you want to join?', answer: 'I want to help.' }],
      text: 'I have moderation experience.',
    });

    assert.equal(application.status, 'open');
    assert.equal(store.findOpenForUser(GUILD_A, USER_A)?.id, application.id);
    assert.equal(store.findOpenForUser(GUILD_B, USER_A), null);
    assert.throws(
      () =>
        store.createApplication({
          guildId: GUILD_A,
          ruleId: rule.id,
          userId: USER_A,
          channelId: CHANNEL_A,
        }),
      /already has an open application/,
    );

    store.saveModal(GUILD_A, { name: 'Saved application form', modal: rule.modal });
    assert.equal(store.listModals(GUILD_A).length, 1);

    assert.equal(store.countOpenForRule(GUILD_A, rule.id), 1);
    assert.equal(store.setDecision(application.id, { status: 'accepted' }), true);
    assert.equal(store.listOpen(GUILD_A).length, 0);
    assert.equal(store.countOpenForRule(GUILD_A, rule.id), 0);

    store.markArchived(application.id, new Date(Date.now() - 1000).toISOString());
    assert.equal(store.dueArchived().length, 1);

    const retention = new GuildRetentionStore(db);
    await retention.markLeft(GUILD_A);
    const removed = await retention.purgeExpired(
      (guildId) => store.removeForGuild(guildId),
      Date.now() + RETENTION_MS + 1000,
    );
    assert.equal(removed, 1);
    assert.equal(store.listRules(GUILD_A).length, 0);
    assert.equal(store.listModals(GUILD_A).length, 0);
    assert.equal(store.dueArchived().length, 0);
    assert.deepEqual(store.listGuildIds(), []);
  });
});

test('an application limit counts decided applications and closes the window', async () => {
  await withDatabase(async (db) => {
    const store = new ApplicationStore(db);
    const rule = store.createRule(
      GUILD_A,
      { roleId: ROLE_A, maxApplications: 2 },
      'action-1',
    );

    assert.equal(rule.maxApplications, 2);
    assert.equal(rule.applicationCount, 0);

    const first = store.createApplication({
      guildId: GUILD_A,
      ruleId: rule.id,
      userId: USER_A,
      channelId: CHANNEL_A,
    });
    store.createApplication({
      guildId: GUILD_A,
      ruleId: rule.id,
      userId: '777777777777777777',
      channelId: CHANNEL_A,
    });

    assert.equal(store.getRule(GUILD_A, rule.id).applicationCount, 2);
    assert.equal(store.setDecision(first.id, { status: 'accepted' }), true);
    store.removeApplication(first.id);

    const closed = store.getRule(GUILD_A, rule.id);
    assert.equal(closed.applicationCount, 2);
    assert.throws(
      () =>
        store.createApplication({
          guildId: GUILD_A,
          ruleId: rule.id,
          userId: '888888888888888888',
          channelId: CHANNEL_A,
        }),
      /application window has closed/,
    );

    const updated = store.updateRule(GUILD_A, rule.id, {
      ...closed,
      maxApplications: 3,
    });
    assert.equal(updated.maxApplications, 3);
    assert.equal(updated.applicationCount, 2);
    store.createApplication({
      guildId: GUILD_A,
      ruleId: rule.id,
      userId: '888888888888888888',
      channelId: CHANNEL_A,
    });
    assert.equal(store.getRule(GUILD_A, rule.id).applicationCount, 3);

    const unlimited = store.createRule(
      GUILD_B,
      { roleId: ROLE_A, maxApplications: 0 },
      'action-2',
    );
    assert.equal(unlimited.maxApplications, null);

    assert.throws(
      () =>
        store.createRule(
          GUILD_B,
          { roleId: ROLE_A, maxApplications: 1001 },
          'action-3',
        ),
      /0 for unlimited/,
    );
  });
});

test('sending an application action starts a new window and resets its count', async () => {
  await withDatabase(async (db) => {
    const actions = new ActionStore(db);
    await actions.load();
    const action = await actions.create(GUILD_A, {
      name: 'Application: Moderator',
      type: 'application',
      guildId: GUILD_A,
    });
    const applications = new ApplicationStore(db);
    const rule = applications.createRule(GUILD_A, { roleId: ROLE_A }, action.id);

    applications.createApplication({
      guildId: GUILD_A,
      ruleId: rule.id,
      userId: USER_A,
      channelId: CHANNEL_A,
    });
    assert.equal(applications.getRule(GUILD_A, rule.id).applicationCount, 1);

    applications.setReopenPending(GUILD_A, rule.id, true);
    assert.equal(applications.getRule(GUILD_A, rule.id).reopenPending, true);

    const sent = [];
    const channel = {
      id: CHANNEL_A,
      guildId: GUILD_A,
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async (payload) => {
        sent.push(payload);
        return { id: 'message-1', url: 'https://discord.com/channels/1/2/3' };
      },
    };
    const client = {
      channels: { fetch: async () => channel },
      user: { id: '999999999999999999' },
    };
    const body = {
      guildId: GUILD_A,
      channelId: CHANNEL_A,
      parts: [
        {
          content: 'Apply now',
          embed: null,
          buttons: [{ label: 'Apply', actionId: action.id, style: 'primary' }],
          select: null,
        },
      ],
    };

    await sendMessage({
      client,
      actions,
      applications,
      stats: { addMessagesSent: () => {} },
      body,
    });
    assert.equal(sent.length, 1);
    let current = applications.getRule(GUILD_A, rule.id);
    assert.equal(current.applicationCount, 0);
    assert.equal(current.reopenPending, false);

    applications.createApplication({
      guildId: GUILD_A,
      ruleId: rule.id,
      userId: '777777777777777777',
      channelId: CHANNEL_A,
    });
    await sendMessage({
      client,
      actions,
      applications,
      stats: { addMessagesSent: () => {} },
      body,
    });
    current = applications.getRule(GUILD_A, rule.id);
    assert.equal(current.applicationCount, 1);
  });
});

test('an application modal stores every Discord field type and a ticket message', async () => {
  await withDatabase(async (db) => {
    const store = new ApplicationStore(db);
    const rule = store.createRule(
      GUILD_A,
      {
        roleId: ROLE_A,
        modal: {
          title: 'Join the team',
          components: [
            { type: 'textDisplay', content: 'Read the rules first.' },
            {
              type: 'textInput',
              label: 'About you',
              description: 'Tell us more',
              style: 'paragraph',
              placeholder: 'I am …',
              minLength: 10,
              maxLength: 1200,
              required: true,
            },
            {
              type: 'radioGroup',
              label: 'Experience',
              description: '',
              required: true,
              options: [
                { label: 'None', value: 'none', description: '' },
                { label: 'Some', value: 'some', description: '' },
              ],
            },
            {
              type: 'checkboxGroup',
              label: 'Availability',
              description: '',
              required: false,
              minValues: 0,
              maxValues: 2,
              options: [
                { label: 'Weekdays', value: 'weekday', description: '' },
                { label: 'Weekend', value: 'weekend', description: '' },
              ],
            },
            { type: 'checkbox', label: 'I agree', description: '', defaultValue: true },
          ],
        },
        ticketMessage: {
          mode: 'components',
          nodes: [{ type: 'content', content: 'Application from {user}', button: null }],
        },
      },
      'action-1',
    );

    assert.equal(rule.modal.title, 'Join the team');
    assert.equal(rule.modal.components.length, 5);
    assert.equal(rule.modal.components[1].maxLength, 1200);
    assert.equal(rule.ticketMessage.mode, 'components');
    assert.deepEqual(
      store.getRule(GUILD_A, rule.id).modal.components.map((component) => component.type),
      ['textDisplay', 'textInput', 'radioGroup', 'checkboxGroup', 'checkbox'],
    );

    assert.throws(
      () =>
        store.createRule(
          GUILD_B,
          {
            roleId: ROLE_A,
            modal: {
              title: '',
              components: [
                { type: 'textDisplay', content: 'One' },
                { type: 'textDisplay', content: 'Two' },
                { type: 'textDisplay', content: 'Three' },
                { type: 'textDisplay', content: 'Four' },
                { type: 'textDisplay', content: 'Five' },
                { type: 'textDisplay', content: 'Six' },
              ],
            },
          },
          'action-2',
        ),
      /at most 5 components/,
    );
  });
});

test('saved application modals are per server, editable and limited to three', async () => {
  await withDatabase(async (db) => {
    const store = new ApplicationStore(db);
    const modal = {
      title: 'Moderator application',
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
    };

    const first = store.saveModal(GUILD_A, { name: ' Moderator ', modal });
    assert.equal(first.name, 'Moderator');
    store.saveModal(GUILD_A, { name: 'Helper', modal });
    store.saveModal(GUILD_A, { name: 'Builder', modal });
    assert.equal(store.listModals(GUILD_A).length, 3);
    assert.equal(store.listModals(GUILD_B).length, 0);
    assert.deepEqual(store.listGuildIds(), [GUILD_A]);
    assert.throws(
      () => store.saveModal(GUILD_A, { name: 'Fourth', modal }),
      /at most 3 application modals/,
    );

    const updated = store.saveModal(GUILD_A, {
      id: first.id,
      name: 'Moderator form',
      modal: { ...modal, title: 'Updated form' },
    });
    assert.equal(updated.name, 'Moderator form');
    assert.equal(updated.modal.title, 'Updated form');
    assert.equal(store.removeModal(GUILD_B, first.id), false);
    assert.equal(store.removeModal(GUILD_A, first.id), true);
    assert.equal(store.listModals(GUILD_A).length, 2);
  });
});

test('an application has at most four non-empty questions', async () => {
  await withDatabase(async (db) => {
    const store = new ApplicationStore(db);
    assert.throws(
      () =>
        store.createRule(
          GUILD_A,
          { roleId: ROLE_A, questions: ['1', '2', '3', '4', '5'] },
          'action-1',
        ),
      /at most 4 questions/,
    );
    assert.throws(
      () => store.createRule(GUILD_A, { roleId: ROLE_A, questions: [''] }, 'action-1'),
      /must not be empty/,
    );
  });
});

test('sending a message marks its application button action as sent', async () => {
  await withDatabase(async (db) => {
    const actions = new ActionStore(db);
    await actions.load();
    const action = await actions.create(GUILD_A, {
      name: 'Application: Moderator',
      type: 'application',
      guildId: GUILD_A,
    });
    const sent = [];
    const channel = {
      id: CHANNEL_A,
      guildId: GUILD_A,
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async (payload) => {
        sent.push(payload);
        return { id: 'message-1', url: 'https://discord.com/channels/1/2/3' };
      },
    };
    const client = {
      channels: { fetch: async () => channel },
      user: { id: '999999999999999999' },
    };

    assert.equal(actions.get(action.id).lastSentAt, null);
    const result = await sendMessage({
      client,
      actions,
      stats: { addMessagesSent: () => {} },
      body: {
        guildId: GUILD_A,
        channelId: CHANNEL_A,
        parts: [
          {
            content: 'Apply now',
            embed: null,
            buttons: [{ label: 'Apply', actionId: action.id, style: 'primary' }],
            select: null,
          },
        ],
      },
    });

    assert.equal(result.count, 1);
    assert.equal(sent.length, 1);
    assert.ok(actions.get(action.id).lastSentAt);

    const reopened = new ActionStore(db);
    await reopened.load();
    assert.ok(reopened.get(action.id).lastSentAt);
  });
});

test('adds last_sent_at to an existing actions table', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-applications-'));
  const file = path.join(dir, 'fable.sqlite');

  const legacy = new DatabaseSync(file);
  legacy.exec(
    'CREATE TABLE actions (' +
      "id TEXT PRIMARY KEY, guild_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, " +
      "type TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', channel_id TEXT NOT NULL DEFAULT '', " +
      "mode TEXT NOT NULL DEFAULT '', roles_json TEXT NOT NULL DEFAULT '[]', " +
      "message_json TEXT NOT NULL DEFAULT 'null', position INTEGER NOT NULL DEFAULT 0)",
  );
  legacy
    .prepare(
      'INSERT INTO actions (id, guild_id, name, type, position) VALUES (?, ?, ?, ?, ?)',
    )
    .run('legacy-action', GUILD_A, 'Legacy action', 'message', 0);
  legacy.close();

  const db = await openDatabase(dir);
  try {
    const columns = db
      .prepare('PRAGMA table_info(actions)')
      .all()
      .map((column) => column.name);
    assert.ok(columns.includes('last_sent_at'));

    const store = new ActionStore(db);
    await store.load();
    assert.equal(store.get('legacy-action')?.lastSentAt, null);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
});
