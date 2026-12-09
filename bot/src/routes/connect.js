/**
 * Deployment trust: identity, registration and connection status.
 *
 * The identity route is public; the register call is the hub handshake, not a
 * dashboard action.
 */

import { HttpError } from '../http/errors.js';
import { readJsonBody, sendJson } from '../http/respond.js';
import { requireDashboardSession } from '../http/session.js';
import { getConnectTrust } from '../lib/core/connectTrust.js';
import {
  thisInstallationIsStillStarting,
  thisInstallationIsStillStartingTryAgain,
} from './replies.js';

/**
 * Deployment trust: Fable Connect connects this installation once, then the
 * installation talks to the hub with signed requests.
 */

/**
 * GET /api/connect/identity
 * Open to everyone who may open that server.
 */
export async function getIdentity(context, req, res, session, params) {
  const trust = getConnectTrust();
  sendJson(res, 200, {
    connect: 'fable',
    name: 'Fable',
    botIds: ['fable'],
    registered: Boolean(trust?.registered),
    deploymentId: trust?.deploymentId || null,
    connectUrl: trust?.connectUrl || null,
    // Reconnects never need the deployment secret again; the hub proves the
    // exchange with a signed nonce instead of sending the key back.
    reconnectProof: true,
  });
}

/**
 * POST /api/connect/register
 * Open to everyone who may open that server.
 */
export async function registerInstallation(context, req, res, session, params) {
  const trust = getConnectTrust();
  if (!trust) throw new HttpError(503, thisInstallationIsStillStartingTryAgain);
  const body = await readJsonBody(req);
  const result = await trust.register({
    connectUrl: body.connectUrl,
    deploymentId: body.deploymentId,
    secret: body.secret,
    nonce: body.nonce,
    proof: {
      timestamp: req.headers['x-fable-reconnect-timestamp'],
      signature: req.headers['x-fable-reconnect-proof'],
    },
    setupCode: body.setupCode,
  });
  sendJson(res, 200, { ok: true, ...result });
}

/**
 * GET /api/connect/status
 * Open to everyone who may open that server.
 */
export async function getConnectStatus(context, req, res, session, params) {
  session = await requireDashboardSession(req, context);
  const trust = getConnectTrust();
  if (!trust) throw new HttpError(503, thisInstallationIsStillStarting);
  // The deployment id and connection state are operator data, not server data.
  if (session.fableConnect && session.user) {
    const owners = context.botOwners?.list?.() ?? [];
    const isOperator = owners.includes(session.user.id);
    if (!isOperator) {
      sendJson(res, 200, { registered: trust.registered, locked: trust.status().locked });
      return;
    }
  }
  sendJson(res, 200, { status: trust.status() });
}
