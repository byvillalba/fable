/**
 * Handles buttons, dropdowns and modals that belong to no single feature.
 *
 * This is the first stop of the interaction listener: it checks whether the
 * Team areas are enabled and forwards everything else.
 */

import { AttachmentBuilder, MessageFlags } from 'discord.js';
import { openApplicationModal } from '../lib/applications/index.js';
import { handleHelpComponent } from '../lib/help/index.js';
import { handleWarningsComponent } from '../lib/moderation/index.js';
import { handlePublishingComponent } from '../lib/publishing/index.js';
import { handleSetupComponent } from '../lib/setup/index.js';
import { buildComponents, resolvePartComponents } from '../lib/shared/components.js';
import { buildComponentsV2 } from '../lib/shared/componentsV2.js';
import { containerPayload, messageV2Payload } from '../lib/shared/embedV2.js';
import { dateTimeForGuild } from '../lib/shared/dateFormat.js';
import {
  COMPONENT_REQUIRED,
  NO_ROLES_FROM_MENU,
  ROLE_MENU_UNAVAILABLE,
  TOO_MANY_COMPONENTS,
} from '../lib/shared/messages.js';
import {
  buildRoleMenuRows,
  removeRoleMenuRoles,
  roleMenuResultContainer,
} from '../lib/roleSelection/index.js';
import {
  checkYourDirectMessages,
  fableCouldNotEditTheMessage,
  fableCouldNotSendTheMessage,
  fableCouldNotSendYouADirect,
  nothingToChangeYourRolesAlreadyMatch,
  rolesCanOnlyBeChanged,
  teamFeaturesAreSwitchedOff,
  thatActionIsNoLongerAvailable,
  thatActionIsNotSupported,
  thatActionMessageIsNoLongerAvailable,
  thatChannelIsNoLongerAvailable,
} from './messages.js';

/** Whether the server keeps the Team feature (applications, team, monitoring) on. */
export function teamModulesEnabled(stores, guildId) {
  return stores.settings?.get(guildId)?.modules?.team !== false;
}

/** Answers an interaction that belongs to a switched-off Team feature. */
export async function replyTeamDisabled(interaction) {
  await interaction
    .reply(containerPayload(teamFeaturesAreSwitchedOff, { tone: 'error' }))
    .catch(() => {});
}

function actionBody(message, datetime) {
  const content = String(message?.content ?? '');
  const payload = messageV2Payload({ content, embed: message?.embed, datetime });
  return payload ?? { content: content || undefined };
}

/** Builds the Discord payload for one stored message part. */
function partBody(client, stores, part, guildId) {
  const guild = client.guilds.cache.get(String(guildId ?? ''));
  const roleMenuRows = buildRoleMenuRows(guild, stores.roleMenus, part?.roleMenuIds);

  if (part?.mode === 'components' || Array.isArray(part?.nodes)) {
    const built =
      Array.isArray(part.nodes) && part.nodes.length
        ? buildComponentsV2(part.nodes, stores.actions, { guild, roleMenus: stores.roleMenus })
        : { components: [], files: [] };
    if (!built.components.length && !roleMenuRows.length) {
      throw new Error(COMPONENT_REQUIRED);
    }
    if (built.components.length + roleMenuRows.length > 10) {
      throw new Error(TOO_MANY_COMPONENTS);
    }
    return {
      flags: MessageFlags.IsComponentsV2,
      components: [...built.components, ...roleMenuRows],
      files: built.files.map((file) => new AttachmentBuilder(file.buffer, { name: file.name })),
    };
  }

  const content = String(part?.content ?? '');
  const resolved = resolvePartComponents(part, stores.actions);
  const rows = buildComponents(resolved);
  const payload = messageV2Payload({
    content,
    embed: part?.embed,
    rows,
    extraContainers: roleMenuRows,
    datetime: dateTimeForGuild(guild),
  });
  if (payload) return payload;
  return rows.length
    ? { content: content || undefined, components: rows }
    : { content: content || undefined };
}

/** Resolves an action's reusable message, falling back to legacy inline text. */
function actionPayload(client, stores, action, guild) {
  if (!action.messageId) return actionBody(action.message, dateTimeForGuild(guild));
  const template = stores.messages.getTemplate(action.messageId);
  if (!template) return null;
  try {
    return partBody(client, stores, template.part, template.guildId);
  } catch (error) {
    console.warn(`[components] Could not build action message ${action.messageId}:`, error.message);
    return null;
  }
}

/** Removes every role offered by one role menu and builds its private answer. */
async function runRoleMenuResetAction(stores, interaction, action) {
  const payload = (result) => ({
    components: [roleMenuResultContainer(result)],
    flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
  });

  if (!interaction.inGuild()) {
    return payload({ failed: [rolesCanOnlyBeChanged] });
  }

  const menu = stores.roleMenus.get(action.roleMenuId);
  if (!menu || menu.guildId !== String(interaction.guildId ?? '')) {
    return payload({ failed: [ROLE_MENU_UNAVAILABLE] });
  }

  const result = await removeRoleMenuRoles({
    guild: interaction.guild,
    member: interaction.member,
    menu,
  });
  return payload({
    removed: result.removed,
    failed: result.failed.map((name) => `"${name}" could not be removed.`),
    empty: NO_ROLES_FROM_MENU,
  });
}

/** Adds or removes the configured roles and returns a short summary. */
async function runRolesAction(interaction, action) {
  if (!interaction.inGuild()) {
    return { content: rolesCanOnlyBeChanged, tone: 'error' };
  }

  const member = interaction.member;
  const guild = interaction.guild;
  const changes = [];
  const failed = [];

  for (const roleId of action.roles) {
    const role = guild.roles.cache.get(roleId);
    if (!role) continue;

    const hasRole = member.roles.cache.has(roleId);
    const add = action.mode === 'add' || (action.mode === 'toggle' && !hasRole);

    try {
      if (add && !hasRole) {
        await member.roles.add(role, 'Button action');
        changes.push(`Added **${role.name}**`);
      } else if (!add && hasRole) {
        await member.roles.remove(role, 'Button action');
        changes.push(`Removed **${role.name}**`);
      }
    } catch (error) {
      console.warn(`[components] Could not change the role ${role.name}:`, error.message);
      failed.push(role.name);
    }
  }

  if (!changes.length && !failed.length) {
    return { content: nothingToChangeYourRolesAlreadyMatch, tone: 'info' };
  }

  const lines = [];
  if (changes.length) lines.push(changes.join('\n'));
  if (failed.length) lines.push(`Could not update: ${failed.join(', ')}`);
  return { content: lines.join('\n'), tone: failed.length ? 'warning' : 'success' };
}

/** Answers a button or select menu that belongs to a saved action. */
export async function handleComponent(interaction, client, stores) {
  // The publishing panel owns its dropdown, modals and preview buttons.
  if (await handlePublishingComponent(interaction, { client, stores })) return;
  // The /setup panels own their buttons and dropdowns; anything else falls
  // through to the stored actions below.
  if (await handleSetupComponent(interaction, stores)) return;
  // The /help panels only own their two switch buttons.
  if (await handleHelpComponent(interaction, stores)) return;
  // The delete buttons of the /warnings answer.
  if (await handleWarningsComponent(interaction, client)) return;

  let actionId = '';
  let ephemeral = false;

  if (interaction.isButton()) {
    const [prefix, id, flag] = interaction.customId.split(':');
    if (prefix !== 'act') return;
    actionId = id;
    ephemeral = flag === '1';
  } else if (interaction.isStringSelectMenu()) {
    const [id, flag] = String(interaction.values?.[0] ?? '').split('|');
    actionId = id;
    ephemeral = flag === '1';
  } else {
    return;
  }

  const action = stores.actions.get(actionId);
  if (!action) {
    await interaction
      .reply(containerPayload(thatActionIsNoLongerAvailable, { tone: 'error' }))
      .catch(() => {});
    return;
  }

  if (action.type === 'application') {
    if (!teamModulesEnabled(stores, interaction.guildId)) {
      await replyTeamDisabled(interaction);
      return;
    }
    if (interaction.guildId) stores.stats?.addActionRun(interaction.guildId);
    await openApplicationModal(interaction, action, {
      client,
      applications: stores.applications,
      actions: stores.actions,
      teamMonitoring: stores.teamMonitoring,
    });
    return;
  }

  if (action.type === 'role-reset') {
    if (interaction.guildId) stores.stats?.addActionRun(interaction.guildId);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await interaction.editReply(await runRoleMenuResetAction(stores, interaction, action));
    return;
  }

  const body = actionPayload(client, stores, action, interaction.guild);
  if (!body) {
    await interaction
      .reply(containerPayload(thatActionMessageIsNoLongerAvailable, { tone: 'error' }))
      .catch(() => {});
    return;
  }

  if (interaction.guildId) stores.stats?.addActionRun(interaction.guildId);

  if (action.type === 'message') {
    await interaction.reply({
      ...body,
      flags: (body.flags | (ephemeral ? MessageFlags.Ephemeral : 0)) || undefined,
    });
    return;
  }

  // The message that carries the button is replaced for everyone.
  if (action.type === 'edit') {
    try {
      await interaction.update(body);
    } catch (error) {
      console.warn('[components] Could not edit the message:', error.message);
      await interaction
        .reply(containerPayload(fableCouldNotEditTheMessage, { tone: 'error' }))
        .catch(() => {});
    }
    return;
  }

  // The other types can take longer than the three second window.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (action.type === 'dm') {
    try {
      await interaction.user.send(body);
      await interaction.editReply(
        containerPayload(checkYourDirectMessages, { tone: 'success' }),
      );
    } catch {
      await interaction.editReply(
        containerPayload(
          fableCouldNotSendYouADirect,
          { tone: 'error' },
        ),
      );
    }
    return;
  }

  if (action.type === 'channel') {
    const channel = await interaction.client.channels.fetch(action.channelId).catch(() => null);
    if (!channel || typeof channel.send !== 'function') {
      await interaction.editReply(
        containerPayload(thatChannelIsNoLongerAvailable, { tone: 'error' }),
      );
      return;
    }

    try {
      await channel.send(body);
      await interaction.editReply(
        containerPayload(`Message sent to <#${channel.id}>.`, { tone: 'success' }),
      );
    } catch (error) {
      console.warn('[components] Could not send the channel message:', error.message);
      await interaction.editReply(
        containerPayload(fableCouldNotSendTheMessage, { tone: 'error' }),
      );
    }
    return;
  }

  if (action.type === 'roles') {
    const result = await runRolesAction(interaction, action);
    await interaction.editReply(containerPayload(result.content, { tone: result.tone }));
    return;
  }

  await interaction.editReply(
    containerPayload(thatActionIsNotSupported, { tone: 'error' }),
  );
}
