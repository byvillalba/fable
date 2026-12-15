/**
 * GET /api/health - public readiness of the bot and the API.
 *
 * Reports readiness, version, uptime, Discord ping, guild count and the Fable
 * Connect state; it never exposes server data.
 */

import { sendJson } from '../http/respond.js';
import { getConnectTrust } from '../lib/core/connectTrust.js';

/**
 * GET /api/health
 * Open to everyone who may open that server.
 */
export async function getHealth(context, req, res, session, params) {
  const trust = getConnectTrust();
  const ping = Number(context.client.ws?.ping);
  const guilds = Number(context.client.guilds?.cache?.size);

  sendJson(res, 200, {
    ok: true,
    ready: context.client.isReady(),
    version: context.version,
    uptime: Math.round(process.uptime()),
    ping: Number.isFinite(ping) && ping >= 0 ? Math.round(ping) : null,
    guilds: Number.isFinite(guilds) ? guilds : null,
    avatar: context.client.user?.displayAvatarURL?.({ size: 128, extension: 'png' }) ?? null,
    connect: {
      registered: Boolean(trust?.registered),
      policyFresh: trust ? !trust.policyExpired() : false,
    },
  });
}
