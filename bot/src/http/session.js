/**
 * Session resolution and the per-request dashboard access map.
 *
 * Builds session.dashboardGuilds once; gate.js and the handlers read it.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { PermissionsBitField } from 'discord.js';
import { MODULE_IDS, evaluateAccess, normalizeAccess } from '../lib/core/dashboardAccess.js';
import { getConnectTrust } from '../lib/core/connectTrust.js';
import { HttpError } from './errors.js';
import { SIGN_IN_REQUIRED } from '../lib/shared/messages.js';
import {
  connectThisBotToFableConnect,
  thisDashboardIsLocalOnlySetDASHBOARD,
  thisSessionIsOnlyValidForOne,
} from './messages.js';

function isLoopbackHost(value) {
  try {
    const hostname = new URL(`http://${String(value ?? '')}`).hostname;
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(hostname);
  } catch {
    return false;
  }
}

/** Only a request that arrived locally may use the no-token developer mode. */
function isLocalRequest(req) {
  const address = req?.socket?.remoteAddress ?? '';
  const localAddress =
    address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
  return localAddress && isLoopbackHost(req?.headers?.host);
}

function isAuthorized(req, token) {
  if (!token) return true;

  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) return false;
  const provided = header.slice('Bearer '.length).trim();

  const expectedHash = createHash('sha256').update(token).digest();
  const providedHash = createHash('sha256').update(provided).digest();
  return timingSafeEqual(expectedHash, providedHash);
}

/**
 * Verifies a session token signed by Fable Connect. The algorithm matches
 * `Fable Connect/server/index.mjs`, so a bot can check the signature when it is
 * configured with the shared secret.
 *
 * The signature is only a second opinion: a connected installation asks the hub
 * through the signed introspection call instead. A bot without the secret still
 * works, and a registered bot never trusts a token on its own.
 */
export function verifyFableConnectSession(token, secret) {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;

  const expected = createHmac('sha256', secret).update(`v1.${parts[1]}`).digest();
  let provided;
  try {
    provided = Buffer.from(parts[2], 'base64url');
  } catch {
    return null;
  }
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload.sub !== 'string') return null;
  // An unbounded token would outlive its revocation. Every token from the hub
  // and every bot token carries a numeric expiry.
  const expiresAt = Number(payload.exp) * 1000;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
  return payload;
}

function sessionFromClaims(claims) {
  return {
    fableConnect: true,
    user: {
      id: claims.sub,
      username: claims.username,
      globalName: claims.globalName ?? null,
      avatarUrl: claims.avatarUrl ?? null,
    },
    guilds: Array.isArray(claims.guilds) ? claims.guilds.map(String) : [],
    guildDetails: Array.isArray(claims.guildDetails)
      ? claims.guildDetails
          .filter((guild) => guild && typeof guild.id === 'string')
          .map((guild) => ({
            id: String(guild.id),
            name: typeof guild.name === 'string' ? guild.name : 'Server',
            iconUrl: typeof guild.iconUrl === 'string' ? guild.iconUrl : null,
          }))
      : [],
  };
}

/**
 * Standalone mode, for a bot that is not connected to Fable Connect yet: the
 * shared session secret or the legacy dashboard token. A registered
 * installation never comes here.
 */
function readLocalSession(req, context) {
  const header = req.headers.authorization ?? '';
  const raw = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const secret = context.config.dashboard.sessionSecret;

  if (secret && raw) {
    const claims = verifyFableConnectSession(raw, secret);
    if (claims) {
      // A token minted for exactly one installation must never open a
      // different installation, even in local mode with the shared secret.
      if (claims.aud) {
        throw new HttpError(401, thisSessionIsOnlyValidForOne);
      }
      // Shared-secret sessions are for local development only. A normal hub
      // token copied from another browser must not open an unregistered bot.
      if (!isLocalRequest(req)) {
        throw new HttpError(
          401,
          connectThisBotToFableConnect,
        );
      }
      return { ...sessionFromClaims(claims), viaHub: false };
    }
  }

  // Legacy mode: with no Fable Connect secret the API stays open on localhost, or
  // accepts DASHBOARD_TOKEN. With Fable Connect secret, only a valid session or the
  // explicitly configured legacy token is accepted.
  const legacyToken = context.config.dashboard.token;
  if ((!secret || legacyToken) && isAuthorized(req, legacyToken)) {
    // A bot that was exposed publicly without a session secret must not become
    // an open admin panel. Developer mode is loopback-only.
    if (!secret && !legacyToken && !isLocalRequest(req)) {
      throw new HttpError(
        401,
        thisDashboardIsLocalOnlySetDASHBOARD,
      );
    }
    return { fableConnect: false, user: null, guilds: null };
  }

  throw new HttpError(401, SIGN_IN_REQUIRED);
}

/**
 * A connected installation asks Fable Connect for every request. The hub names
 * the user and the servers; the bot adds Discord's member data and its own
 * per-server rules. When the hub cannot answer, the request is refused.
 */
async function readDashboardSession(req, context) {
  const trust = getConnectTrust();
  if (trust?.registered) {
    const decision = await trust.authorizeRequest(req);
    return {
      fableConnect: true,
      // A registered bot speaks to the hub on every request and must re-check
      // Discord membership, not just trust the short-lived token claim.
      viaHub: true,
      user: decision.user,
      guilds: Array.isArray(decision.guilds) ? decision.guilds.map(String) : [],
      guildDetails: Array.isArray(decision.guildDetails)
        ? decision.guildDetails
            .filter((guild) => guild && typeof guild.id === 'string')
            .map((guild) => ({
              id: String(guild.id),
              name: typeof guild.name === 'string' ? guild.name : 'Server',
              iconUrl: typeof guild.iconUrl === 'string' ? guild.iconUrl : null,
            }))
        : [],
    };
  }

  return readLocalSession(req, context);
}

/** The member behind a user id, from the cache when possible. */
export async function findMember(guild, userId) {
  if (!guild.members?.cache || typeof guild.members.fetch !== 'function') return null;
  const cached = guild.members.cache.get(String(userId));
  if (cached) return cached;
  try {
    return await guild.members.fetch({ user: String(userId), force: false });
  } catch {
    return null;
  }
}

function managesGuild(member) {
  return Boolean(
    member?.permissions?.has(PermissionsBitField.Flags.ManageGuild) ||
      member?.permissions?.has(PermissionsBitField.Flags.Administrator),
  );
}

/**
 * Discord roles for one member, cached briefly per guild. The dashboard touches
 * this for every server a user claims, and the gateway cache is not always warm.
 * A WeakMap keeps each guild's entries separate, so a replaced guild object
 * never reuses stale permissions.
 */
const memberAccessCache = new WeakMap();
const MEMBER_ACCESS_TTL_MS = 60 * 1000;

async function memberRoles(guild, userId) {
  let cache = memberAccessCache.get(guild);
  if (!cache) {
    cache = new Map();
    memberAccessCache.set(guild, cache);
  }
  const cached = cache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const member = await findMember(guild, userId);
  const entry = {
    // Test doubles and a temporary Discord outage can return no permission
    // object. Mark that separately from a real member who simply lacks the
    // permission, so the caller can fall back to the short-lived hub claim.
    known: Boolean(member && typeof member.permissions?.has === 'function'),
    manages: managesGuild(member),
    roleIds: member?.roles?.cache ? [...member.roles.cache.keys()] : [],
    expiresAt: Date.now() + MEMBER_ACCESS_TTL_MS,
  };
  if (cache.size > 5000) cache.clear();
  cache.set(userId, entry);
  return entry;
}

/**
 * Resolves, once per request, which servers the signed-in user may open and
 * which dashboard areas they receive. Keeping the result on the session makes
 * every later route check synchronous.
 *
 * The hub's answer (or, in standalone mode, the signed token) names the servers
 * the account may manage. Discord member data is only loaded when a server has
 * explicit rules, because those rules are decided by role.
 */
async function attachDashboardAccess(context, session) {
  if (!session.fableConnect || !session.user) {
    session.dashboardGuilds = null;
    return session;
  }

  const userId = session.user.id;
  const sessionGuilds = new Set(session.guilds ?? []);
  const guilds = new Map();

  for (const guild of context.client.guilds.cache.values()) {
    const access = normalizeAccess(context.settings?.get?.(guild.id)?.access);
    const rules = access.roles.length > 0 || access.users.length > 0;
    // Rules need the member's roles. Without rules the hub token is only a
    // 15-minute hint; read the member too, so a demotion or kick takes effect
    // on the next dashboard request instead of when the token expires.
    const member =
      rules || sessionGuilds.has(guild.id) ? await memberRoles(guild, userId) : null;
    const decided = evaluateAccess({
      access,
      userId,
      roleIds: member?.roleIds ?? [],
      isGuildOwner: guild.ownerId === userId,
    });

    if (decided.allowed) {
      guilds.set(guild.id, decided);
      continue;
    }

    // Without rules Discord's Manage Server decides. The hub's claimed list is
    // only a hint; a fresh Discord member must still confirm the permission.
    // If Discord cannot answer at all (a short outage), the signed, 15-minute
    // hub claim is the fallback; a member who is known but lacks the permission
    // is always refused.
    const strict = session.viaHub === true;
    if (
      decided.source === 'manage-server' &&
      (member?.manages || (!strict && sessionGuilds.has(guild.id)))
    ) {
      guilds.set(guild.id, {
        allowed: true,
        modules: [...MODULE_IDS],
        source: 'manage-server',
      });
    }
  }

  session.dashboardGuilds = guilds;
  return session;
}

export async function requireDashboardSession(req, context) {
  const session = await readDashboardSession(req, context);
  return attachDashboardAccess(context, session);
}
