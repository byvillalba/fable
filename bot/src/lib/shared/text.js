/**
 * Small value helpers that several features need. They live here so the same
 * rule (trim, cut, coerce, parse) is not copied into eight files.
 *
 * The names say what they do, because the old copies were not identical:
 * - `text`       keeps strings only and trims them
 * - `coerceText` accepts any value, trims it and cuts it
 * - `cutText`    cuts without trimming (links and raw user input)
 */

/** Trims a string and cuts it to `max`. Anything that is not a string becomes ''. */
export function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** Turns any value into a trimmed, cut string. */
export function coerceText(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

/** Cuts a value without trimming it. */
export function cutText(value, max) {
  return String(value ?? '').slice(0, max);
}

/** A Discord id or share key: a value cut to the 32 characters the database allows. */
export function cleanId(value) {
  return String(value ?? '').slice(0, 32);
}

/** Parses stored JSON, falling back when the value is missing or broken. */
export function parseJson(value, fallback) {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/** Parses stored JSON that must be an array; anything else becomes []. */
export function parseArrayJson(value) {
  const parsed = parseJson(value, []);
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * An ISO date for the database, or `fallback` when the value is missing or not
 * a date. `isoDateOrNull` is the same thing for nullable columns.
 */
export function isoDate(value, fallback = '') {
  if (value === null || value === undefined || value === '') return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

export function isoDateOrNull(value) {
  return isoDate(value, null);
}

/** A whole number inside [min, max]; anything unusable becomes `min`. */
export function clampInteger(value, min, max) {
  const number = Math.trunc(Number(value));
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}
