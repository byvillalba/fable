/**
 * Creates the Discord client and the intents Fable needs.
 *
 * The intents are privileged (members, message content). Without them enabled
 * in the Discord Developer Portal the login fails.
 */

import { Client, Collection, GatewayIntentBits } from 'discord.js';

/**
 * The Discord client and its privileged intents.
 *
 * Every intent here has a reason; removing one silently disables a feature:
 *   Guilds            slash commands and the dashboard
 *   GuildMembers      greeting new members (also enable "Server Members
 *                     Intent" in the Developer Portal)
 *   GuildMessages     message events
 *   GuildVoiceStates  temporary voice channels and the join-to-create hub
 *   MessageContent    cross-channel duplicate detection (privileged, must be
 *                     enabled in the Developer Portal too)
 *   GuildInvites      keeps the invite use counts current
 *   GuildModeration   audit-log events, so Fable can attribute native bans,
 *                     kicks, deletions and admin changes to a team member
 */
export function createClient() {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildInvites,
      GatewayIntentBits.GuildModeration,
    ],
  });

  /** @type {Collection<string, {data: import('discord.js').SlashCommandBuilder, execute: Function}>} */
  client.commands = new Collection();

  return client;
}
