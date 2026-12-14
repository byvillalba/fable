import assert from 'node:assert/strict';
import test from 'node:test';
import { ContainerBuilder, MessageFlags, TextDisplayBuilder } from 'discord.js';
import { COLORS, toneColor } from '../src/lib/shared/colors.js';
import { containerPayload, embedContainer, messageV2Payload } from '../src/lib/shared/embedV2.js';

const embed = {
  title: 'Member banned',
  description: 'A member was banned.',
  color: '#ed4245',
  fields: [
    { name: 'Member', value: '<@1> (user)' },
    { name: 'Reason', value: 'Spam' },
  ],
  imageUrl: 'https://example.com/a.png',
  timestamp: true,
};

test('embed content becomes a container with text displays', () => {
  const container = embedContainer(embed).toJSON();
  assert.equal(container.type, 17);
  assert.equal(container.accent_color, 0xed4245);
  assert.ok(container.components.some((item) => item.type === 10));
  assert.equal(JSON.stringify(container).includes('"embeds"'), false);
});

test('an embed timestamp follows the saved date and time format', () => {
  const container = embedContainer(
    {
      footer: { text: 'Log' },
      timestamp: new Date(2026, 11, 24, 18, 5, 9).toISOString(),
    },
    { datetime: { datePattern: 'YYYY-MM-DD', timePattern: 'hh:mm A' } },
  ).toJSON();

  assert.match(JSON.stringify(container), /2026-12-24, 06:05 PM/);
  assert.doesNotMatch(JSON.stringify(container), /<t:/);
});

test('text and embed content share one Components V2 payload', () => {
  const payload = messageV2Payload({ content: 'Hello', embed });
  assert.equal(payload.flags, MessageFlags.IsComponentsV2);
  assert.equal(payload.components.length, 1);
  assert.equal('embeds' in payload, false);
  const container = payload.components[0].toJSON();
  assert.equal(container.components[0].content, 'Hello');
  assert.match(JSON.stringify(container), /Member banned/);
});

test('plain text does not create a Components V2 message', () => {
  assert.equal(messageV2Payload({ content: 'Hi' }), null);
});

test('a short reply is private and uses the default accent', () => {
  const payload = containerPayload('Hi');
  assert.equal(payload.flags, MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral);
  const json = payload.components[0].toJSON();
  assert.equal(json.type, 17);
  assert.equal(json.accent_color, COLORS.default);
  assert.equal(json.components[0].content, 'Hi');
});

test('a tone gives the container its colour', () => {
  for (const tone of ['info', 'warning', 'success', 'error']) {
    const payload = containerPayload('Hi', { tone });
    assert.equal(payload.components[0].toJSON().accent_color, COLORS[tone]);
  }
  assert.notEqual(COLORS.success, COLORS.error);
  assert.notEqual(COLORS.warning, COLORS.default);
  assert.equal(toneColor('nope'), COLORS.default);
});

test('a channel message can switch the private flag off', () => {
  const payload = containerPayload('Hi', { ephemeral: false, tone: 'warning' });
  assert.equal(payload.flags, MessageFlags.IsComponentsV2);
  assert.equal(payload.components[0].toJSON().accent_color, COLORS.warning);
});

test('extra containers are added after the main message container', () => {
  const extra = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent('Role menu'),
  );
  const withEmbed = messageV2Payload({ content: 'Pick', embed, extraContainers: [extra] });
  assert.equal(withEmbed.components.length, 2);
  assert.equal(withEmbed.components[1].toJSON().components[0].content, 'Role menu');

  const plain = messageV2Payload({ content: 'Pick', extraContainers: [extra] });
  assert.equal(plain.flags, MessageFlags.IsComponentsV2);
  assert.equal(plain.components[0].toJSON().components[0].content, 'Pick');
  assert.equal(plain.components.length, 2);
});

test('long text is cut to the Components V2 budget', () => {
  const payload = messageV2Payload({ content: 'x'.repeat(4500), embed: { title: 'Note' } });
  assert.equal(payload.components[0].toJSON().components[0].content.length, 4000);
});
