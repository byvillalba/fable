/**
 * Serves a prebuilt dashboard directory when one is configured.
 *
 * The bot itself ships no dashboard; Fable Connect is served separately.
 */

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from './errors.js';
import {
  forbidden,
  malformedURL,
  methodNotAllowed,
  notFoundIsTheDashboardDirectoryPresent,
} from './messages.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/**
 * Serves a prebuilt dashboard directory. The bot itself does not ship one, so
 * this only runs when `config.dashboard.dir` is set.
 */
export async function serveStatic(req, res, directory) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    throw new HttpError(405, methodNotAllowed);
  }

  const url = new URL(req.url, 'http://localhost');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, malformedURL);
  }

  const root = path.resolve(directory);
  let target = path.resolve(root, `.${pathname}`);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new HttpError(403, forbidden);
  }

  let info = await stat(target).catch(() => null);
  if (info?.isDirectory()) {
    target = path.join(target, 'index.html');
    info = await stat(target).catch(() => null);
  }

  if (!info && path.extname(pathname) === '') {
    target = path.join(root, 'index.html');
    info = await stat(target).catch(() => null);
  }

  if (!info) {
    throw new HttpError(404, notFoundIsTheDashboardDirectoryPresent);
  }

  const data = await readFile(target);
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}
