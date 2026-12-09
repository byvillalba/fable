import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { MessageStore } from '../src/lib/messages/index.js';

const GUILD_A = '111111111111111111';
const GUILD_B = '333333333333333333';
const CHANNEL_A = '222222222222222222';
const PART = { mode: 'embed', content: 'Hello', embed: null, buttons: [], select: null };

async function withStore(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-messages-'));
  const db = await openDatabase(dir);
  try {
    const store = new MessageStore(db);
    await store.load();
    await run(store);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('a server can save at most ten drafts', async () => {
  await withStore(async (store) => {
    for (let index = 0; index < 10; index += 1) {
      await store.saveDraft({ guildId: GUILD_A, name: `Draft ${index}`, part: PART });
    }

    await assert.rejects(
      () => store.saveDraft({ guildId: GUILD_A, name: 'One too many', part: PART }),
      /at most 10 drafts per server/,
    );

    // Other servers keep their own limit.
    await store.saveDraft({ guildId: GUILD_B, name: 'Other server', part: PART });
    assert.equal(
      store.listDrafts().filter((draft) => draft.guildId === GUILD_B).length,
      1,
    );
  });
});

test('a server can save at most twenty action messages', async () => {
  await withStore(async (store) => {
    for (let index = 0; index < 20; index += 1) {
      await store.saveTemplate({
        guildId: GUILD_A,
        name: `Action message ${index}`,
        part: PART,
      });
    }

    await assert.rejects(
      () => store.saveTemplate({ guildId: GUILD_A, name: 'One too many', part: PART }),
      /at most 20 action messages per server/,
    );

    // Other servers keep their own limit.
    await store.saveTemplate({ guildId: GUILD_B, name: 'Other server', part: PART });
    assert.equal(
      store.listTemplates().filter((template) => template.guildId === GUILD_B).length,
      1,
    );
  });
});

test('action messages are updated and removed with their server data', async () => {
  await withStore(async (store) => {
    const template = await store.saveTemplate({
      guildId: GUILD_A,
      name: 'Rules',
      part: PART,
    });
    const other = await store.saveTemplate({
      guildId: GUILD_B,
      name: 'Other rules',
      part: PART,
    });

    await store.saveTemplate({
      id: template.id,
      guildId: GUILD_A,
      name: 'Updated rules',
      part: { ...PART, content: 'Updated' },
    });
    assert.equal(store.getTemplate(template.id)?.name, 'Updated rules');

    // Retention cleanup removes the action messages of the deleted server only.
    await store.removeForGuild(GUILD_A);
    assert.equal(store.getTemplate(template.id), null);
    assert.equal(store.getTemplate(other.id)?.name, 'Other rules');
  });
});

test('deleting a role menu strips its dropdown from saved messages', async () => {
  await withStore(async (store) => {
    const menuId = 'menu-1';
    const resetActionId = 'reset-action-1';
    const menuRow = { type: 'row', kind: 'dropdown', roleMenuId: menuId, buttons: [] };
    const contentWithMenu = {
      mode: 'components',
      nodes: [
        {
          type: 'content',
          content: 'Pick a role',
          button: { label: 'Remove All', actionId: resetActionId },
        },
        { type: 'container', items: [menuRow] },
        { type: 'row', buttons: [{ label: 'Remove All', actionId: resetActionId }] },
      ],
    };
    const menuOnly = { mode: 'components', nodes: [menuRow] };
    const legacyMenuOnly = {
      mode: 'embed',
      content: '',
      embed: null,
      buttons: [],
      select: null,
      roleMenuIds: [menuId],
    };
    const otherMenu = {
      ...legacyMenuOnly,
      roleMenuIds: ['other-menu'],
    };
    const legacyActionPart = {
      mode: 'embed',
      content: 'Reset your roles',
      embed: null,
      buttons: [{ label: 'Remove All', actionId: resetActionId }],
      select: {
        placeholder: 'Choose',
        options: [{ actionId: resetActionId }, { actionId: 'keep-action' }],
      },
      roleMenuIds: [],
    };
    const sendAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const draftWithContent = await store.saveDraft({
      guildId: GUILD_A,
      name: 'With content',
      part: contentWithMenu,
    });
    const draftOnlyMenu = await store.saveDraft({
      guildId: GUILD_A,
      name: 'Only menu',
      part: menuOnly,
    });
    const draftLegacyMenu = await store.saveDraft({
      guildId: GUILD_A,
      name: 'Legacy menu',
      part: legacyMenuOnly,
    });
    const draftOtherMenu = await store.saveDraft({
      guildId: GUILD_A,
      name: 'Other menu',
      part: otherMenu,
    });
    const draftOtherGuild = await store.saveDraft({
      guildId: GUILD_B,
      name: 'Other server',
      part: contentWithMenu,
    });
    const draftLegacyAction = await store.saveDraft({
      guildId: GUILD_A,
      name: 'Legacy actions',
      part: legacyActionPart,
    });
    const templateWithContent = await store.saveTemplate({
      guildId: GUILD_A,
      name: 'With content',
      part: contentWithMenu,
    });
    const templateOnlyMenu = await store.saveTemplate({
      guildId: GUILD_A,
      name: 'Only menu',
      part: menuOnly,
    });
    const scheduledMixed = await store.saveScheduled({
      guildId: GUILD_A,
      channelId: CHANNEL_A,
      parts: [menuOnly, PART],
      sendAt,
    });
    const scheduledOnlyMenu = await store.saveScheduled({
      guildId: GUILD_A,
      channelId: CHANNEL_A,
      parts: [menuOnly],
      sendAt,
    });

    const cleanup = await store.removeRoleMenu(GUILD_A, menuId, {
      actionIds: [resetActionId],
    });

    assert.deepEqual(cleanup.removedDraftIds.sort(), [draftOnlyMenu.id, draftLegacyMenu.id].sort());
    assert.deepEqual(cleanup.removedTemplateIds, [templateOnlyMenu.id]);
    assert.deepEqual(cleanup.removedScheduledIds, [scheduledOnlyMenu.id]);

    assert.deepEqual(store.getDraft(draftWithContent.id)?.part.nodes, [
      { type: 'content', content: 'Pick a role', button: null },
    ]);
    assert.equal(store.getDraft(draftOnlyMenu.id), null);
    assert.equal(store.getDraft(draftLegacyMenu.id), null);
    assert.deepEqual(store.getDraft(draftOtherMenu.id)?.part.roleMenuIds, ['other-menu']);
    assert.deepEqual(store.getDraft(draftOtherGuild.id)?.part.nodes, contentWithMenu.nodes);
    assert.deepEqual(store.getDraft(draftLegacyAction.id)?.part.buttons, []);
    assert.deepEqual(store.getDraft(draftLegacyAction.id)?.part.select.options, [
      { actionId: 'keep-action' },
    ]);

    assert.deepEqual(store.getTemplate(templateWithContent.id)?.part.nodes, [
      { type: 'content', content: 'Pick a role', button: null },
    ]);
    assert.equal(store.getTemplate(templateOnlyMenu.id), null);

    assert.deepEqual(store.getScheduled(scheduledMixed.id)?.parts, [PART]);
    assert.equal(store.getScheduled(scheduledOnlyMenu.id), null);
  });
});

test('a server can schedule at most ten messages', async () => {
  await withStore(async (store) => {
    const sendAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    for (let index = 0; index < 10; index += 1) {
      await store.saveScheduled({
        guildId: GUILD_A,
        channelId: CHANNEL_A,
        parts: [PART],
        sendAt,
      });
    }

    await assert.rejects(
      () =>
        store.saveScheduled({
          guildId: GUILD_A,
          channelId: CHANNEL_A,
          parts: [PART],
          sendAt,
        }),
      /at most 10 messages per server/,
    );

    await store.saveScheduled({
      guildId: GUILD_B,
      channelId: CHANNEL_A,
      parts: [PART],
      sendAt,
    });
    assert.equal(
      store.listScheduled().filter((item) => item.guildId === GUILD_B).length,
      1,
    );
  });
});
