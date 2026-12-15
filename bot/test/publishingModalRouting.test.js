import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { registerInteractionCreate } from '../src/bot/events/interactionCreate.js';

const GUILD_ID = '1';

function fakeClient() {
  const client = new EventEmitter();
  client.teamMonitoring = {};
  return client;
}

function fakeStores() {
  return {
    publishing: {
      getTemplate: () => null,
      listTemplates: () => [],
      settingsFor: (id) => ({ guildId: id, teamChannelId: '', panelMessageId: '' }),
    },
    canvas: { get: () => null },
    settings: {
      get: (id) => ({ guildId: id, access: { restricted: false, roles: [], users: [] } }),
    },
    securityEnforcer: { handleInteraction: async () => {} },
    actions: { get: () => null, list: () => [] },
    roleMenus: { get: () => null },
    stats: { addMessagesSent: () => {} },
  };
}

function fakeModal(customId) {
  const replies = [];
  const interaction = {
    customId,
    guildId: GUILD_ID,
    channelId: '10',
    user: { id: '111111111111111111' },
    member: { permissions: { has: () => true }, roles: { cache: new Map() } },
    replied: false,
    deferred: false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isMessageComponent: () => false,
    isModalSubmit: () => true,
    isChatInputCommand: () => false,
    fields: { getTextInputValue: () => '', getStringSelectValues: () => [], getUploadedFiles: () => null },
    async reply(payload) {
      replies.push(payload);
      this.replied = true;
    },
    async followUp(payload) {
      replies.push(payload);
    },
    replies,
  };
  return interaction;
}

async function emit(client, interaction) {
  client.emit('interactionCreate', interaction);
  await new Promise((resolve) => setTimeout(resolve, 30));
}

test('a publishing modal submit reaches the publishing handler', async () => {
  const client = fakeClient();
  registerInteractionCreate(client, fakeStores());

  const interaction = fakeModal('publish:fill:gone');
  await emit(client, interaction);

  assert.equal(interaction.replies.length, 1);
  assert.match(JSON.stringify(interaction.replies[0]), /no longer exists/i);
});

test('an unknown modal submit stays unanswered as before', async () => {
  const client = fakeClient();
  registerInteractionCreate(client, fakeStores());

  const interaction = fakeModal('other:form:1');
  await emit(client, interaction);

  assert.equal(interaction.replies.length, 0);
});
