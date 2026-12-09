import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_RECHECK_LOOKBACK_MS,
  isJoinRoleRecheckDue,
  joinRoleRecheckLookbackMs,
  missingJoinRoleIds,
  recentJoinRoleCandidates,
} from '../src/lib/joinRoles/recheck.js';

const MINUTE = 60_000;
const NOW = Date.parse('2026-11-27T12:00:00.000Z');

function state(overrides = {}) {
  return {
    enabled: true,
    waitForScreening: false,
    rules: [{ id: 'a', enabled: true, roleIds: ['r1'], waitSeconds: 5 }],
    recheck: { enabled: true, intervalMinutes: 5, lastRecheckAt: null },
    ...overrides,
  };
}

function member(joinedAt, roleIds = [], { pending = false, bot = false } = {}) {
  return {
    joinedTimestamp: joinedAt,
    pending,
    user: { bot },
    roles: { cache: new Set(roleIds) },
  };
}

test('detects when a server needs its next missed-join check', () => {
  assert.equal(isJoinRoleRecheckDue(state(), NOW), true);
  assert.equal(
    isJoinRoleRecheckDue(
      state({ recheck: { enabled: true, intervalMinutes: 5, lastRecheckAt: new Date(NOW - 4 * MINUTE).toISOString() } }),
      NOW,
    ),
    false,
  );
  assert.equal(
    isJoinRoleRecheckDue(
      state({ recheck: { enabled: true, intervalMinutes: 5, lastRecheckAt: new Date(NOW - 5 * MINUTE).toISOString() } }),
      NOW,
    ),
    true,
  );
  assert.equal(
    isJoinRoleRecheckDue(state({ recheck: { enabled: false, intervalMinutes: 5, lastRecheckAt: null } }), NOW),
    false,
  );
  assert.equal(isJoinRoleRecheckDue(state({ enabled: false }), NOW), false);
  assert.equal(
    isJoinRoleRecheckDue(
      state({ rules: [{ id: 'a', enabled: false, roleIds: ['r1'], waitSeconds: 5 }] }),
      NOW,
    ),
    false,
  );
});

test('looks back to the previous check and caps a long outage', () => {
  assert.equal(joinRoleRecheckLookbackMs(state(), NOW), 6 * MINUTE);
  assert.equal(
    joinRoleRecheckLookbackMs(
      state({ recheck: { enabled: true, intervalMinutes: 5, lastRecheckAt: new Date(NOW - 30 * MINUTE).toISOString() } }),
      NOW,
    ),
    31 * MINUTE,
  );
  assert.equal(
    joinRoleRecheckLookbackMs(
      state({ recheck: { enabled: true, intervalMinutes: 5, lastRecheckAt: new Date(NOW - 30 * 24 * 60 * MINUTE).toISOString() } }),
      NOW,
    ),
    MAX_RECHECK_LOOKBACK_MS,
  );
  assert.equal(
    joinRoleRecheckLookbackMs(
      state({ recheck: { enabled: true, intervalMinutes: 60, lastRecheckAt: new Date(NOW + MINUTE).toISOString() } }),
      NOW,
    ),
    61 * MINUTE,
  );
});

test('only reports roles that are actually missing and due', () => {
  const active = state();

  assert.deepEqual(
    missingJoinRoleIds(member(NOW - 10_000, [], { bot: true }), active, NOW),
    [],
  );
  const screening = state({ waitForScreening: true });
  assert.deepEqual(
    missingJoinRoleIds(member(NOW - 10_000, [], { pending: true }), screening, NOW, {
      screeningEnabled: true,
    }),
    [],
  );
  assert.deepEqual(
    missingJoinRoleIds(member(NOW - 10_000, [], { pending: false }), screening, NOW, {
      screeningEnabled: true,
    }),
    ['r1'],
  );
  assert.deepEqual(missingJoinRoleIds(member(NOW - 2_000), active, NOW), []);
  assert.deepEqual(missingJoinRoleIds(member(NOW - 10_000, ['r1']), active, NOW), []);
  assert.deepEqual(missingJoinRoleIds(member(NOW - 10_000, ['other']), active, NOW), ['r1']);

  const twoRules = state({
    rules: [
      { id: 'a', enabled: true, roleIds: ['r1', 'r2'], waitSeconds: 5 },
      { id: 'b', enabled: true, roleIds: ['r2'], waitSeconds: 4 },
    ],
  });
  assert.deepEqual(missingJoinRoleIds(member(NOW - 10_000), twoRules, NOW), ['r1', 'r2']);
});

test('picks only recent members who still need roles', () => {
  const active = state();
  const members = [
    member(NOW - 2 * MINUTE, []),
    member(NOW - 2 * MINUTE, ['r1']),
    member(NOW - 30 * MINUTE, []),
  ];

  const candidates = recentJoinRoleCandidates(members, active, NOW, { since: NOW - 5 * MINUTE });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].member, members[0]);
  assert.deepEqual(candidates[0].roleIds, ['r1']);

  assert.equal(
    recentJoinRoleCandidates(members, active, NOW, { since: NOW - 60 * MINUTE }).length,
    2,
  );
});
