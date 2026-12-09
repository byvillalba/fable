import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_TIER_CONFIG,
  MAX_TIER_DAYS,
  daysSince,
  normalizeTierConfig,
  resolveTeamTier,
} from '../src/lib/team/tiers.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-06-01T00:00:00.000Z');
const daysAgo = (days) => new Date(NOW - days * DAY).toISOString();

const customCategories = [
  { id: 'junior', name: 'Rookie', color: '#112233', afterDays: 0 },
  { id: 'member', name: 'Core', color: '#223344', afterDays: 7 },
  { id: 'senior', name: 'Veteran', color: '#334455', afterDays: 100 },
  { id: 'extra-1', name: 'Master', color: '#445566', afterDays: 500 },
  { id: 'extra-2', name: 'Legacy', color: '#556677', afterDays: 1000 },
];

test('the default categories form a Junior, Team, Senior ladder', () => {
  const config = normalizeTierConfig(null);
  assert.deepEqual(config, {
    enabled: true,
    categories: [
      { id: 'junior', name: 'Junior', color: '#f0b232', afterDays: 0 },
      { id: 'member', name: 'Team', color: '#5865f2', afterDays: 30 },
      { id: 'senior', name: 'Senior', color: '#ffcc4d', afterDays: 365 },
    ],
  });

  assert.equal(resolveTeamTier({ teamSince: daysAgo(0) }, config, NOW), 'junior');
  assert.equal(resolveTeamTier({ teamSince: daysAgo(29) }, config, NOW), 'junior');
  assert.equal(resolveTeamTier({ teamSince: daysAgo(30) }, config, NOW), 'member');
  assert.equal(resolveTeamTier({ teamSince: daysAgo(364) }, config, NOW), 'member');
  assert.equal(resolveTeamTier({ teamSince: daysAgo(365) }, config, NOW), 'senior');
  assert.equal(resolveTeamTier({ teamSince: daysAgo(4000) }, config, NOW), 'senior');
});

test('custom and extra categories are resolved by team tenure', () => {
  const config = normalizeTierConfig({ enabled: true, categories: customCategories });
  assert.deepEqual(
    config.categories.map((category) => category.id),
    ['junior', 'member', 'senior', 'extra-1', 'extra-2'],
  );

  assert.equal(resolveTeamTier({ teamSince: daysAgo(3) }, config, NOW), 'junior');
  assert.equal(resolveTeamTier({ teamSince: daysAgo(7) }, config, NOW), 'member');
  assert.equal(resolveTeamTier({ teamSince: daysAgo(200) }, config, NOW), 'senior');
  assert.equal(resolveTeamTier({ teamSince: daysAgo(600) }, config, NOW), 'extra-1');
  assert.equal(resolveTeamTier({ teamSince: daysAgo(1200) }, config, NOW), 'extra-2');
});

test('a manual category always wins, and the switch turns the ladder off', () => {
  const config = normalizeTierConfig({ enabled: true, categories: customCategories });
  const record = {
    tier: 'junior',
    setBy: 'manual',
    teamSince: daysAgo(1200),
  };
  assert.equal(resolveTeamTier(record, config, NOW), 'junior');
  assert.equal(resolveTeamTier({ ...record, tier: 'extra-1' }, config, NOW), 'extra-1');

  const unknownManual = { ...record, tier: 'removed-category' };
  assert.equal(resolveTeamTier(unknownManual, config, NOW), 'extra-2');

  const disabled = normalizeTierConfig({ ...config, enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(resolveTeamTier({ teamSince: daysAgo(1200) }, disabled, NOW), 'junior');
});

test('category settings are validated and keep the default IDs', () => {
  assert.throws(() => normalizeTierConfig('nope'), /must be an object/);
  assert.throws(() => normalizeTierConfig({ enabled: 'yes' }), /true or false/);
  assert.throws(
    () => normalizeTierConfig({ categories: customCategories.slice(0, 2) }),
    /between 3 and 5/,
  );
  assert.throws(
    () =>
      normalizeTierConfig({
        categories: [...customCategories, { ...customCategories[4], id: 'extra-3' }],
      }),
    /between 3 and 5/,
  );

  const duplicateName = customCategories.map((category, index) =>
    index === 1 ? { ...category, name: 'Rookie' } : category,
  );
  assert.throws(() => normalizeTierConfig({ categories: duplicateName }), /unique/);

  const badColor = customCategories.map((category, index) =>
    index === 1 ? { ...category, color: 'blue' } : category,
  );
  assert.throws(() => normalizeTierConfig({ categories: badColor }), /hex value/);

  const sameDays = customCategories.map((category, index) =>
    index === 2 ? { ...category, afterDays: 7 } : category,
  );
  assert.throws(() => normalizeTierConfig({ categories: sameDays }), /after the category before/);

  const tooLong = customCategories.map((category, index) =>
    index === 1 ? { ...category, afterDays: MAX_TIER_DAYS + 1 } : category,
  );
  assert.throws(() => normalizeTierConfig({ categories: tooLong }), /between 1 and/);

  const emptyName = customCategories.map((category, index) =>
    index === 1 ? { ...category, name: '   ' } : category,
  );
  assert.throws(() => normalizeTierConfig({ categories: emptyName }), /names must be/);

  const saved = normalizeTierConfig({ enabled: false, categories: customCategories });
  assert.equal(saved.enabled, false);
  assert.deepEqual(
    saved.categories.map((category) => [category.id, category.afterDays]),
    [
      ['junior', 0],
      ['member', 7],
      ['senior', 100],
      ['extra-1', 500],
      ['extra-2', 1000],
    ],
  );
});

test('older Junior and Senior settings become the three default categories', () => {
  const migrated = normalizeTierConfig({
    junior: { auto: true, days: 14 },
    senior: { auto: true, days: 400 },
  });
  assert.deepEqual(migrated, {
    enabled: true,
    categories: [
      { id: 'junior', name: 'Junior', color: '#f0b232', afterDays: 0 },
      { id: 'member', name: 'Team', color: '#5865f2', afterDays: 14 },
      { id: 'senior', name: 'Senior', color: '#ffcc4d', afterDays: 400 },
    ],
  });
});

test('missing dates fall back to the starting category', () => {
  assert.equal(resolveTeamTier({}, DEFAULT_TIER_CONFIG, NOW), 'junior');
  assert.equal(resolveTeamTier({}, normalizeTierConfig({ ...DEFAULT_TIER_CONFIG, enabled: false }), NOW), 'junior');
  assert.equal(daysSince(null, NOW), 0);
  assert.equal(daysSince(daysAgo(3), NOW), 3);
});
