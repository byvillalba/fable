import { randomUUID } from 'node:crypto';
import { isoDate, parseJson, text } from '../shared/text.js';
import { MAX_PARTS } from './constants.js';
import { messagePartIsMissing, scheduledMessageNeedsAtLeastOnePart } from './messages.js';

export function normalizePart(part) {
  if (!part || typeof part !== 'object' || Array.isArray(part)) {
    throw new Error(messagePartIsMissing);
  }
  return part;
}

export function normalizeParts(parts) {
  if (!Array.isArray(parts) || !parts.length) {
    throw new Error(scheduledMessageNeedsAtLeastOnePart);
  }
  if (parts.length > MAX_PARTS) {
    throw new Error(`A scheduled message can have at most ${MAX_PARTS} parts.`);
  }
  return parts.map(normalizePart);
}

export function normalizeDraft(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.part) return null;
  if (typeof raw.part !== 'object' || Array.isArray(raw.part)) return null;

  const createdAt = isoDate(raw.createdAt, new Date().toISOString());
  return {
    id: text(raw.id, 64) || randomUUID(),
    name: text(raw.name, 80) || 'Untitled draft',
    guildId: text(raw.guildId, 32),
    channelId: text(raw.channelId, 32),
    part: raw.part,
    createdAt,
    updatedAt: isoDate(raw.updatedAt, createdAt),
  };
}

export function normalizeTemplate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.part) return null;
  if (typeof raw.part !== 'object' || Array.isArray(raw.part)) return null;

  const createdAt = isoDate(raw.createdAt, new Date().toISOString());
  return {
    id: text(raw.id, 64) || randomUUID(),
    name: text(raw.name, 80) || 'Untitled action message',
    guildId: text(raw.guildId, 32),
    part: raw.part,
    createdAt,
    updatedAt: isoDate(raw.updatedAt, createdAt),
  };
}

export function partHasContent(part) {
  if (!part || typeof part !== 'object') return false;
  if (part.mode === 'components' || Array.isArray(part.nodes)) {
    return Boolean(
      (Array.isArray(part.nodes) && part.nodes.length) ||
        (Array.isArray(part.roleMenuIds) && part.roleMenuIds.length),
    );
  }
  return Boolean(
    String(part.content ?? '').trim() ||
      part.embed ||
      (Array.isArray(part.buttons) && part.buttons.length) ||
      part.select ||
      (Array.isArray(part.roleMenuIds) && part.roleMenuIds.length),
  );
}

export function usesDeletedAction(entry, actionIds) {
  return Boolean(entry?.actionId && actionIds.has(String(entry.actionId)));
}

export function stripReferencesFromNodes(nodes, menuId, actionIds) {
  let changed = false;
  const next = [];
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') {
      next.push(node);
      continue;
    }
    if (node.type === 'row' && String(node.roleMenuId ?? '') === menuId) {
      changed = true;
      continue;
    }
    if (node.type === 'container') {
      const nested = stripReferencesFromNodes(node.items || [], menuId, actionIds);
      if (!nested.changed) {
        next.push(node);
        continue;
      }
      changed = true;
      if (nested.nodes.length) next.push({ ...node, items: nested.nodes });
      continue;
    }
    if (node.type === 'content' && usesDeletedAction(node.button, actionIds)) {
      changed = true;
      if (String(node.content ?? '').trim()) next.push({ ...node, button: null });
      continue;
    }
    if (node.type === 'row' && Array.isArray(node.buttons)) {
      const buttons = node.buttons.filter((button) => !usesDeletedAction(button, actionIds));
      if (buttons.length !== node.buttons.length) {
        changed = true;
        const row = { ...node, buttons };
        if (buttons.length || row.roleMenuId) next.push(row);
        continue;
      }
    }
    next.push(node);
  }
  return { nodes: changed ? next : nodes, changed };
}

export function stripReferencesFromPart(part, menuId, actionIds) {
  if (!part || typeof part !== 'object') return part;
  let next = part;
  let changed = false;

  if (Array.isArray(part.roleMenuIds) && part.roleMenuIds.includes(menuId)) {
    next = { ...next, roleMenuIds: part.roleMenuIds.filter((id) => id !== menuId) };
    changed = true;
  }

  if (Array.isArray(part.nodes)) {
    const nested = stripReferencesFromNodes(part.nodes, menuId, actionIds);
    if (nested.changed) {
      next = { ...next, nodes: nested.nodes };
      changed = true;
    }
  }

  if (Array.isArray(part.buttons)) {
    const buttons = part.buttons.filter((button) => !usesDeletedAction(button, actionIds));
    if (buttons.length !== part.buttons.length) {
      next = { ...next, buttons };
      changed = true;
    }
  }

  if (Array.isArray(part.select?.options)) {
    const options = part.select.options.filter((option) => !usesDeletedAction(option, actionIds));
    if (options.length !== part.select.options.length) {
      next = {
        ...next,
        select: options.length ? { ...part.select, options } : null,
      };
      changed = true;
    }
  }

  return changed ? next : part;
}

export function normalizeScheduled(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.parts) || !raw.parts.length) return null;

  const sendAt = isoDate(raw.sendAt);
  if (!sendAt) return null;

  return {
    id: text(raw.id, 64) || randomUUID(),
    guildId: text(raw.guildId, 32),
    channelId: text(raw.channelId, 32),
    parts: raw.parts.filter(
      (part) => part && typeof part === 'object' && !Array.isArray(part),
    ),
    sendAt,
    createdAt: isoDate(raw.createdAt, new Date().toISOString()),
    attempts: Number.isInteger(raw.attempts) && raw.attempts > 0 ? raw.attempts : 0,
    lastError: text(raw.lastError, 300),
  };
}

export function draftFromRow(row) {
  return normalizeDraft({
    id: row.id,
    name: row.name,
    guildId: row.guild_id,
    channelId: row.channel_id,
    part: parseJson(row.part_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export function templateFromRow(row) {
  return normalizeTemplate({
    id: row.id,
    name: row.name,
    guildId: row.guild_id,
    part: parseJson(row.part_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export function scheduledFromRow(row) {
  return normalizeScheduled({
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    parts: parseJson(row.parts_json, []),
    sendAt: row.send_at,
    createdAt: row.created_at,
    attempts: row.attempts,
    lastError: row.last_error,
  });
}
