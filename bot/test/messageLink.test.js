import assert from 'node:assert/strict';
import test from 'node:test';
import { messageToPart, parseMessageLink } from '../src/lib/messages/messageLink.js';

const GUILD = '1575099058551259206';
const CHANNEL = '1575381050383667351';
const MESSAGE = '1577679065391964294';

const actions = {
  get: (id) => (['action-1', 'action-2'].includes(id) ? { id, type: 'message' } : null),
};

test('a Discord message link is split into server, channel and message', () => {
  assert.deepEqual(parseMessageLink(`https://discord.com/channels/${GUILD}/${CHANNEL}/${MESSAGE}`), {
    guildId: GUILD,
    channelId: CHANNEL,
    messageId: MESSAGE,
  });
  assert.deepEqual(
    parseMessageLink(`discord.com/channels/${GUILD}/${CHANNEL}/${MESSAGE}?jump=1`),
    { guildId: GUILD, channelId: CHANNEL, messageId: MESSAGE },
  );
});

test('other text is rejected with a readable message', () => {
  assert.throws(() => parseMessageLink(''), /Paste a message link first/);
  assert.throws(() => parseMessageLink('https://example.com/abc'), /not a Discord message link/);
});

test('an embed message becomes an embed part with buttons and a dropdown', async () => {
  const message = {
    toJSON: () => ({
      content: 'Hello',
      flags: 0,
      attachments: [],
      embeds: [
        {
          title: 'Rules',
          description: 'Read them',
          color: 0x5865f2,
          author: { name: 'Fable', icon_url: 'https://example.com/icon.png' },
          footer: { text: 'Footer' },
          fields: [{ name: 'One', value: 'First', inline: true }],
          timestamp: '2026-12-03T10:00:00.000Z',
        },
      ],
      components: [
        {
          type: 1,
          components: [
            { type: 2, style: 1, label: 'Rules', custom_id: 'act:action-1:0' },
            { type: 2, style: 2, label: 'Gone', custom_id: 'act:deleted:0' },
            { type: 2, style: 5, label: 'Docs', url: 'https://example.com/docs' },
          ],
        },
        {
          type: 1,
          components: [
            {
              type: 3,
              custom_id: 'msgsel',
              placeholder: 'Choose',
              options: [
                { label: 'Ping', value: 'action-1|1' },
                { label: 'Gone', value: 'deleted|0' },
              ],
            },
          ],
        },
      ],
    }),
  };

  const part = await messageToPart(message, { actions });

  assert.equal(part.mode, 'embed');
  assert.equal(part.content, 'Hello');
  assert.equal(part.embed.title, 'Rules');
  assert.equal(part.embed.color, '#5865f2');
  assert.deepEqual(part.embed.fields, [{ name: 'One', value: 'First', inline: true }]);
  assert.equal(part.embed.timestamp, true);
  assert.deepEqual(
    part.buttons.map((button) => [button.label, button.style, button.actionId]),
    [
      ['Rules', 'primary', 'action-1'],
      ['Docs', 'link', ''],
    ],
  );
  assert.deepEqual(part.select, {
    placeholder: 'Choose',
    options: [{ label: 'Ping', description: '', actionId: 'action-1', ephemeral: true }],
  });
});

test('a Components V2 message becomes editor nodes', async () => {
  const message = {
    toJSON: () => ({
      flags: 1 << 15,
      attachments: [],
      components: [
        {
          type: 17,
          accent_color: 0x00ff00,
          spoiler: false,
          components: [
            { type: 10, content: '## Welcome' },
            { type: 14, divider: true, spacing: 2 },
            {
              type: 1,
              components: [
                { type: 2, style: 3, label: 'Open', custom_id: 'act:action-2:1' },
                { type: 2, style: 2, label: 'Old', custom_id: 'act:deleted:0' },
              ],
            },
          ],
        },
        { type: 10, content: 'Outside' },
      ],
    }),
  };

  const part = await messageToPart(message, { actions });

  assert.equal(part.mode, 'components');
  assert.deepEqual(part.nodes, [
    {
      type: 'container',
      accentColor: '#00ff00',
      spoiler: false,
      items: [
        { type: 'content', content: '## Welcome', button: null },
        { type: 'separator', divider: true, spacing: 'large' },
        {
          type: 'row',
          kind: 'buttons',
          buttons: [
            {
              label: 'Open',
              style: 'success',
              emoji: '',
              actionId: 'action-2',
              url: '',
              ephemeral: true,
            },
          ],
        },
      ],
    },
    { type: 'content', content: 'Outside', button: null },
  ]);
});

test('a message without usable content cannot be loaded', async () => {
  await assert.rejects(
    () => messageToPart({ toJSON: () => ({ flags: 0, components: [], embeds: [] }) }),
    /no content to load/,
  );
});
