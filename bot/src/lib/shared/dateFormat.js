/**
 * Date and time formats for every timestamp Fable writes as text.
 *
 * Discord's `<t:...>` markup follows the reader's client settings. A server
 * format has to be a plain text, so this module turns a date into that text.
 * The patterns use DD, MM and YYYY for the date and HH or hh, mm, ss and A for
 * the time. Times use the time zone of the bot host.
 *
 * The dashboard validates the same rules in
 * fableconnect/dashboard/apps/fable/src/pages/general/datetimeFormat.ts.
 */

/** The Swiss default: day.month.year and a 24-hour clock. */
export const DEFAULT_DATETIME = Object.freeze({
  datePattern: 'DD.MM.YYYY',
  timePattern: 'HH:mm',
});

const DATE_TOKENS = ['YYYY', 'DD', 'MM'];
const TIME_TOKENS = ['HH', 'hh', 'mm', 'ss', 'A'];
const MAX_PATTERN_LENGTH = 40;
const ALLOWED_REST = /^[ .,:/-]*$/;

function stripTokens(pattern, tokens) {
  let rest = pattern;
  for (const token of tokens) rest = rest.split(token).join('');
  return rest;
}

function count(pattern, token) {
  return pattern.split(token).length - 1;
}

/** The problem of a date pattern, or null when it is valid. */
export function datePatternProblem(pattern) {
  if (typeof pattern !== 'string' || !pattern.trim()) {
    return 'Date format must not be empty.';
  }
  const value = pattern.trim();
  if (value.length > MAX_PATTERN_LENGTH) {
    return `Date format must be at most ${MAX_PATTERN_LENGTH} characters long.`;
  }
  if (!ALLOWED_REST.test(stripTokens(value, DATE_TOKENS))) {
    return 'Date format may only use DD, MM and YYYY with separators such as . / - and spaces.';
  }
  if (count(value, 'DD') !== 1 || count(value, 'MM') !== 1 || count(value, 'YYYY') !== 1) {
    return 'Date format must contain DD, MM and YYYY once.';
  }
  if (!/[ .,:/-]/.test(stripTokens(value, DATE_TOKENS))) {
    return 'Date format needs a separator between DD, MM and YYYY.';
  }
  return null;
}

/** The problem of a time pattern, or null when it is valid. */
export function timePatternProblem(pattern) {
  if (typeof pattern !== 'string' || !pattern.trim()) {
    return 'Time format must not be empty.';
  }
  const value = pattern.trim();
  if (value.length > MAX_PATTERN_LENGTH) {
    return `Time format must be at most ${MAX_PATTERN_LENGTH} characters long.`;
  }
  const rest = stripTokens(value, TIME_TOKENS);
  if (!ALLOWED_REST.test(rest)) {
    return 'Time format may only use HH, hh, mm, ss and A with separators such as : . / - and spaces.';
  }
  const hours24 = count(value, 'HH');
  const hours12 = count(value, 'hh');
  if (hours24 + hours12 !== 1) {
    return 'Time format must contain HH or hh once.';
  }
  if (count(value, 'mm') !== 1) {
    return 'Time format must contain mm once.';
  }
  if (count(value, 'ss') > 1) {
    return 'Time format may contain ss only once.';
  }
  if (count(value, 'A') > 1) {
    return 'Time format may contain A only once.';
  }
  if (count(value, 'A') === 1 && hours12 !== 1) {
    return 'Use A only with hh for 12-hour time.';
  }
  if (!/[ .,:/-]/.test(rest)) {
    return 'Time format needs a separator between the parts.';
  }
  return null;
}

/** The problem of a whole date/time setting, or null when both parts are valid. */
export function datetimeProblem(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'datetime must be an object.';
  }
  return (
    datePatternProblem(value.datePattern) ??
    timePatternProblem(value.timePattern) ??
    null
  );
}

/**
 * Keeps valid stored parts and falls back for missing or invalid ones. The
 * settings store uses this so an older record or a damaged value stays usable.
 */
export function normalizeDateTime(input, fallback = DEFAULT_DATETIME) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_DATETIME;
  const datePattern = typeof input?.datePattern === 'string' ? input.datePattern.trim() : '';
  const timePattern = typeof input?.timePattern === 'string' ? input.timePattern.trim() : '';

  return {
    datePattern: datePattern && !datePatternProblem(datePattern)
      ? datePattern
      : base.datePattern && !datePatternProblem(base.datePattern)
        ? base.datePattern
        : DEFAULT_DATETIME.datePattern,
    timePattern: timePattern && !timePatternProblem(timePattern)
      ? timePattern
      : base.timePattern && !timePatternProblem(base.timePattern)
        ? base.timePattern
        : DEFAULT_DATETIME.timePattern,
  };
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function applyPattern(pattern, values) {
  return pattern.replace(/YYYY|DD|MM|HH|hh|mm|ss|A/g, (token) => values[token]).trim();
}

/**
 * Formats one date with a stored setting. `date` and `time` switch the parts
 * off for the date-only and time-only tokens of publishing. An invalid date
 * becomes "Unknown", so a broken record cannot take a whole message down.
 */
export function formatDateTime(value, datetime, { date = true, time = true } = {}) {
  const parsed = value === true ? new Date() : new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Unknown';

  const format = normalizeDateTime(datetime);
  const year = parsed.getFullYear();
  const month = parsed.getMonth() + 1;
  const day = parsed.getDate();
  const hours = parsed.getHours();
  const values = {
    DD: pad(day),
    MM: pad(month),
    YYYY: String(year),
    HH: pad(hours),
    hh: pad(hours % 12 || 12),
    mm: pad(parsed.getMinutes()),
    ss: pad(parsed.getSeconds()),
    A: hours < 12 ? 'AM' : 'PM',
  };

  return [
    date ? applyPattern(format.datePattern, values) : '',
    time ? applyPattern(format.timePattern, values) : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** The date part only, e.g. for an expiry date. */
export function formatDate(value, datetime) {
  return formatDateTime(value, datetime, { time: false });
}

/** The time part only, e.g. for a timestamp that shows no date. */
export function formatTime(value, datetime) {
  return formatDateTime(value, datetime, { date: false });
}

/** The saved format of a guild, with the default when no setting is available. */
export function dateTimeForGuild(guild, guildId = guild?.id) {
  try {
    return normalizeDateTime(guild?.client?.settings?.get?.(guildId)?.datetime);
  } catch {
    return { ...DEFAULT_DATETIME };
  }
}
