/**
 * Sending JSON and reading request bodies.
 */

import { HttpError } from './errors.js';
import {
  requestBodyIsNotValidJSON,
  requestBodyIsTooLarge,
  requestBodyMustBeAJSONObject,
} from './messages.js';

/** A dashboard save can carry a prebuilt message with attachments. */
const MAX_BODY_BYTES = 32 * 1024 * 1024;

/** Writes one JSON response. */
export function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

/** Reads the JSON object body of a request, or {} when the body is empty. */
export function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, requestBodyIsTooLarge));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, requestBodyMustBeAJSONObject));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, requestBodyIsNotValidJSON));
      }
    });

    req.on('error', reject);
  });
}
