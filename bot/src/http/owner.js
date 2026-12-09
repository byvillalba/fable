/**
 * Bot-owner resolution for the admin routes.
 *
 * ownerIds() merges BOT_OWNER_ID, the application owner and the stored
 * co-owners. Only a primary owner may change that list.
 */

import { HttpError } from './errors.js';
import { requireDashboardSession } from './session.js';

import { onlyBotOwner } from '../lib/shared/messages.js';

/* -------------------------------------------------------------------------- */
/* Bot owner                                                                  */
/* -------------------------------------------------------------------------- */

/** The application owner and BOT_OWNER_ID: they own the bot, nobody can remove them. */
export async function primaryOwnerIds(context) {
  const ids = new Set(context.config.owners ?? []);
  const application = context.client.application;

  if (application) {
    if (!application.owner && typeof application.fetch === 'function') {
      await application.fetch().catch(() => {});
    }
    const owner = application.owner;
    if (owner?.members) {
      for (const id of owner.members.keys()) ids.add(id);
    } else if (owner?.id) {
      ids.add(owner.id);
    }
  }

  return ids;
}

/** Primary owners plus the co-owners added from the admin dashboard. */
export async function ownerIds(context) {
  const ids = await primaryOwnerIds(context);
  for (const id of context.botOwners?.list() ?? []) ids.add(id);
  return ids;
}

export async function isOwner(context, userId) {
  if (!userId) return false;
  return (await ownerIds(context)).has(userId);
}

/** Only a primary owner may change the owner list, so nobody escalates. */
export async function isPrimaryOwner(context, userId) {
  if (!userId) return false;
  return (await primaryOwnerIds(context)).has(userId);
}

/** The admin dashboard and bot-wide changes require the bot owner. */
export async function requireOwner(context, req) {
  const session = await requireDashboardSession(req, context);
  // Legacy dashboard tokens and local no-auth mode have no user attached;
  // they already act as an administrator.
  if (!session.user) return session;
  if (!(await isOwner(context, session.user.id))) {
    throw new HttpError(403, onlyBotOwner('open the admin dashboard'));
  }
  return session;
}
