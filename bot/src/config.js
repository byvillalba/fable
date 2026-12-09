/**
 * Loads and validates .env.
 *
 * Every setting is read once at boot. A missing or invalid value stops the
 * process with a message that names the variable.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Reads a required environment variable. */
function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing environment variable "${name}". Copy .env.example to .env and fill in the value.`,
    );
  }
  return value;
}

/** Reads an optional port number. */
function optionalPort(name, fallback) {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const port = Number.parseInt(raw, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Environment variable "${name}" must be a port between 1 and 65535.`);
  }
  return port;
}

/** Parses optional comma separated guild IDs used for command registration. */
function parseGuildIds(value) {
  const ids = String(value ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  for (const id of ids) {
    if (!/^\d{5,25}$/.test(id)) {
      throw new Error(`DISCORD_GUILD_ID contains an invalid guild ID: "${id}".`);
    }
  }
  return [...new Set(ids)];
}

/**
 * Reads the optional public mount point of the API, for example `/v1/fable`.
 * `/api` keeps working either way, so the same build answers a direct
 * connection and the API gateway that sits in front of it.
 */
function parseApiPrefix(value) {
  const raw = String(value ?? '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  if (!/^\/[A-Za-z0-9/_-]+$/.test(raw)) {
    throw new Error('Environment variable "API_PREFIX" must be a path such as /v1/fable.');
  }
  return raw;
}

/**
 * Loads the configuration from .env.
 * Called lazily so missing values produce a clean message instead of a stack trace.
 */
export function loadConfig() {
  const guildIds = parseGuildIds(process.env.DISCORD_GUILD_ID);
  return {
    token: requireEnv('DISCORD_TOKEN'),
    clientId: requireEnv('DISCORD_CLIENT_ID'),
    // Optional extra Discord IDs that may open the admin dashboard. The owner
    // of the Discord application always has access, this is only a fallback.
    owners: (process.env.BOT_OWNER_ID ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => /^\d{5,25}$/.test(id)),
    guildId: guildIds[0] ?? null,
    guildIds,
    dashboard: {
      host: process.env.DASHBOARD_HOST?.trim() || '127.0.0.1',
      port: optionalPort('DASHBOARD_PORT', 3000),
      token: process.env.DASHBOARD_TOKEN?.trim() || null,
      sessionSecret: process.env.DASHBOARD_SESSION_SECRET?.trim() || null,
      // Browser origins that may call this API. The registered Fable Connect
      // origin is always allowed; this list adds a dashboard on another host.
      origins: (process.env.DASHBOARD_URLS ?? '')
        .split(',')
        .map((value) => value.trim().replace(/\/+$/, ''))
        .filter(Boolean),
      // The dashboard is hosted separately (Fable Connect); the bot only serves its API.
      dir: process.env.DASHBOARD_DIR?.trim() || null,
      // Extra public path the same routes answer on, for example `/v1/fable`.
      prefix: parseApiPrefix(process.env.API_PREFIX),
    },
  };
}
