import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Collection, PermissionsBitField } from 'discord.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { ActionStore } from '../src/lib/actions/index.js';
import { ApplicationStore } from '../src/lib/applications/index.js';
import {
  handleApplicationInteraction,
  sweepArchivedApplications,
} from '../src/lib/applications/flow.js';

const GUILD = '111111111111111111';
const ROLE = '222222222222222222';
const REVIEWER = '333333333333333333';
const TICKET_CATEGORY = '444444444444444444';
const ARCHIVE_CATEGORY = '555555555555555555';
const APPLICANT = '666666666666666666';
const STAFF = '777777777777777777';
const TICKET = '888888888888888888';

async function withDatabase(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-application-flow-'));
  const db = await openDatabase(dir);
  try {
    await run(db);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('the modal opens a private ticket, accepts it and later removes the archive', async () => {
  await withDatabase(async (db) => {
    const actions = new ActionStore(db);
    await actions.load();
    const applications = new ApplicationStore(db);
    const action = await actions.create(GUILD, {
      name: 'Application: Moderator',
      type: 'application',
      guildId: GUILD,
    });
    const rule = applications.createRule(
      GUILD,
      {
        roleId: ROLE,
        questions: ['Why do you want to join?'],
        closesAt: null,
        categoryId: TICKET_CATEGORY,
        archiveMode: 'archive',
        archiveCategoryId: ARCHIVE_CATEGORY,
        archiveDeleteDays: 7,
        reviewerRoleIds: [REVIEWER],
      },
      action.id,
    );

    let channelOptions = null;
    let assignedRole = '';
    let deleted = false;
    let archivedParent = '';
    let archivedFor = '';
    const sent = [];
    const ticket = {
      id: TICKET,
      delete: async () => {
        deleted = true;
      },
      setParent: async (parent) => {
        archivedParent = parent;
      },
      permissionOverwrites: {
        edit: async (userId) => {
          archivedFor = userId;
        },
      },
      send: async (payload) => {
        sent.push(payload);
      },
    };
    const applicant = {
      id: APPLICANT,
      displayName: 'Applicant',
      roles: {
        cache: new Collection(),
        add: async (role) => {
          assignedRole = role.id;
        },
      },
      permissions: { has: () => false },
    };
    const staff = {
      id: STAFF,
      displayName: 'Moderator',
      roles: { cache: new Collection() },
      permissions: { has: () => true },
    };
    const role = {
      id: ROLE,
      name: 'Moderator',
      hexColor: '#5865f2',
      editable: true,
    };
    const reviewer = {
      id: REVIEWER,
      name: 'Review Team',
      hexColor: '#57f287',
      editable: false,
    };
    const everyone = { id: GUILD, name: '@everyone' };
    const roles = new Collection([
      [everyone.id, everyone],
      [role.id, role],
      [reviewer.id, reviewer],
    ]);
    roles.everyone = everyone;
    const channels = new Collection([
      [
        TICKET_CATEGORY,
        { id: TICKET_CATEGORY, name: 'Applications', type: 4, rawPosition: 0 },
      ],
      [
        ARCHIVE_CATEGORY,
        { id: ARCHIVE_CATEGORY, name: 'Applications archive', type: 4, rawPosition: 1 },
      ],
    ]);
    const guild = {
      id: GUILD,
      ownerId: '999999999999999999',
      roles: { cache: roles, everyone },
      channels: {
        cache: channels,
        create: async (options) => {
          channelOptions = options;
          return ticket;
        },
      },
      members: {
        cache: new Collection(),
        me: {
          permissions: new PermissionsBitField([PermissionsBitField.Flags.ManageChannels]),
        },
        fetch: async (id) => {
          if (id === APPLICANT) return applicant;
          if (id === STAFF) return staff;
          return null;
        },
      },
    };
    const client = {
      user: { id: '999999999999999998' },
      channels: { fetch: async (id) => (id === TICKET ? ticket : null) },
    };
    const assignedJuniors = [];
    const deps = {
      client,
      applications,
      actions,
      teamMonitoring: {
        assignFromApplication: async (input) => {
          assignedJuniors.push(input);
        },
      },
    };
    const fields = new Map([
      ['m0', 'I want to help.'],
      ['m1', 'I have experience.'],
    ]);
    const modal = {
      customId: `apply:${rule.id}`,
      guild,
      client,
      user: applicant,
      channelId: '999999999999999997',
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: (id) => fields.get(id) ?? '' },
      deferReply: async () => {},
      editReply: async () => {},
    };

    await handleApplicationInteraction(modal, deps);
    const application = applications.findOpenForUser(GUILD, APPLICANT);
    assert.ok(application);
    assert.equal(channelOptions.parent, TICKET_CATEGORY);
    assert.equal(channelOptions.permissionOverwrites.length, 4);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].flags & 32768);
    const ticketContainer = sent[0].components[0].toJSON();
    const reviewRow = ticketContainer.components.at(-1);
    assert.equal(reviewRow.type, 1);
    assert.deepEqual(
      reviewRow.components.map((button) => [button.label, button.style, button.custom_id]),
      [
        ['Accept', 3, `applyok:${application.id}`],
        ['Reject', 4, `applyno:${application.id}`],
      ],
    );
    assert.equal(application.answers[0].answer, 'I want to help.');
    assert.equal(application.answers[0].question, 'Why do you want to join?');

    const accept = {
      customId: `applyok:${application.id}`,
      guild,
      client,
      user: staff,
      channelId: TICKET,
      isButton: () => true,
      isModalSubmit: () => false,
      deferReply: async () => {},
      editReply: async () => {},
    };
    await handleApplicationInteraction(accept, deps);
    assert.equal(assignedRole, ROLE);
    assert.deepEqual(
      assignedJuniors.map((entry) => [entry.userId, entry.roleId]),
      [[APPLICANT, ROLE]],
    );
    assert.equal(applications.findOpenForUser(GUILD, APPLICANT), null);
    const archived = applications.getApplication(GUILD, application.id);
    assert.equal(archived.status, 'accepted');
    assert.ok(archived.archiveDeleteAt);
    assert.equal(archivedParent, ARCHIVE_CATEGORY);
    assert.equal(archivedFor, APPLICANT);

    db.prepare('UPDATE applications SET archive_delete_at = ? WHERE id = ?').run(
      new Date(Date.now() - 1000).toISOString(),
      application.id,
    );
    await sweepArchivedApplications(deps);
    assert.equal(deleted, true);
    assert.equal(applications.getApplication(GUILD, application.id), null);
  });
});
