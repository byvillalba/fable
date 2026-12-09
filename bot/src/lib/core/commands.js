/**
 * Loads every slash command from src/commands/ (including subdirectories).
 */

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Collection } from 'discord.js';

/**
 * Loads every command from a directory (including subdirectories).
 * Each file must export an object with `data` (SlashCommandBuilder) and `execute`.
 *
 * @param {string} dir Absolute path to the command directory
 * @returns {Promise<Collection<string, {data: import('discord.js').SlashCommandBuilder, execute: Function}>>}
 */
export async function loadCommands(dir) {
  const commands = new Collection();
  const entries = await readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      for (const [name, command] of await loadCommands(fullPath)) {
        commands.set(name, command);
      }
      continue;
    }

    if (!entry.name.endsWith('.js')) continue;

    const module = await import(pathToFileURL(fullPath).href);
    const command = module.default;

    if (!command?.data || typeof command.execute !== 'function') {
      console.warn(`[commands] Skipped ${entry.name}: missing "data" or "execute".`);
      continue;
    }

    commands.set(command.data.name, command);
  }

  return commands;
}
