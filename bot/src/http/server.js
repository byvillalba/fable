/**
 * The HTTP server: CORS, static files, routing, errors.
 *
 * Every request reaches routes/index.js through here. No handler writes to the
 * response itself.
 */

import { NOT_FOUND } from '../lib/shared/messages.js';

import { createServer } from 'node:http';
import { handleRequest } from '../routes/index.js';
import { getConnectTrust } from '../lib/core/connectTrust.js';
import { HttpError } from './errors.js';
import { sendJson } from './respond.js';
import { serveStatic } from './static.js';
import { internalServerError } from './messages.js';

/**
 * Origins that may call this API from a browser. The registered Fable Connect
 * origin is always included; `DASHBOARD_URLS` adds another dashboard host.
 * Same-origin requests (a dashboard served by this bot) are always allowed.
 */
function isAllowedOrigin(context, req, origin) {
  if (!origin) return false;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.host === req.headers.host) return true;

  const allowed = new Set(context.config.dashboard.origins ?? []);
  const trust = getConnectTrust();
  if (trust?.connectUrl) {
    try {
      allowed.add(new URL(trust.connectUrl).origin);
    } catch {
      // A broken registration URL simply adds no origin.
    }
  }
  return allowed.has(parsed.origin);
}

/**
 * Maps a request path onto the API namespace.
 *
 * The public prefix (for example `/v1/fable`) answers the same routes as
 * `/api`, so a gateway needs no rewriting. Callers may also spell the `/api`
 * segment behind the prefix (`/v1/fable/api/health`); that stays as it is
 * instead of turning into `/api/api/health`.
 */
export function resolveApiPath(pathname, prefix) {
  if (!prefix) return pathname;
  if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return pathname;
  const rest = pathname.slice(prefix.length) || '/';
  if (rest === '/api' || rest.startsWith('/api/')) return rest;
  return `/api${rest}`;
}

/**
 * Creates the HTTP server that exposes the dashboard API and serves the
 * dashboard files. The dashboard itself talks to the API via fetch, so the
 * same frontend works locally and against a remote bot.
 */
export function createApiServer(context) {
  return createServer(async (req, res) => {
    const origin = req.headers.origin;
    const originAllowed = isAllowedOrigin(context, req, origin);

    // Never answer with `*`: only the configured dashboards may read responses
    // from a browser, and the session header stays explicit.
    if (originAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');

    if (req.method === 'OPTIONS') {
      if (origin && !originAllowed) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const url = new URL(req.url, 'http://localhost');

      const prefixed = resolveApiPath(url.pathname, context.config.dashboard.prefix);
      if (prefixed !== url.pathname) {
        url.pathname = prefixed;
        req.url = `${url.pathname}${url.search}`;
      }

      if (url.pathname.startsWith('/api/')) {
        res.setHeader('Cache-Control', 'no-store');
        await handleRequest(req, res, context);
      } else if (context.config.dashboard.dir) {
        // Optional static hosting for a prebuilt dashboard; the bot itself does not ship one.
        await serveStatic(req, res, context.config.dashboard.dir);
      } else {
        throw new HttpError(404, NOT_FOUND);
      }
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = error instanceof HttpError ? error.status : Number(error?.status) || 500;
      if (status >= 500) console.error('[dashboard-api]', error);
      sendJson(res, status, { error: status >= 500 ? internalServerError : error.message });
    }
  });
}
