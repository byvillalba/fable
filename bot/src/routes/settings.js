/**
 * General server settings (area: settings).
 */

import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { DEFAULT_DATETIME, datetimeProblem } from '../lib/shared/dateFormat.js';
import {
  DEFAULT_MENTION_REACTION,
  mentionReactionProblem,
  normalizeMentionReaction,
} from '../lib/mentionReaction/index.js';
import { MAX_SETUP_ROLES } from '../lib/settings/index.js';

/** A Discord role id: 5 to 25 digits. */
const ROLE_ID = /^\d{5,25}$/;

/**
 * Reads the /setup settings of one request. A missing part keeps the stored
 * value, so the dashboard can save the switch and the roles separately.
 */
function readSetup(input, current) {
  if (input === undefined) return current;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'setup must be an object.');
  }

  const enabled = input.enabled === undefined ? current.enabled : input.enabled;
  if (typeof enabled !== 'boolean') {
    throw new HttpError(400, 'setup.enabled must be true or false.');
  }

  let roleIds = [...current.roleIds];
  if (input.roleIds !== undefined) {
    if (!Array.isArray(input.roleIds)) {
      throw new HttpError(400, 'setup.roleIds must be a list of role IDs.');
    }
    for (const value of input.roleIds) {
      if (typeof value !== 'string' || !ROLE_ID.test(value.trim())) {
        throw new HttpError(400, 'setup.roleIds must only contain role IDs (digits).');
      }
    }
    roleIds = [...new Set(input.roleIds.map((value) => value.trim()))].slice(0, MAX_SETUP_ROLES);
  }

  return { enabled, roleIds };
}

/**
 * Reads the mention reaction of one request. A missing part keeps the stored
 * value, so the switch and the emoji can be saved together or separately.
 */
function readMentionReaction(input, current) {
  const base = current && typeof current === 'object' ? current : DEFAULT_MENTION_REACTION;
  if (input === undefined) return base;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'mentionReaction must be an object.');
  }

  const enabled = input.enabled === undefined ? base.enabled : input.enabled;
  if (typeof enabled !== 'boolean') {
    throw new HttpError(400, 'mentionReaction.enabled must be true or false.');
  }

  const emoji = input.emoji === undefined ? base.emoji : input.emoji;
  if (typeof emoji !== 'string') {
    throw new HttpError(400, 'mentionReaction.emoji must be a string.');
  }

  const emojiText = emoji.trim();
  // An empty field is allowed while the feature is off; the store then keeps the default.
  if (enabled || emojiText) {
    const problem = mentionReactionProblem(emojiText);
    if (problem) throw new HttpError(400, `mentionReaction.emoji: ${problem}`);
  }

  return normalizeMentionReaction({ enabled, emoji: emojiText }, base);
}

/**
 * Reads the date/time format of one request. A missing part keeps the stored
 * value, so one field can be changed without sending the other.
 */
function readDateTime(input, current) {
  const base = current && typeof current === 'object' ? current : DEFAULT_DATETIME;
  if (input === undefined) return base;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'datetime must be an object.');
  }

  const datePattern = input.datePattern === undefined ? base.datePattern : input.datePattern;
  const timePattern = input.timePattern === undefined ? base.timePattern : input.timePattern;
  if (typeof datePattern !== 'string') {
    throw new HttpError(400, 'datetime.datePattern must be a string.');
  }
  if (typeof timePattern !== 'string') {
    throw new HttpError(400, 'datetime.timePattern must be a string.');
  }

  const problem = datetimeProblem({ datePattern, timePattern });
  if (problem) throw new HttpError(400, problem);

  return { datePattern: datePattern.trim(), timePattern: timePattern.trim() };
}

/**
 * GET /api/guilds/:guildId/settings
 * Requires the "settings" dashboard area.
 */
export async function getSettings(context, req, res, session, params) {
  const settingsMatch = params;

  const guildId = decodeURIComponent(settingsMatch[1]);
  requireGuild(context, session, guildId);
  sendJson(res, 200, { settings: context.settings.get(guildId) });
}

/**
 * POST /api/guilds/:guildId/settings
 * Requires the "settings" dashboard area.
 */
export async function saveSettings(context, req, res, session, params) {
  const settingsMatch = params;

  const guildId = decodeURIComponent(settingsMatch[1]);
  requireGuild(context, session, guildId);
  const body = await readJsonBody(req);
  const current = context.settings.get(guildId);
  if (
    body.modules !== undefined &&
    (!body.modules || typeof body.modules !== 'object' || Array.isArray(body.modules))
  ) {
    throw new HttpError(400, 'modules must be an object.');
  }
  const confirmBeforeSend =
    body.confirmBeforeSend === undefined
      ? Boolean(current.confirmBeforeSend)
      : Boolean(body.confirmBeforeSend);

  const setup = readSetup(body.setup, current.setup ?? { enabled: true, roleIds: [] });
  const datetime = readDateTime(body.datetime, current.datetime);
  const mentionReaction = readMentionReaction(body.mentionReaction, current.mentionReaction);

  const settings = await context.settings.update(guildId, {
    confirmBeforeSend,
    modules: body.modules === undefined ? current.modules : body.modules,
    setup,
    datetime,
    mentionReaction,
  });
  sendJson(res, 200, { settings });
}
