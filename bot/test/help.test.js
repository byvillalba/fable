import assert from 'node:assert/strict';
import test from 'node:test';
import { PermissionsBitField } from 'discord.js';
import {
  HELP_IDS,
  buildHelpPayload,
  canSeeTeamCommands,
  handleHelpComponent,
} from '../src/lib/help/index.js';
import { SETUP_IDS } from '../src/lib/setup/index.js';
import { setupReplyText } from '../src/lib/setup/replies.js';

const OWNER_ID = '999999999999999999';
const USER_ID = '888888888888888888';

/** A server whose Voice Channels feature can be switched on or off. */
function stores({ voice = false } = {}) {
  return { voiceChannels: { get: () => ({ enabled: voice }) } };
}

function member({ owner = false, flags = [] } = {}) {
  const allowed = new Set(flags);
  return {
    id: USER_ID,
    guild: { ownerId: OWNER_ID },
    permissions: { has: (flag) => allowed.has(flag) },
    ...(owner ? { id: OWNER_ID } : {}),
  };
}

const staff = member({ flags: [PermissionsBitField.Flags.ManageGuild] });

/** The one action row of a payload, as plain JSON, or null. */
function rowOf(payload) {
  const children = payload.components[0].toJSON().components;
  return children.find((child) => child.type === 1) ?? null;
}

test('the first list shows the commands for everyone only', () => {
  const payload = buildHelpPayload({ view: 'all', stores: stores(), guildId: '1', member: staff });
  const text = setupReplyText(payload);

  assert.match(text, /^## Help/);
  assert.match(text, /\*\*\/about\*\*\n/);
  assert.match(text, /\*\*\/help\*\*\n/);
  assert.doesNotMatch(text, /\/setup/);
  assert.doesNotMatch(text, /\/ban/);
});

test('/voice appears only while Voice Channels is on', () => {
  const off = setupReplyText(
    buildHelpPayload({ view: 'all', stores: stores({ voice: false }), guildId: '1', member: staff }),
  );
  const on = setupReplyText(
    buildHelpPayload({ view: 'all', stores: stores({ voice: true }), guildId: '1', member: staff }),
  );

  assert.doesNotMatch(off, /\/voice/);
  assert.match(on, /\*\*\/voice\*\*\n/);
});

test('only the team gets the button to the team list', () => {
  const plain = buildHelpPayload({
    view: 'all',
    stores: stores(),
    guildId: '1',
    member: member(),
  });
  const team = buildHelpPayload({ view: 'all', stores: stores(), guildId: '1', member: staff });

  assert.equal(rowOf(plain), null);
  assert.equal(rowOf(team).components[0].custom_id, HELP_IDS.team);
  assert.equal(canSeeTeamCommands(member()), false);
  assert.equal(canSeeTeamCommands(member({ owner: true })), true);
});

test('the team list holds the team commands and the way back', () => {
  const payload = buildHelpPayload({ view: 'team', stores: stores(), guildId: '1', member: staff });
  const text = setupReplyText(payload);

  assert.match(text, /^## Help: team commands/);
  for (const name of ['setup', 'ban', 'kick', 'timeout', 'untimeout', 'warn', 'warnings']) {
    assert.match(text, new RegExp(`\\*\\*/${name}\\*\\*\\n`), name);
  }
  assert.doesNotMatch(text, /\/about/);
  assert.equal(rowOf(payload).components[0].custom_id, HELP_IDS.all);
});

test('the team list falls back to the public list without permission', () => {
  const payload = buildHelpPayload({ view: 'team', stores: stores(), guildId: '1', member: member() });
  assert.match(setupReplyText(payload), /^## Help\n/);
});

test('the buttons switch the two lists', async () => {
  const target = {
    customId: HELP_IDS.team,
    guildId: '1',
    member: staff,
    replies: [],
    update: async (payload) => {
      target.replies.push(payload);
      return payload;
    },
  };

  const handled = await handleHelpComponent(target, stores());

  assert.equal(handled, true);
  assert.match(setupReplyText(target.replies[0]), /^## Help: team commands/);
});

test('a different custom id is left to the other handlers', async () => {
  const handled = await handleHelpComponent({ customId: SETUP_IDS.menu }, stores());
  assert.equal(handled, false);
});
