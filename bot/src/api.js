/**
 * The dashboard API entry point.
 *
 * The code lives in focused modules, and this file only keeps the names the
 * rest of the bot (and the tests) already import:
 *
 *   `src/http/server.js`       the HTTP server, CORS and error responses
 *   `src/routes/index.js`      the route table and the request dispatcher
 *   `src/routes/*.js`          one file per dashboard area
 *   `src/dto/*.js`             the payloads those routes answer with
 *   `src/messages/compose.js`  building and sending stored messages
 *
 * Start reading in `src/routes/index.js`: it lists every route with the
 * dashboard area it belongs to.
 */
export { createApiServer } from './http/server.js';
export { editMessage, sendMessage } from './messages/compose.js';
export { verifyFableConnectSession } from './http/session.js';
