import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_MENTION_REACTION,
  mentionReactionProblem,
  normalizeMentionReaction,
  reactToMention,
} from '../src/lib/mentionReaction/index.js';

const BOT_ID = '999999999999999999';

function fakeMessage({
  author = { id: '111111111111111111', bot: false },
  guild = { id: '222222222222222222' },
  mentions = [],
  system = false,
} = {}) {
  const reactions = [];
  return {
    reactions,
    message: {
      guild,
      author,
      system,
      mentions: { has: (id) => mentions.includes(id) },
      react: async (emoji) => {
        reactions.push(emoji);
      },
    },
  };
}

function storesWith(mentionReaction) {
  return {
    settings: {
      get: () => ({ mentionReaction }),
    },
  };
}

test('mentions are off by default and keep the wave emoji', () => {
  assert.deepEqual(normalizeMentionReaction(undefined), DEFAULT_MENTION_REACTION);
  assert.deepEqual(
    normalizeMentionReaction({ enabled: true, emoji: '🔥' }),
    { enabled: true, emoji: '🔥' },
  );
});

test('only one emoji or a valid custom emoji code is accepted', () => {
  assert.equal(mentionReactionProblem('👍'), null);
  assert.equal(mentionReactionProblem('❤️'), null);
  assert.equal(mentionReactionProblem('<:party:123456789012345678>'), null);
  assert.equal(mentionReactionProblem('<a:party:123456789012345678>'), null);
  assert.match(mentionReactionProblem(''), /Choose an emoji/);
  assert.match(mentionReactionProblem('hello'), /Unicode emoji|one emoji/);
  assert.match(mentionReactionProblem('👍👍'), /one emoji/);
  assert.match(mentionReactionProblem('<:broken>'), /custom emoji code/);
});

test('a human mention adds the saved reaction', async () => {
  const { message, reactions } = fakeMessage({ mentions: [BOT_ID] });

  const reacted = await reactToMention(message, {
    client: { user: { id: BOT_ID } },
    stores: storesWith({ enabled: true, emoji: '🔥' }),
  });

  assert.equal(reacted, true);
  assert.deepEqual(reactions, ['🔥']);
});

test('a disabled setting, another message or a bot author adds nothing', async () => {
  const cases = [
    [{ mentions: [BOT_ID] }, { enabled: false, emoji: '🔥' }, { id: BOT_ID }],
    [{ mentions: [] }, { enabled: true, emoji: '🔥' }, { id: BOT_ID }],
    [{ mentions: [BOT_ID], author: { id: '5', bot: true } }, { enabled: true, emoji: '🔥' }, { id: BOT_ID }],
    [{ mentions: [BOT_ID], guild: null }, { enabled: true, emoji: '🔥' }, { id: BOT_ID }],
  ];

  for (const [options, config, user] of cases) {
    const { message, reactions } = fakeMessage(options);
    const reacted = await reactToMention(message, {
      client: { user },
      stores: storesWith(config),
    });

    assert.equal(reacted, false);
    assert.deepEqual(reactions, []);
  }
});

test('a custom emoji code is used as it was saved', async () => {
  const emoji = '<a:party:123456789012345678>';
  const { message, reactions } = fakeMessage({ mentions: [BOT_ID] });

  await reactToMention(message, {
    client: { user: { id: BOT_ID } },
    stores: storesWith({ enabled: true, emoji }),
  });

  assert.deepEqual(reactions, [emoji]);
});
