/**
 * Registers the slash commands with Discord (npm run deploy).
 *
 * Run it after changing a command name, its options or its permissions.
 * npm start only loads the definitions; it never registers them.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REST, Routes } from 'discord.js';
import { loadConfig } from './config.js';
import { loadCommands } from './lib/core/commands.js';
import { writeCommandCatalog } from './lib/core/catalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const config = loadConfig();
  const commands = await loadCommands(path.join(__dirname, 'commands'));
  const body = [...commands.values()].map((command) => command.data.toJSON());

  if (body.length === 0) {
    console.warn('No commands found – nothing was registered.');
    return;
  }

  const rest = new REST().setToken(config.token);
  const guildIds = config.guildIds ?? (config.guildId ? [config.guildId] : []);
  const targets = guildIds.length ? guildIds : [null];

  let failed = false;
  for (const guildId of targets) {
    const label = guildId ? `guild ${guildId}` : 'globally';
    const route = guildId
      ? Routes.applicationGuildCommands(config.clientId, guildId)
      : Routes.applicationCommands(config.clientId);

    console.log(`Registering ${body.length} command(s) ${label} …`);

    try {
      const data = await rest.put(route, { body });
      console.log(
        `✅ ${data.length} command(s) registered ${label}: ${data.map((c) => `/${c.name}`).join(', ')}`,
      );
    } catch (error) {
      failed = true;
      console.error(`❌ Registration failed ${label}: ${error.message}`);
    }
  }

  try {
    const catalog = await writeCommandCatalog({
      commandsDir: path.join(__dirname, 'commands'),
      contentPath: path.join(__dirname, '../../content/commands.json'),
      outputPath: path.join(__dirname, '../../content/commands.generated.json'),
    });
    console.log(`Command catalog updated: ${catalog.count} commands.`);
    if (catalog.missing.length) {
      console.warn(`Commands without a description: ${catalog.missing.join(', ')}`);
    }
    if (catalog.stale.length) {
      console.warn(`Descriptions without a command: ${catalog.stale.join(', ')}`);
    }
  } catch (error) {
    console.warn(`Command catalog not updated: ${error.message}`);
  }

  if (!guildIds.length) {
    console.log('ℹ️  Global commands can take up to an hour to show up.');
  }
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error('❌ Registration failed:', error);
  process.exitCode = 1;
});
