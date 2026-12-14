/**
 * Reads publishing templates, their variables and the team channel settings.
 *
 * A variable key becomes the placeholder inside the template text: the label
 * "Release Notes" is filled in through `{release_notes}`.
 */

import { randomUUID } from 'node:crypto';
import { isoDate, text } from '../shared/text.js';
import {
  MAX_PING_ROLES,
  MAX_PUBLISH_VARIABLES,
  MAX_TEMPLATE_NAME,
  MAX_VARIABLE_VALUE,
  VARIABLE_KEY,
} from './constants.js';

/** Turns a label into the key used inside braces; "Release Notes" -> "release_notes". */
export function keyFromLabel(label) {
  return String(label ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
}

/** One variable of a template, or null when the entry cannot be used. */
export function normalizeVariable(raw, used = new Set()) {
  const label = text(raw?.label, 60);
  let key = text(raw?.key, 24).toLowerCase();
  if (!VARIABLE_KEY.test(key)) key = keyFromLabel(label);
  if (!VARIABLE_KEY.test(key) || used.has(key)) return null;
  used.add(key);

  const type = ['text', 'paragraph', 'url'].includes(raw?.type) ? raw.type : 'text';
  const maxLength = Math.min(
    Math.max(Number.isFinite(Number(raw?.maxLength)) ? Math.round(Number(raw.maxLength)) : 1000, 1),
    MAX_VARIABLE_VALUE,
  );

  return {
    key,
    label: label || key,
    type,
    required: raw?.required === true,
    maxLength,
  };
}

export function normalizeVariables(raw) {
  if (!Array.isArray(raw)) return [];
  const used = new Set();
  const out = [];
  for (const entry of raw) {
    if (out.length >= MAX_PUBLISH_VARIABLES) break;
    const variable = normalizeVariable(entry, used);
    if (variable) out.push(variable);
  }
  return out;
}

/** The ping roles of a template: known ids only, at most MAX_PING_ROLES. */
export function normalizePingRoleIds(raw) {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out = [];
  for (const entry of list) {
    const roleId = text(entry, 32);
    if (roleId && !out.includes(roleId)) out.push(roleId);
    if (out.length >= MAX_PING_ROLES) break;
  }
  return out;
}

/** Keeps a hex color such as `#5865f2`; anything else becomes empty. */
export function normalizeTemplateColor(value) {
  const hex = String(value ?? '')
    .trim()
    .replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex.toLowerCase()}` : '';
}

/** A stored or incoming template, or null when it has no message part. */
export function normalizePublishingTemplate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!raw.part || typeof raw.part !== 'object' || Array.isArray(raw.part)) return null;

  const createdAt = isoDate(raw.createdAt, new Date().toISOString());
  return {
    id: text(raw.id, 64) || randomUUID(),
    guildId: text(raw.guildId, 32),
    name: text(raw.name, MAX_TEMPLATE_NAME) || 'Untitled template',
    channelId: text(raw.channelId, 32),
    pingRoleIds: normalizePingRoleIds(raw.pingRoleIds),
    color: normalizeTemplateColor(raw.color),
    variables: normalizeVariables(raw.variables),
    part: raw.part,
    createdAt,
    updatedAt: isoDate(raw.updatedAt, createdAt),
  };
}

/** The team channel of one server. */
export function normalizePublishingSettings(raw) {
  const now = new Date().toISOString();
  return {
    guildId: text(raw?.guildId, 32),
    teamChannelId: text(raw?.teamChannelId, 32),
    panelMessageId: text(raw?.panelMessageId, 32),
    updatedAt: isoDate(raw?.updatedAt, now),
  };
}

export function templateFromRow(row) {
  let part = null;
  let variables = [];
  // Templates saved before the multi-role change keep one role in a column.
  let pingRoleIds = [];
  try {
    pingRoleIds = row.ping_role_ids ? JSON.parse(row.ping_role_ids) : [row.ping_role_id];
  } catch {
    pingRoleIds = [];
  }
  try {
    part = JSON.parse(row.part_json);
  } catch {
    return null;
  }
  try {
    variables = JSON.parse(row.variables_json);
  } catch {
    variables = [];
  }
  return normalizePublishingTemplate({
    id: row.id,
    guildId: row.guild_id,
    name: row.name,
    channelId: row.channel_id,
    pingRoleIds,
    color: row.color,
    variables,
    part,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export function settingsFromRow(row) {
  return normalizePublishingSettings({
    guildId: row.guild_id,
    teamChannelId: row.team_channel_id,
    panelMessageId: row.panel_message_id,
    updatedAt: row.updated_at,
  });
}
