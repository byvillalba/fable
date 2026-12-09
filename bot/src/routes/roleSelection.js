/**
 * Reusable role menus (area: role-selection).
 */

import { roleMenusPayload } from '../dto/roleSelection.js';
import { HttpError } from '../http/errors.js';
import { requireGuild } from '../http/guildAccess.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import {
  MAX_ROLE_MENUS,
  ensureRoleMenuResetAction,
  roleMenuPayload,
} from '../lib/roleSelection/index.js';
import { readText } from '../messages/compose.js';
import { ROLE_MENU_NOT_FOUND } from '../lib/shared/messages.js';
import { roleSelectionIsNotAvailableYet } from './replies.js';

/**
 * GET /api/guilds/:guildId/role-menus
 * Open to everyone who may open that server.
 */
export async function getRoleMenus(context, req, res, session, params) {
  const roleMenusMatch = params;

  const guildId = decodeURIComponent(roleMenusMatch[1]);
  const guild = requireGuild(context, session, guildId);
  sendJson(res, 200, {
    roleMenus: roleMenusPayload(context, guild),
    maxRoleMenus: MAX_ROLE_MENUS,
  });
}

/**
 * POST /api/guilds/:guildId/role-menus
 * Requires the "role-selection" dashboard area.
 */
export async function saveRoleMenu(context, req, res, session, params) {
  const roleMenusMatch = params;

  const guildId = decodeURIComponent(roleMenusMatch[1]);
  const guild = requireGuild(context, session, guildId);
  if (!context.roleMenus) {
    throw new HttpError(503, roleSelectionIsNotAvailableYet);
  }
  const body = await readJsonBody(req);
  let saved;
  try {
    saved = await context.roleMenus.save(guild, {
      id: readText(body.id, 64, 'id'),
      title: body.title,
      description: body.description,
      emoji: body.emoji,
      multi: body.multi,
      removeAll: body.removeAll,
      removeAllPosition: body.removeAllPosition,
      removeAllLabel: body.removeAllLabel,
      removeAllDescription: body.removeAllDescription,
      removeAllEmoji: body.removeAllEmoji,
      options: body.options,
    });
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  let resetAction = null;
  let resetActionWarning = '';
  try {
    resetAction = await ensureRoleMenuResetAction(context.actions, guild, saved);
  } catch (error) {
    resetActionWarning = error.message;
    console.warn('[role-menus] Could not create the remove-all action:', error.message);
  }
  sendJson(res, 200, {
    roleMenus: roleMenusPayload(context, guild),
    roleMenu: roleMenuPayload(guild, saved),
    resetAction: resetAction ? { id: resetAction.id, name: resetAction.name } : null,
    resetActionWarning,
    maxRoleMenus: MAX_ROLE_MENUS,
  });
}

/**
 * DELETE /api/guilds/:guildId/role-menus/:menuId
 * Requires the "role-selection" dashboard area.
 */
export async function deleteRoleMenu(context, req, res, session, params) {
  const roleMenuMatch = params;

  const guildId = decodeURIComponent(roleMenuMatch[1]);
  const guild = requireGuild(context, session, guildId);
  const menuId = decodeURIComponent(roleMenuMatch[2]);
  const removed = await context.roleMenus?.remove?.(guild.id, menuId);
  if (!removed) throw new HttpError(404, ROLE_MENU_NOT_FOUND);

  // The menu row itself, its automatic button and every saved message that
  // referenced it must disappear together. Posted Discord messages cannot be
  // recalled, so their interaction handler answers with an error instead.
  const cleanup = { drafts: 0, actionMessages: 0, scheduled: 0, actions: 0 };
  try {
    const resetAction = context.actions?.findByRoleMenu?.(guild.id, menuId);
    const saved = await context.messages?.removeRoleMenu?.(guild.id, menuId, {
      actionIds: resetAction ? [resetAction.id] : [],
    });
    if (resetAction) await context.actions.remove(resetAction.id);
    if (saved) {
      cleanup.drafts = saved.removedDraftIds.length;
      cleanup.actionMessages = saved.removedTemplateIds.length;
      cleanup.scheduled = saved.removedScheduledIds.length;
      const removedActions = await context.actions?.removeByMessageIds?.(
        saved.removedTemplateIds,
      );
      cleanup.actions = removedActions?.length || 0;
    }
  } catch (error) {
    console.warn(
      '[role-menus] Could not remove every saved reference to the deleted menu:',
      error.message,
    );
  }

  sendJson(res, 200, {
    roleMenus: roleMenusPayload(context, guild),
    maxRoleMenus: MAX_ROLE_MENUS,
    cleanup,
  });
}
