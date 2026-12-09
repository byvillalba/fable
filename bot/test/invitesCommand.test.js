import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import invitesCommand from '../src/commands/invites.js';
import { closeDatabase, openDatabase } from '../src/lib/core/database.js';
import { InviteStatsStore } from '../src/lib/invites/index.js';
import { setupReplyText } from '../src/lib/setup/replies.js';

const GUILD_ID = '111111111111111111';
const INVITER_ID = '222222222222222222';
const INVITER_TWO_ID = '333333333333333333';

function fakeGuild() {
  return {
    id: GUILD_ID,
    members: { cache: new Map() },
    client: { users: { cache: new Map() } },
  };
}

function fakeInteraction({ guild, sub, member = null }) {
  const replies = [];
  return {
    guild,
    guildId: guild.id,
    user: { id: INVITER_ID, username: 'inviter' },
    client: { stores: { inviteStats: null } },
    replies,
    inGuild: () => true,
    options: { getSubcommand: () => sub, getUser: () => member },
    reply: async (payload) => {
      replies.push(payload);
      return payload;
    },
  };
}

async function withStats(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fable-invites-'));
  const db = await openDatabase(dir);
  try {
    const stats = new InviteStatsStore(db);
    await run(stats);
  } finally {
    closeDatabase(db);
    await rm(dir, { recursive: true, force: true });
  }
}

test('the store keeps the total and the last invited member', async () => {
  await withStats(async (stats) => {
    stats.record(GUILD_ID, { id: INVITER_ID, username: 'inviter' }, { id: 'a' }, new Date('2026-01-01'));
    stats.record(GUILD_ID, { id: INVITER_ID, username: 'inviter' }, { id: 'b' }, new Date('2026-02-01'));

    assert.equal(stats.totalFor(GUILD_ID, INVITER_ID), 2);
    const last = stats.lastInvitedBy(GUILD_ID, INVITER_ID);
    assert.equal(last.memberId, 'b');
    assert.equal(stats.totalFor(GUILD_ID, INVITER_TWO_ID), 0);
    assert.equal(stats.lastInvitedBy(GUILD_ID, INVITER_TWO_ID), null);
  });
});

test('/invites has exactly two subcommands', () => {
  const json = invitesCommand.data.toJSON();
  assert.equal(json.name, 'invites');
  assert.deepEqual(
    json.options.map((option) => option.name),
    ['user', 'top'],
  );
});

test('/invites user shows your own invites and the last member', async () => {
  await withStats(async (stats) => {
    stats.record(GUILD_ID, { id: INVITER_ID, username: 'inviter' }, { id: 'a' }, new Date('2026-01-01'));
    stats.record(GUILD_ID, { id: INVITER_ID, username: 'inviter' }, { id: 'b' }, new Date('2026-02-01'));

    const interaction = fakeInteraction({ guild: fakeGuild(), sub: 'user' });
    interaction.client.stores.inviteStats = stats;
    await invitesCommand.execute(interaction);

    const text = setupReplyText(interaction.replies[0]);
    assert.match(text, /You invited \*\*2\*\* members/);
    assert.match(text, /Last invited:/);
  });
});

test('/invites user with a member names that member', async () => {
  await withStats(async (stats) => {
    stats.record(GUILD_ID, { id: INVITER_TWO_ID, username: 'other' }, { id: 'a' }, new Date('2026-01-01'));
    const guild = fakeGuild();
    guild.members.cache.set(INVITER_TWO_ID, {
      user: { id: INVITER_TWO_ID, username: 'other' },
    });

    const interaction = fakeInteraction({
      guild,
      sub: 'user',
      member: { id: INVITER_TWO_ID, username: 'other' },
    });
    interaction.client.stores.inviteStats = stats;
    await invitesCommand.execute(interaction);

    const text = setupReplyText(interaction.replies[0]);
    assert.match(text, /\*\*other\*\* invited \*\*1\*\* member/);
  });
});

test('/invites top shows ten entries and no more', async () => {
  await withStats(async (stats) => {
    for (let index = 0; index < 12; index += 1) {
      const inviter = { id: `inviter-${index}`, username: `user${index}` };
      for (let count = 0; count <= index; count += 1) {
        stats.record(GUILD_ID, inviter, { id: `member-${index}-${count}` }, new Date('2026-01-01'));
      }
    }

    const interaction = fakeInteraction({ guild: fakeGuild(), sub: 'top' });
    interaction.client.stores.inviteStats = stats;
    await invitesCommand.execute(interaction);

    const text = setupReplyText(interaction.replies[0]);
    assert.match(text, /^## Invites: top 10/);
    assert.match(text, /\*\*1\.\*\*/);
    assert.match(text, /\*\*10\.\*\*/);
    assert.doesNotMatch(text, /\*\*11\.\*\*/);
  });
});

test('/invites top explains an empty leaderboard', async () => {
  await withStats(async (stats) => {
    const interaction = fakeInteraction({ guild: fakeGuild(), sub: 'top' });
    interaction.client.stores.inviteStats = stats;
    await invitesCommand.execute(interaction);

    assert.match(setupReplyText(interaction.replies[0]), /No invites have been tracked/);
  });
});
