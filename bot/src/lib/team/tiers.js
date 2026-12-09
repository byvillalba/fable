/**
 * Fable-only team categories. They are dashboard statuses: every member keeps
 * their single Discord team role, so no extra role is needed for a category.
 *
 * Categories form a ladder. The first one starts at zero days; every later one
 * needs a strictly longer time on the team. A member reaches the last category
 * whose afterDays the current team tenure has passed.
 */

import { COLOR_HEX } from '../shared/colors.js';
import {
  categoryNamesMustBeUnique,
  eachCategoryMustBeReachedAfter,
  everyTeamCategoryMustBeAnObject,
  everyTeamCategoryNeedsAName,
  teamCategoriesMustBeAList,
  teamCategorySettingsMustBeAnObject,
  teamCategorySwitchMustBeTrue,
} from './messages.js';

export const MAX_TEAM_CATEGORIES = 5;
export const MIN_TEAM_CATEGORIES = 3;
export const MAX_CATEGORY_NAME = 24;

/** The longest automatic category rule; ten years is beyond any real team. */
export const MAX_TIER_DAYS = 3650;

/** The default three categories keep these stable IDs. */
export const TEAM_CATEGORY_IDS = Object.freeze(['junior', 'member', 'senior']);

export const DEFAULT_TEAM_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'junior', name: 'Junior', color: COLOR_HEX.teamJunior, afterDays: 0 }),
  Object.freeze({ id: 'member', name: 'Team', color: COLOR_HEX.teamMember, afterDays: 30 }),
  Object.freeze({ id: 'senior', name: 'Senior', color: COLOR_HEX.teamSenior, afterDays: 365 }),
]);

/** Default category settings of a server that never changed its team settings. */
export const DEFAULT_TIER_CONFIG = Object.freeze({
  enabled: true,
  categories: DEFAULT_TEAM_CATEGORIES,
});

const NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const EXTRA_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cloneCategories(categories) {
  return categories.map((category) => ({ ...category }));
}

/** A fresh copy of the default settings. */
export function defaultTierConfig() {
  return {
    enabled: DEFAULT_TIER_CONFIG.enabled,
    categories: cloneCategories(DEFAULT_TEAM_CATEGORIES),
  };
}

function copyConfig(config) {
  return {
    enabled: Boolean(config?.enabled),
    categories: cloneCategories(
      Array.isArray(config?.categories) && config.categories.length
        ? config.categories
        : DEFAULT_TEAM_CATEGORIES,
    ),
  };
}

function nextExtraId(usedIds, index) {
  for (let slot = 1; slot <= MAX_TEAM_CATEGORIES - TEAM_CATEGORY_IDS.length; slot += 1) {
    const id = `extra-${slot}`;
    if (!usedIds.has(id)) return id;
  }
  return `extra-${index}`;
}

/**
 * Older saves only stored the two automatic rules. They become the default
 * three categories, with the saved day counts as the Team and Senior steps.
 */
function normalizeLegacyTierConfig(input, current) {
  const juniorDays = Math.min(
    MAX_TIER_DAYS - 1,
    Math.max(1, Number.isFinite(Number(input?.junior?.days)) ? Math.round(Number(input.junior.days)) : 30),
  );
  const seniorInput = Number(input?.senior?.days);
  const seniorDays = Math.min(
    MAX_TIER_DAYS,
    Math.max(
      juniorDays + 1,
      Number.isFinite(seniorInput) ? Math.round(seniorInput) : 365,
    ),
  );
  return {
    enabled: true,
    categories: [
      { ...current.categories[0], id: 'junior', afterDays: 0 },
      { ...current.categories[1], id: 'member', afterDays: juniorDays },
      { ...current.categories[2], id: 'senior', afterDays: seniorDays },
    ],
  };
}

/**
 * Validates category settings and merges them over the current values. The
 * default three IDs stay fixed so saved member categories survive renames.
 */
export function normalizeTierConfig(input, base = DEFAULT_TIER_CONFIG) {
  if (input === undefined || input === null) return copyConfig(base);
  if (!isPlainObject(input)) throw new Error(teamCategorySettingsMustBeAnObject);

  const current = copyConfig(base);

  if (!Array.isArray(input.categories) && (isPlainObject(input.junior) || isPlainObject(input.senior))) {
    const legacy = normalizeLegacyTierConfig(input, current);
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean') {
        throw new Error(teamCategorySwitchMustBeTrue);
      }
      legacy.enabled = input.enabled;
    }
    return legacy;
  }

  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') {
      throw new Error(teamCategorySwitchMustBeTrue);
    }
    current.enabled = input.enabled;
  }

  if (input.categories === undefined) return current;
  if (!Array.isArray(input.categories)) {
    throw new Error(teamCategoriesMustBeAList);
  }
  if (
    input.categories.length < MIN_TEAM_CATEGORIES ||
    input.categories.length > MAX_TEAM_CATEGORIES
  ) {
    throw new Error(
      `A team needs between ${MIN_TEAM_CATEGORIES} and ${MAX_TEAM_CATEGORIES} categories.`,
    );
  }

  const usedIds = new Set();
  const usedNames = new Set();
  let previousDays = -1;

  const categories = input.categories.map((entry, index) => {
    if (!isPlainObject(entry)) throw new Error(everyTeamCategoryMustBeAnObject);

    let id;
    if (index < TEAM_CATEGORY_IDS.length) {
      id = TEAM_CATEGORY_IDS[index];
    } else {
      const candidate = typeof entry.id === 'string' ? entry.id.trim() : '';
      id =
        EXTRA_ID_PATTERN.test(candidate) &&
        !TEAM_CATEGORY_IDS.includes(candidate) &&
        !usedIds.has(candidate)
          ? candidate
          : nextExtraId(usedIds, index);
    }
    usedIds.add(id);

    const fallback = current.categories[index] ?? DEFAULT_TEAM_CATEGORIES[index] ?? {
      name: `Category ${index + 1}`,
      color: COLOR_HEX.teamMember,
      afterDays: Math.max(1, previousDays + 1),
    };

    const rawName = entry.name === undefined ? fallback.name : entry.name;
    if (typeof rawName !== 'string') {
      throw new Error(everyTeamCategoryNeedsAName);
    }
    const name = rawName.trim();
    if (!name || name.length > MAX_CATEGORY_NAME || !NAME_PATTERN.test(name)) {
      throw new Error(
        `Category names must be 1 to ${MAX_CATEGORY_NAME} characters and start with a letter or number.`,
      );
    }
    const nameKey = name.toLocaleLowerCase('en');
    if (usedNames.has(nameKey)) throw new Error(categoryNamesMustBeUnique);
    usedNames.add(nameKey);

    const rawColor = entry.color === undefined ? fallback.color : entry.color;
    if (typeof rawColor !== 'string' || !COLOR_PATTERN.test(rawColor)) {
      throw new Error(`The color of ${name} must be a hex value like #5865f2.`);
    }

    let afterDays = 0;
    if (index > 0) {
      const rawDays = entry.afterDays === undefined ? fallback.afterDays : entry.afterDays;
      const days = Number(rawDays);
      if (!Number.isInteger(days) || days < 1 || days > MAX_TIER_DAYS) {
        throw new Error(
          `The timing of ${name} must be between 1 and ${MAX_TIER_DAYS} days.`,
        );
      }
      if (days <= previousDays) {
        throw new Error(eachCategoryMustBeReachedAfter);
      }
      afterDays = days;
    }
    previousDays = afterDays;

    return { id, name, color: rawColor.toLowerCase(), afterDays };
  });

  return { enabled: current.enabled, categories };
}

/** Whole days between a stored ISO timestamp and now; 0 for missing dates. */
export function daysSince(iso, now = Date.now()) {
  const start = new Date(iso ?? '').getTime();
  if (!Number.isFinite(start)) return 0;
  return Math.max(0, Math.floor((now - start) / 86_400_000));
}

/**
 * The category a member is in right now. A manual assignment always wins.
 * Otherwise the member is in the last category whose afterDays has passed.
 */
export function resolveTeamTier(record, config = DEFAULT_TIER_CONFIG, now = Date.now()) {
  const categories =
    Array.isArray(config?.categories) && config.categories.length
      ? config.categories
      : DEFAULT_TEAM_CATEGORIES;
  const fallback = categories[0]?.id ?? 'member';
  if (config?.enabled === false) return fallback;
  if (record?.setBy === 'manual' && categories.some((category) => category.id === record.tier)) {
    return record.tier;
  }

  const days = daysSince(record?.teamSince, now);
  let tier = fallback;
  for (const category of categories) {
    if (days >= category.afterDays) tier = category.id;
  }
  return tier;
}
