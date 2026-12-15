/**
 * Fable's boot sequence: config, database, stores, API, Discord, jobs.
 *
 * Everything else lives in src/bot/ (Discord side), src/routes/ (dashboard API)
 * and src/http/ (access checks). Keep this file a wiring list, not logic.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createApiServer } from './api.js';
import { createClient } from './bot/client.js';
import { registerEvents } from './bot/events/index.js';
import { runJoinRoleRecheckNow } from './bot/joinRoles.js';
import { stopJobs } from './bot/jobs.js';
import { createStores } from './bot/stores.js';
import { loadCommands } from './lib/core/commands.js';
import { initConnectTrust } from './lib/core/connectTrust.js';
import { displayVersion } from './lib/core/version.js';
import { closeDatabase, openDatabase } from './lib/core/database.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

const client = createClient();

let db = null;
let apiServer = null;
let stores = null;

function isLoopbackHost(host) {
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
}

async function main() {
  const config = loadConfig();

  // One trust client per process: the API routes and the gateway handlers must
  // see the same deployment identity.
  await initConnectTrust({ client, botId: 'fable' }).load();

  client.commands = await loadCommands(path.join(__dirname, 'commands'));

  db = await openDatabase(path.join(__dirname, '..', 'data'));
  stores = await createStores({ client, db });

  apiServer = createApiServer({
    client,
    config,
    presence: stores.presence,
    welcome: stores.welcome,
    invites: stores.invites,
    inviteStats: stores.inviteStats,
    inviteTracker: stores.inviteTracker,
    actions: stores.actions,
    settings: stores.settings,
    botOwners: stores.botOwners,
    messages: stores.messages,
    roleMenus: stores.roleMenus,
    retention: stores.retention,
    moderation: stores.moderation,
    security: stores.security,
    securityEnforcer: stores.securityEnforcer,
    voiceChannels: stores.voiceChannels,
    voiceChannelManager: stores.voiceChannelManager,
    dynamicSlowMode: stores.dynamicSlowMode,
    dynamicSlowModeManager: stores.dynamicSlowModeManager,
    autoDelete: stores.autoDelete,
    autoDeleteManager: stores.autoDeleteManager,
    stickyMessages: stores.stickyMessages,
    stickyMessageManager: stores.stickyMessageManager,
    canvas: stores.canvas,
    publishing: stores.publishing,
    warnings: stores.warnings,
    joinRoles: stores.joinRoles,
    stats: stores.stats,
    applications: stores.applications,
    team: stores.team,
    teamMonitoring: stores.teamMonitoring,
    runJoinRoleRecheck: (guild) => runJoinRoleRecheckNow(client, stores, guild),
    version: displayVersion({ baseVersion: packageJson.version }),
  });

  registerEvents(client, stores);

  // Start the API server before logging in so a busy port fails fast instead of
  // opening a second Discord connection. The dashboard runs separately.
  await new Promise((resolve, reject) => {
    apiServer.once('error', reject);
    apiServer.listen(config.dashboard.port, config.dashboard.host, () => {
      apiServer.off('error', reject);
      resolve();
    });
  });

  console.log(`🌐 API: http://${config.dashboard.host}:${config.dashboard.port}`);
  if (
    !config.dashboard.token &&
    !config.dashboard.sessionSecret &&
    !isLoopbackHost(config.dashboard.host)
  ) {
    console.warn(
      '⚠️  No login is configured while the API listens on a public address. ' +
        'Set DASHBOARD_SESSION_SECRET (or DASHBOARD_TOKEN) before exposing it.',
    );
  }

  await client.login(config.token);
}

main().catch((error) => {
  console.error('❌ Bot failed to start:', error.message);
  if (error.code === 'EADDRINUSE') {
    console.error(
      `The API port ${process.env.DASHBOARD_PORT || 3000} is already in use. ` +
        'Stop the other process or set DASHBOARD_PORT to a free port.',
    );
  }
  if (error.code === 4014 || /disallowed intents/i.test(error.message ?? '')) {
    console.error(
      'Enable "Message Content Intent" in the Discord Developer Portal under Bot -> ' +
        'Privileged Gateway Intents, then restart the bot.',
    );
  }
  apiServer?.close();
  client.destroy();
  closeDatabase(db);
  process.exitCode = 1;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log(`\nReceived ${signal} – shutting down Fable.`);
    stopJobs();
    stores?.dynamicSlowModeManager?.stop();
    client.destroy();
    apiServer?.close();
    closeDatabase(db);
    process.exit(0);
  });
}
