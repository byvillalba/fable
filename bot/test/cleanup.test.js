import assert from 'node:assert/strict';
import test from 'node:test';
import { ChannelType, PermissionsBitField } from 'discord.js';
import cleanupCommand, {
  MAX_CLEANUP_MESSAGES,
  deleteMessages,
  fetchMessages,
  isCleanableChannel,
} from '../src/commands/cleanup.js';
import { setupReplyText } from '../src/lib/setup/replies.js';

const GUILD_ID = '111111111111111111';
const CHANNEL_ID = '222222222222222222';
const OTHER_ID = '333333333333333333';
const ME_ID = '444444444444444444';

function message(id, ageMs = 0) {
  const channel = { id: CHANNEL_ID };
  return {
    id,
    channel,
    createdTimestamp: Date.now() - ageMs,
    deleted: false,
    delete: async function remove() {
      this.deleted = true;
      return this;
    },
  };
}

function fakeChannel({
  id = CHANNEL_ID,
  guildId = GUILD_ID,
  messages: list = [],
  perms = true,
  type = ChannelType.GuildText,
} = {}) {
  const channel = {
    id,
    guildId,
    type,
    list,
    bulkDeleted: [],
    permissionsFor: () => ({ has: () => perms }),
    messages: {
      fetch: async ({ limit }) => {
        const chosen = list.slice(0, limit);
        return new Map(chosen.map((entry) => [entry.id, entry]));
      },
    },
    bulkDelete: async (entries) => {
      channel.bulkDeleted.push(...entries.map((entry) => entry.id));
      return new Map(entries.map((entry) => [entry.id, entry]));
    },
  };
  return channel;
}

function fakeInteraction({ channel, picked = null, manageMessages = true } = {}) {
  const replies = [];
  return {
    guildId: GUILD_ID,
    channel,
    client: { user: { id: ME_ID } },
    memberPermissions: { has: () => manageMessages },
    replies,
    inGuild: () => true,
    options: { getChannel: () => picked },
    reply: async (payload) => {
      replies.push(payload);
      return payload;
    },
    editReply: async (payload) => {
      replies.push(payload);
      return payload;
    },
  };
}

test('only text channels and threads can be cleaned', () => {
  assert.equal(isCleanableChannel({ type: ChannelType.GuildText }), true);
  assert.equal(isCleanableChannel({ type: ChannelType.PublicThread }), true);
  assert.equal(isCleanableChannel({ type: ChannelType.GuildVoice }), false);
  assert.equal(isCleanableChannel(null), false);
});

test('one run reads at most 100 messages', async () => {
  const list = Array.from({ length: 130 }, (_, index) => message(`m${index}`));
  const channel = fakeChannel({ messages: list });

  const messages = await fetchMessages(channel, 500);

  assert.equal(messages.length, MAX_CLEANUP_MESSAGES);
  assert.equal(messages.length, 100);
});

test('a run deletes recent and old messages', async () => {
  const recent = [message('r1'), message('r2')];
  const old = message('o1', 20 * 24 * 60 * 60 * 1000);
  const channel = fakeChannel();

  const deleted = await deleteMessages(channel, [...recent, old]);

  assert.equal(deleted, 3);
  assert.deepEqual(channel.bulkDeleted, ['r1', 'r2']);
  assert.equal(old.deleted, true);
});

test('a member without Manage Messages cannot clean a channel', async () => {
  const channel = fakeChannel({ messages: [message('m1')] });
  const interaction = fakeInteraction({ channel, manageMessages: false });

  await cleanupCommand.execute(interaction);

  assert.equal(interaction.replies.length, 1);
  assert.match(setupReplyText(interaction.replies[0]), /Manage Messages/);
});

test('a channel of another server is refused', async () => {
  const channel = fakeChannel({ guildId: OTHER_ID, messages: [message('m1')] });
  const interaction = fakeInteraction({ channel });

  await cleanupCommand.execute(interaction);

  assert.match(setupReplyText(interaction.replies[0]), /Pick a text channel of this server/);
});

test('the command cleans the picked channel and reports the count', async () => {
  const list = [message('m1'), message('m2'), message('m3')];
  const channel = fakeChannel({ messages: list });
  const interaction = fakeInteraction({ channel, picked: channel });

  await cleanupCommand.execute(interaction);

  assert.equal(channel.bulkDeleted.length, 3);
  assert.match(setupReplyText(interaction.replies.at(-1)), /Deleted \*\*3\*\* messages/);
});

test('the command needs Fable to read and manage the channel', async () => {
  const list = [message('m1')];
  const channel = fakeChannel({ messages: list, perms: false });
  const interaction = fakeInteraction({ channel });

  await cleanupCommand.execute(interaction);

  assert.equal(channel.bulkDeleted.length, 0);
  assert.match(setupReplyText(interaction.replies[0]), /Manage Messages/);
});

test('the command is limited to members with Manage Messages', () => {
  const json = cleanupCommand.data.toJSON();
  assert.equal(json.name, 'cleanup');
  assert.equal(json.default_member_permissions, String(PermissionsBitField.Flags.ManageMessages));
});
