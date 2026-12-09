import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { SecurityStore } from '../src/lib/security/index.js';
import {
  SECURITY_PANEL_IDS,
  SETUP_IDS,
  handleSetupComponent,
  isComponentsV2Payload,
  resetSetupSessions,
  setupReplyText,
} from '../src/lib/setup/index.js';

const GUILD_ID = '111111111111111111';
const USER_ID = '888888888888888888';

function fakeMember({ manageServer = true } = {}) {
  return {
    id: USER_ID,
    guild: { ownerId: '999999999999999999' },
    permissions: { has: () => manageServer },
    roles: { cache: { has: () => false } },
  };
}

function fakePress({ customId, values = [], member = fakeMember() }) {
  const replies = [];
  return {
    customId,
    values,
    guildId: GUILD_ID,
    guild: { id: GUILD_ID, roles: { cache: new Map() } },
    member,
    user: { id: member.id },
    replies,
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

async function withSecurity(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-setup-panel-'));
  const db = await openDatabase(dir);
  try {
    const security = await new SecurityStore(db).load();
    const stores = {
      security,
      settings: { get: () => ({ setup: { enabled: true, roleIds: [] } }) },
    };
    await run(stores);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

/** The children of the one container of a payload, as plain JSON. */
function containerChildren(payload) {
  const container = payload?.components?.[0];
  return container?.toJSON ? container.toJSON().components : [];
}

/** Opens the spam panel from the module list. */
async function openPanel(stores) {
  const open = fakePress({ customId: SETUP_IDS.menu, values: ['security'] });
  await handleSetupComponent(open, stores);
  return open.replies[0];
}

test.beforeEach(() => {
  resetSetupSessions();
});

test('the spam panel shows the status, the settings and the checks', async () => {
  await withSecurity(async (stores) => {
    const payload = await openPanel(stores);
    assert.equal(isComponentsV2Payload(payload), true);
    assert.equal(payload.content, undefined);

    const children = containerChildren(payload);
    // Title, state buttons, divider, description, divider, settings, checks, action.
    assert.equal(children.length, 8);
    assert.match(children[0].content, /^## Spam Protection\n\*\*Status:\*\* Off/);
    assert.deepEqual(
      children.map((child) => child.type),
      [10, 1, 14, 10, 14, 10, 1, 1],
    );

    // The state button sits on top, together with the way back.
    assert.equal(children[1].components[0].custom_id, SETUP_IDS.apply);
    assert.equal(children[1].components[0].label, 'Turn on');
    assert.equal(children[1].components[1].custom_id, SETUP_IDS.home);

    // The saved settings spell out every check and the action.
    assert.match(children[5].content, /\*\*New Accounts:\*\* On/);
    assert.match(children[5].content, /\*\*Repeated Messages:\*\* On/);
    assert.match(children[5].content, /Timeout for 30 minutes/);

    // The check buttons and the action dropdown stay at the bottom.
    const labels = children[6].components.map((button) => button.label);
    assert.deepEqual(labels, ['New Accounts: On', 'First Message Images: On', 'Repeated Messages: On']);
    const select = children[7].components[0];
    assert.equal(select.custom_id, SECURITY_PANEL_IDS.action);
    assert.equal(select.options.find((option) => option.value === 'timeout').default, true);
  });
});

test('the state button switches the module on and off', async () => {
  await withSecurity(async (stores) => {
    const payload = await openPanel(stores);
    assert.equal(stores.security.get(GUILD_ID).enabled, false);

    const on = fakePress({ customId: SETUP_IDS.apply });
    await handleSetupComponent(on, stores);

    assert.equal(stores.security.get(GUILD_ID).enabled, true);
    assert.match(setupReplyText(on.replies[0]), /\*\*Status:\*\* On/);
    assert.equal(containerChildren(on.replies[0])[1].components[0].label, 'Turn off');
    assert.equal(containerChildren(payload)[1].components[0].label, 'Turn on');

    const off = fakePress({ customId: SETUP_IDS.off });
    await handleSetupComponent(off, stores);

    assert.equal(stores.security.get(GUILD_ID).enabled, false);
    assert.match(setupReplyText(off.replies[0]), /\*\*Status:\*\* Off/);
  });
});

test('a check press switches one check and turns the module on', async () => {
  await withSecurity(async (stores) => {
    const press = fakePress({ customId: SECURITY_PANEL_IDS.newAccount });

    const handled = await handleSetupComponent(press, stores);

    assert.equal(handled, true);
    const state = stores.security.get(GUILD_ID);
    assert.equal(state.enabled, true);
    assert.equal(state.checks.newAccount, false);
    assert.equal(state.checks.firstMessageImages, true);
    assert.equal(press.replies.length, 1);
    assert.match(setupReplyText(press.replies[0]), /New Accounts:\*\* Off/);
  });
});

test('the dropdown saves the chosen action', async () => {
  await withSecurity(async (stores) => {
    const press = fakePress({ customId: SECURITY_PANEL_IDS.action, values: ['ban'] });

    const handled = await handleSetupComponent(press, stores);

    assert.equal(handled, true);
    assert.equal(stores.security.get(GUILD_ID).spamAction, 'ban');
    assert.match(setupReplyText(press.replies[0]), /Ban the member/);
  });
});

test('a press from a refused member changes nothing', async () => {
  await withSecurity(async (stores) => {
    stores.settings = { get: () => ({ setup: { enabled: true, roleIds: ['1234567890123456'] } }) };
    const press = fakePress({
      customId: SECURITY_PANEL_IDS.duplicates,
      member: fakeMember({ manageServer: false }),
    });

    const handled = await handleSetupComponent(press, stores);

    assert.equal(handled, true);
    assert.equal(stores.security.get(GUILD_ID).enabled, false);
    assert.match(setupReplyText(press.replies[0]), /Manage Server/);
  });
});

test('a custom id outside the setup panels is left to the other handlers', () => {
  return handleSetupComponent(
    { customId: 'act:abc:1', guildId: GUILD_ID },
    { security: { get: () => ({}) }, settings: { get: () => ({}) } },
  ).then((handled) => assert.equal(handled, false));
});
