import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageFlags } from 'discord.js';
import { COLORS } from '../src/lib/shared/colors.js';
import {
  checkModAction,
  dmErrorReason,
  logModAction,
  modDmContainer,
  modReplyContainer,
  runModCommand,
  sendModeratorDm,
} from '../src/lib/core/modActions.js';

const targetUser = { id: '2', username: 'target' };
const moderator = { id: '3', username: 'mod' };

test('the moderator reply shows a success heading and compact attributes', () => {
  const json = modReplyContainer({
    action: 'timeout',
    targetUser,
    duration: 60,
    reason: 'Spam',
    deleteMessageSeconds: 0,
    dmDelivered: false,
    dmError: 'Cannot send messages to this user',
    logMessage: 'Logged in <#999>.',
  }).toJSON();

  assert.equal(json.type, 17);
  assert.equal(json.accent_color, COLORS.success);
  assert.ok(json.components.some((item) => item.type === 14), 'has a separator');
  assert.equal(
    json.components[0].content,
    '## Timeout successful\n<@2> was timed out for 1 minute.',
  );
  assert.deepEqual(json.components[2].content.split('\n'), [
    '**Duration:** 1 minute',
    '**Reason:** Spam',
    '**DM status:** Not delivered – Cannot send messages to this user',
  ]);
});

test('removing a timeout uses the success layout and clears the timeout', async () => {
  const reply = modReplyContainer({
    action: 'untimeout',
    targetUser,
    duration: null,
    reason: 'Appeal accepted',
    dmDelivered: true,
    dmError: null,
  }).toJSON();

  assert.equal(reply.components[0].content, '## Timeout removed\n<@2> is no longer timed out.');
  assert.deepEqual(reply.components[2].content.split('\n'), [
    '**Reason:** Appeal accepted',
    '**DM status:** Delivered',
  ]);

  const dm = modDmContainer({
    action: 'untimeout',
    guild: { name: 'Test Server' },
    reason: 'Appeal accepted',
    duration: null,
  }).toJSON();
  const text = JSON.stringify(dm);
  assert.match(text, /Your timeout in Test Server was removed/);
  assert.match(text, /Appeal accepted/);
  assert.equal(text.includes('Duration'), false);
});

test('removing a timeout requires an active timeout', async () => {
  const problem = await checkModAction({
    guild: {
      ownerId: '9',
      members: { me: { id: '1', permissions: { has: () => true } } },
    },
    action: 'untimeout',
    moderator: { id: '3', roles: { highest: { comparePositionTo: () => 1 } } },
    moderatorPermissions: { has: () => true },
    targetUser: { id: '2', bot: false },
    targetMember: {
      moderatable: true,
      roles: { highest: {} },
      isCommunicationDisabled: () => false,
    },
  });

  assert.equal(problem, 'That member is not timed out.');
});

test('an active timeout is cleared with null', async () => {
  const calls = [];
  let dmCount = 0;
  const targetMember = {
    moderatable: true,
    roles: { highest: {} },
    isCommunicationDisabled: () => true,
    timeout: async (value, reason) => calls.push({ value, reason }),
  };
  const target = {
    id: '2',
    username: 'target',
    bot: false,
    send: async () => {
      dmCount += 1;
    },
  };
  const replies = [];
  const interaction = {
    inGuild: () => true,
    client: {
      moderation: { isEnabled: () => true, getLogChannelId: () => null },
      teamMonitoring: { recordFableAction: async () => null },
    },
    guild: {
      id: '1',
      name: 'Test Server',
      ownerId: '9',
      members: { me: { id: '1', permissions: { has: () => true } } },
    },
    member: { id: '3', username: 'mod', roles: { highest: { comparePositionTo: () => 1 } } },
    memberPermissions: { has: () => true },
    user: { id: '3', username: 'mod' },
    options: {
      getUser: () => target,
      getMember: () => targetMember,
      getString: () => 'Appeal accepted',
      getInteger: () => 0,
    },
    deferReply: async () => {},
    editReply: async (body) => replies.push(body),
  };

  await runModCommand(interaction, 'untimeout');

  assert.equal(dmCount, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].value, null);
  assert.match(calls[0].reason, /Appeal accepted/);
  const reply = JSON.stringify(replies.at(-1).components[0].toJSON());
  assert.match(reply, /Timeout removed/);
  assert.match(reply, /is no longer timed out/);
});

test('ban and kick use the same compact layout', () => {
  const ban = modReplyContainer({
    action: 'ban',
    targetUser,
    duration: null,
    reason: '',
    deleteMessageSeconds: 3600,
    dmDelivered: true,
    dmError: null,
    logMessage: 'Logged in <#1>.',
  }).toJSON();

  assert.match(ban.components[0].content, /## Ban successful/);
  assert.match(ban.components[0].content, /<@2> was banned\./);
  assert.deepEqual(ban.components[2].content.split('\n'), [
    '**Reason:** No reason provided',
    '**DM status:** Delivered',
    '**Messages deleted:** Last 1 hour',
  ]);

  const kick = modReplyContainer({
    action: 'kick',
    targetUser,
    duration: null,
    reason: 'Rude',
    deleteMessageSeconds: 0,
    dmDelivered: true,
    dmError: null,
    logMessage: 'Logged in <#1>.',
  }).toJSON();

  assert.match(kick.components[0].content, /## Kick successful/);
  assert.match(kick.components[0].content, /<@2> was kicked\./);
  assert.deepEqual(kick.components[2].content.split('\n'), [
    '**Reason:** Rude',
    '**DM status:** Delivered',
  ]);
});

test('the member DM is a Components V2 container', () => {
  const json = modDmContainer({
    action: 'timeout',
    guild: { name: 'Test Server' },
    reason: 'Spam',
    duration: 600,
  }).toJSON();

  const text = JSON.stringify(json);
  assert.equal(json.type, 17);
  assert.equal(json.accent_color, COLORS.default, 'the default accent');
  assert.match(text, /You were timed out in Test Server/);
  assert.match(text, /10 minutes/);
  assert.match(text, /Spam/);
  assert.equal(text.includes('"embeds"'), false);
});

test('the member DM is sent with the Components V2 flag', async () => {
  const sent = [];
  const delivered = await sendModeratorDm({
    user: { id: '2', username: 'target', send: async (body) => sent.push(body) },
    guild: { name: 'Test Server' },
    action: 'kick',
    reason: '',
    duration: null,
  });

  assert.equal(delivered.delivered, true);
  assert.equal(delivered.error, null);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].flags, MessageFlags.IsComponentsV2);
  assert.equal('embeds' in sent[0], false);
  assert.match(JSON.stringify(sent[0].components[0].toJSON()), /You were kicked in Test Server/);
});

test('a disabled DM inbox gets a useful reason instead of "no mutual guilds"', async () => {
  const error = Object.assign(
    new Error('Cannot send messages to this user due to having no mutual guilds'),
    { code: 50007 },
  );
  const result = await sendModeratorDm({
    user: { id: '2', username: 'target', send: async () => Promise.reject(error) },
    guild: { name: 'Test Server' },
    action: 'timeout',
    reason: 'Spam',
    duration: 60,
  });

  assert.equal(result.delivered, false);
  assert.match(result.error, /direct messages disabled/);
  assert.equal(result.error.includes('no mutual guilds'), false);
  assert.equal(dmErrorReason({ code: 50007 }), result.error);
});

test('the moderation log is sent as Components V2', async () => {
  const sent = [];
  const channel = {
    id: '999',
    guildId: '1',
    isTextBased: () => true,
    send: async (body) => {
      sent.push(body);
      return { id: '1' };
    },
  };

  const result = await logModAction({
    client: { channels: { fetch: async () => channel } },
    moderation: { getLogChannelId: () => '999' },
    guild: { id: '1' },
    action: 'ban',
    targetUser,
    moderator,
    reason: 'Spam',
    dmDelivered: false,
    duration: null,
    deleteMessageSeconds: 3600,
  });

  assert.equal(result.logged, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].flags, MessageFlags.IsComponentsV2);
  assert.equal('embeds' in sent[0], false);
  const text = JSON.stringify(sent[0].components[0].toJSON());
  assert.match(text, /Member banned/);
  assert.match(text, /Messages from the last 1 hour/);
});

test('the DM is sent before a ban removes the shared server', async () => {
  const order = [];
  const recorded = [];
  let banned = false;
  const targetMember = {
    bannable: true,
    kickable: true,
    moderatable: true,
    roles: { highest: {} },
    ban: async () => {
      order.push('ban');
      banned = true;
    },
    kick: async () => {
      order.push('kick');
    },
    timeout: async () => {
      order.push('timeout');
    },
  };
  const member = {
    id: '2',
    username: 'target',
    bot: false,
    send: async () => {
      // Discord rejects the DM once the shared server is gone.
      if (banned) throw new Error('no shared server');
      order.push('dm');
    },
  };
  const replies = [];
  const interaction = {
    inGuild: () => true,
    client: {
      moderation: { isEnabled: () => true, getLogChannelId: () => null },
      teamMonitoring: {
        recordFableAction: async (payload) => {
          recorded.push(payload);
        },
      },
    },
    guild: {
      id: '1',
      name: 'Test Server',
      ownerId: '9',
      members: { me: { id: '1', permissions: { has: () => true } } },
    },
    member: { id: '3', username: 'mod', roles: { highest: { comparePositionTo: () => 1 } } },
    memberPermissions: { has: () => true },
    user: { id: '3', username: 'mod' },
    options: {
      getUser: () => member,
      getMember: () => targetMember,
      getString: () => 'Spam',
      getInteger: () => 0,
    },
    deferReply: async () => {},
    editReply: async (body) => {
      replies.push(body);
    },
  };

  await runModCommand(interaction, 'ban');

  assert.deepEqual(order, ['dm', 'ban']);
  assert.equal(
    replies.at(-1).flags,
    MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  );
  const reply = replies.at(-1).components[0].toJSON();
  assert.equal(reply.type, 17);
  assert.match(JSON.stringify(reply), /was banned/);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].targetName, 'target');
});
