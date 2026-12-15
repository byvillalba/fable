/**
 * Builds the public command catalog from the slash command definitions.
 *
 * Descriptions come from content/commands.json. Options and permissions come
 * from the command builders, so they cannot drift from the bot.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { PermissionsBitField } from 'discord.js';
import { loadCommands } from './commands.js';

function permissionLabel(value) {
  if (!value) return undefined;

  const names = new PermissionsBitField(BigInt(value)).toArray();
  if (!names.length) return undefined;

  return names
    .map((name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2'))
    .join(', ');
}

function optionNames(options = []) {
  return options
    .filter((option) => option.type !== 1 && option.type !== 2)
    .map((option) => option.name);
}

function leavesOf(command) {
  const json = command.data.toJSON();
  const subcommands = (json.options ?? []).filter((option) => option.type === 1);

  if (!subcommands.length) {
    return [
      {
        name: `/${json.name}`,
        options: optionNames(json.options),
        permission: permissionLabel(json.default_member_permissions),
        fallback: json.description,
      },
    ];
  }

  return subcommands.map((subcommand) => ({
    name: `/${json.name} ${subcommand.name}`,
    options: optionNames(subcommand.options),
    permission: permissionLabel(
      subcommand.default_member_permissions ?? json.default_member_permissions,
    ),
    fallback: subcommand.description,
  }));
}

export async function buildCatalog({ commands, content }) {
  const groups = content.groups.map((group) => ({
    id: group.id,
    title: group.title,
    blurb: group.blurb,
    commands: [],
  }));
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const described = new Map(content.commands.map((entry) => [entry.name, entry]));
  const leaves = new Map();

  for (const command of commands.values()) {
    for (const leaf of leavesOf(command)) leaves.set(leaf.name, leaf);
  }

  const missing = [...leaves.keys()].filter((name) => !described.has(name));
  const stale = [];

  for (const entry of content.commands) {
    const group = groupById.get(entry.group);
    if (!group) throw new Error(`Unknown command group "${entry.group}" for ${entry.name}`);

    const leaf = leaves.get(entry.name);
    if (!leaf) {
      stale.push(entry.name);
      continue;
    }

    group.commands.push({
      name: entry.name,
      summary: entry.summary ?? leaf.fallback,
      ...(leaf.options.length ? { options: leaf.options } : {}),
      ...(leaf.permission ? { permission: leaf.permission } : {}),
      ...(entry.note ? { note: entry.note } : {}),
    });
  }

  return { groups: groups.filter((group) => group.commands.length > 0), missing, stale };
}

export async function readCatalogContent(contentPath) {
  return JSON.parse(await readFile(contentPath, 'utf8'));
}

export async function writeCommandCatalog({ commandsDir, contentPath, outputPath }) {
  const [commands, content] = await Promise.all([
    loadCommands(commandsDir),
    readCatalogContent(contentPath),
  ]);
  const result = await buildCatalog({ commands, content });
  const count = result.groups.reduce((total, group) => total + group.commands.length, 0);

  await writeFile(outputPath, `${JSON.stringify(result.groups, null, 2)}\n`);
  return { ...result, count };
}
