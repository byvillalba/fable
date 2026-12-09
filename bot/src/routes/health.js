/**
 * GET /api/health - public readiness of the bot and the API.
 *
 * Reports ready, version and the Fable Connect state; it never exposes data.
 */

import { sendJson } from '../http/respond.js';
import { getConnectTrust } from '../lib/core/connectTrust.js';

/**
 * GET /api/health
 * Open to everyone who may open that server.
 */
export async function getHealth(context, req, res, session, params) {
  const trust = getConnectTrust();
  sendJson(res, 200, {
    ok: true,
    ready: context.client.isReady(),
    version: context.version,
    connect: {
      registered: Boolean(trust?.registered),
      policyFresh: trust ? !trust.policyExpired() : false,
    },
  });
}
