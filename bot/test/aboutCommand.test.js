import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageFlags } from 'discord.js';
import aboutCommand from '../src/commands/about.js';

/** A reply that only records the payload. */
function fakeInteraction() {
  const replies = [];
  return {
    replies,
    reply: async (payload) => {
      replies.push(payload);
      return payload;
    },
  };
}

/** The children of the one container, as plain JSON. */
function children(payload) {
  return payload.components[0].toJSON().components;
}

test('/about answers with one component message', async () => {
  const interaction = fakeInteraction();

  await aboutCommand.execute(interaction);

  const payload = interaction.replies[0];
  assert.ok(payload);
  assert.equal(payload.components.length, 1);
  // Both flags: the component message and the private answer.
  assert.equal(payload.flags, MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral);
  assert.ok(payload.files.length === 1);
  assert.ok(children(payload).length <= 10);
});

test('/about keeps the two sections, the links and the developer apart', async () => {
  const interaction = fakeInteraction();

  await aboutCommand.execute(interaction);

  const parts = children(interaction.replies[0]);
  const texts = parts
    .filter((part) => part.type === 10)
    .map((part) => part.content)
    .join('\n');

  // One section per subject, in this order.
  const fable = texts.indexOf('## About Fable');
  const connect = texts.indexOf('## Fable Connect');
  const links = texts.indexOf('### Useful links');
  const developer = texts.indexOf('### Developer');
  assert.ok(fable >= 0);
  assert.ok(fable < connect);
  assert.ok(connect < links);
  assert.ok(links < developer);

  // The useful links are buttons only, with no extra sentence.
  const row = parts.find((part) => part.type === 1);
  const labels = row.components.map((button) => button.label);
  assert.deepEqual(labels, ['Website', 'Docs', 'Dashboard', 'Support', 'Source']);

  // Self-hosting, the technology and the developer links.
  assert.match(texts, /### Built with\ndiscord\.js/);
  assert.match(texts, /connect a bot you host yourself to the dashboard/i);
  // The big features stay named.
  for (const feature of [
    'invite',
    'join roles',
    'moderation',
    'spam protection',
    'voice channels',
    'slow mode',
    'applications',
    'team applications',
    'monitoring',
    'message builder',
    'dropdown roles',
    'button actions',
  ]) {
    assert.match(texts.toLowerCase(), new RegExp(feature), feature);
  }
  assert.match(texts, /free to use, free to change and free to host yourself/);
  assert.match(texts, /Join our support server/);
  assert.match(texts, /\[GitHub\]/);
  assert.match(texts, /\[X\]/);
  assert.match(texts, /\[Discord\]/);
  assert.doesNotMatch(texts, /Instagram/);
  assert.doesNotMatch(texts, /instagram\.com/);
});
