/**
 * What the Apply buttons of /setup write.
 *
 * Each function takes the picked values instead of command options, checks the
 * same rules as the dashboard and returns a short English message for the
 * panel. Nothing is written when a check fails.
 */

import { ChannelType, PermissionsBitField } from 'discord.js';
import { MAX_SLOW_MODE_SECONDS, isSlowModeChannel } from '../dynamicSlowMode/index.js';
import { isAutoDeleteChannel } from '../autoDelete/index.js';
import {
  MAX_JOIN_RULES,
  MAX_ROLES_PER_RULE,
  analyzeJoinRoles,
  ruleWaitSeconds,
} from '../joinRoles/index.js';
import { DEFAULT_VOICE_NAME_TEMPLATE } from '../voiceChannels/index.js';
import {
  autoDeleteIsOffNewMessagesStay,
  autoSlowmodeIsOff,
  botMessagesAndTheAnswersToSlash,
  busySlowModeMustBeAtLeast,
  everyMessageThereSoftbansTheAuthor,
  fableDeletesEveryMemberMessageThereRight,
  freeCandyForSpammersIsOff,
  joinRolesAreOffTheSavedRules,
  joinToCreateIs,
  joinToCreateIsOffTheTemporary,
  moderationIsOffNoActionsAreLogged,
  moderationIsOnNoLogChannelIs,
  oneOfThePickedRolesCannotBe,
  pickATextChannelForTheAutomatic,
  pickATextChannelForTheModeration,
  pickAtLeastOneRoleForNew,
  pickTheTextChannelThatFableShould,
  pickTheTextChannelThatShouldAct,
  pickTheVoiceChannelThatMembersShould,
  spamProtectionIs,
  spamProtectionIsOffTheChecksStay,
  temporaryChannelCannotBeTheJoin,
  trapChannelPanelCouldNotBeUpdated,
  warningsAreOffWarnAndWarningsStay,
  warningsAreOnAndNeverExpire,
} from './messages.js';
import { needPermission, needPermissions } from '../shared/messages.js';

/** A failed check: the panel shows `message` and nothing is saved. */
export const failed = (message) => ({ ok: false, message });

/** A successful apply with the text the panel shows. */
export const done = (message) => ({ ok: true, message });

/** True for a text or announcement channel. */
function isTextChannel(channel) {
  return (
    Boolean(channel) &&
    (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)
  );
}

/** Runs the trap-channel sync and returns its warning text, if any. */
async function syncCandyPanel(stores, guild, before) {
  if (!stores.securityEnforcer?.syncCandyPanel) return '';
  try {
    const result = await stores.securityEnforcer.syncCandyPanel(guild, before);
    return result?.ok === false ? String(result.message ?? '') : '';
  } catch (error) {
    console.warn('[setup] Could not update the trap-channel panel:', error.message);
    return trapChannelPanelCouldNotBeUpdated;
  }
}

/** Join roles: one rule slot with up to three roles and a wait time. */
export async function applyJoinRoles(guild, stores, values = {}) {
  const roleIds = Array.isArray(values.roleIds) ? values.roleIds.slice(0, MAX_ROLES_PER_RULE) : [];
  if (!roleIds.length) return failed(pickAtLeastOneRoleForNew);

  const analysis = analyzeJoinRoles(guild, roleIds);
  if (analysis.invalidRoleIds.length) {
    return failed(
      oneOfThePickedRolesCannotBe,
    );
  }

  const current = stores.joinRoles.get(guild.id);
  const rules = [...current.rules];
  const index = Number(values.ruleIndex);
  const existing = Number.isInteger(index) && index >= 0 ? rules[index] : null;

  if (!existing && rules.length >= MAX_JOIN_RULES) {
    return failed(
      `This server already has ${MAX_JOIN_RULES} join-role rules. Pick one of them above to change it.`,
    );
  }

  const rule = {
    // A new rule needs its own id, also when two rules are saved in one second.
    id: existing?.id ?? `setup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    roleIds: analysis.roles.slice(0, MAX_ROLES_PER_RULE).map((role) => role.id),
    waitSeconds: ruleWaitSeconds(values.delaySeconds),
  };
  if (existing) rules[index] = rule;
  else rules.push(rule);

  await stores.joinRoles.update({ guildId: guild.id, enabled: true, rules });

  const names = analysis.roles.map((role) => `**${role.name}**`).join(', ');
  const lines = [
    `Join roles are on. New members get ${names} after ${rule.waitSeconds} seconds.`,
    `This is rule ${rules.indexOf(rule) + 1} of ${MAX_JOIN_RULES}.`,
  ];
  if (analysis.warnings.length) lines.push('', ...analysis.warnings.map((entry) => `⚠️ ${entry}`));
  return done(lines.join('\n'));
}

/** Join roles: switch the module off and keep the saved rules. */
export async function disableJoinRoles(guild, stores) {
  const current = stores.joinRoles.get(guild.id);
  await stores.joinRoles.update({ guildId: guild.id, enabled: false, rules: current.rules });
  return done(joinRolesAreOffTheSavedRules);
}

/** Spam protection: switch the module on. */
export async function enableSecurity(guild, stores) {
  await stores.security.update(guild.id, { enabled: true });
  return done(spamProtectionIs);
}

/** Spam protection: switch the module off and keep the checks. */
export async function disableSecurity(guild, stores) {
  await stores.security.update(guild.id, { enabled: false });
  return done(spamProtectionIsOffTheChecksStay);
}

/** Moderation: the log channel, the warnings and their retention. */
export async function applyModeration(guild, stores, values = {}) {
  const channelId = String(values.channelId ?? '');

  if (channelId) {
    const channel = guild.channels.cache.get(channelId);
    if (!isTextChannel(channel)) {
      return failed(pickATextChannelForTheModeration);
    }
    const permissions = channel.permissionsFor(guild.members.me);
    const missing = [
      PermissionsBitField.Flags.ViewChannel,
      PermissionsBitField.Flags.SendMessages,
    ].filter((flag) => !permissions?.has(flag));
    if (missing.length) {
      return failed(needPermissions('View Channel', 'Send Messages'));
    }
  }

  const warningsEnabled = values.warnings !== false;
  const retention = values.retentionDays === null || values.retentionDays === undefined
    ? null
    : Number(values.retentionDays);

  await stores.moderation.update({
    guildId: guild.id,
    enabled: true,
    channelId,
    warningsEnabled,
    warningRetentionDays: retention,
  });

  const lines = [
    channelId
      ? `Moderation is on. Fable logs actions in <#${channelId}>.`
      : moderationIsOnNoLogChannelIs,
    warningsEnabled
      ? retention
        ? `Warnings are on and expire after ${retention} days.`
        : warningsAreOnAndNeverExpire
      : warningsAreOffWarnAndWarningsStay,
  ];
  return done(lines.join('\n'));
}

/** Moderation: switch the log off and keep the saved settings. */
export async function disableModeration(guild, stores) {
  await stores.moderation.update({ guildId: guild.id, enabled: false });
  return done(moderationIsOffNoActionsAreLogged);
}

/** Free Candy: switch the trap channel on. */
export async function applyCandy(guild, stores, values = {}) {
  const channel = guild.channels.cache.get(String(values.channelId ?? ''));
  if (!isTextChannel(channel)) return failed(pickTheTextChannelThatShouldAct);

  const permissions = channel.permissionsFor(guild.members.me);
  const missing = [
    PermissionsBitField.Flags.ViewChannel,
    PermissionsBitField.Flags.SendMessages,
    PermissionsBitField.Flags.ReadMessageHistory,
  ].filter((flag) => !permissions?.has(flag));
  if (missing.length) {
    return failed(
      needPermissions('View Channel', 'Send Messages', 'Read Message History'),
    );
  }

  const before = stores.security.get(guild.id);
  await stores.security.update(guild.id, { candyEnabled: true, candyChannelId: channel.id });
  const warning = await syncCandyPanel(stores, guild, before);
  return done(
    [
      `Free Candy for Spammers is on in <#${channel.id}>.`,
      everyMessageThereSoftbansTheAuthor,
      warning,
    ]
      .filter(Boolean)
      .join('\n'),
  );
}

/** Free Candy: switch the trap channel off. */
export async function disableCandy(guild, stores) {
  const before = stores.security.get(guild.id);
  await stores.security.update(guild.id, { candyEnabled: false });
  const warning = await syncCandyPanel(stores, guild, before);
  return done([freeCandyForSpammersIsOff, warning].filter(Boolean).join('\n'));
}

/** Voice channels: one join-to-create channel with its category. */
export async function applyVoiceChannels(guild, stores, values = {}) {
  const channel = guild.channels.cache.get(String(values.channelId ?? ''));
  if (!channel || channel.type !== ChannelType.GuildVoice) {
    return failed(pickTheVoiceChannelThatMembersShould);
  }
  if (stores.voiceChannels.getSession?.(channel.id)) {
    return failed(temporaryChannelCannotBeTheJoin);
  }

  const categoryId = String(channel.parentId ?? '');
  if (!categoryId) {
    return failed(`Move <#${channel.id}> into a category first, then try again.`);
  }

  const me = guild.members.me;
  if (!me?.permissions?.has(PermissionsBitField.Flags.ManageChannels)) {
    return failed(needPermission('Manage Channels', 'to create the temporary channels'));
  }

  const current = stores.voiceChannels.get(guild.id);
  await stores.voiceChannels.update(guild.id, {
    enabled: true,
    categoryId,
    triggerChannelId: channel.id,
    nameTemplate: DEFAULT_VOICE_NAME_TEMPLATE,
    maxChannels: current.maxChannels,
  });

  const category = guild.channels.cache.get(categoryId);
  return done(
    [
      joinToCreateIs,
      `Members who join <#${channel.id}> get their own channel in **${category?.name ?? 'that category'}**.`,
      `The name is the default: **${DEFAULT_VOICE_NAME_TEMPLATE}**.`,
    ].join(' '),
  );
}

/** Voice channels: switch join-to-create off. */
export async function disableVoiceChannels(guild, stores) {
  await stores.voiceChannels.update(guild.id, { enabled: false });
  return done(joinToCreateIsOffTheTemporary);
}

/** Auto slowmode: switch the module off. */
export async function disableSlowMode(guild, stores) {
  const current = stores.dynamicSlowMode.get(guild.id);
  const next = await stores.dynamicSlowMode.update(guild.id, { enabled: false });
  try {
    await stores.dynamicSlowModeManager?.handleSettingsChange?.(current, next);
  } catch (error) {
    console.warn('[setup] Could not reset the slow mode:', error.message);
  }
  return done(autoSlowmodeIsOff);
}

/** Auto delete: switch the module off. */
export async function disableAutoDelete(guild, stores) {
  await stores.autoDelete.update(guild.id, { enabled: false });
  return done(autoDeleteIsOffNewMessagesStay);
}

/** Auto slowmode: quiet and busy seconds for one channel. */
export async function applySlowMode(guild, stores, values = {}) {
  const quiet = Number(values.quiet);
  const busy = Number(values.busy);

  if (!Number.isInteger(quiet) || quiet < 0 || quiet > MAX_SLOW_MODE_SECONDS) {
    return failed(`The quiet slow mode must be between 0 and ${MAX_SLOW_MODE_SECONDS} seconds.`);
  }
  if (!Number.isInteger(busy) || busy < 0 || busy > MAX_SLOW_MODE_SECONDS) {
    return failed(`The busy slow mode must be between 0 and ${MAX_SLOW_MODE_SECONDS} seconds.`);
  }
  if (busy < quiet) return failed(busySlowModeMustBeAtLeast);

  const channel = guild.channels.cache.get(String(values.channelId ?? ''));
  if (!isSlowModeChannel(channel)) return failed(pickATextChannelForTheAutomatic);

  const permissions = channel.permissionsFor(guild.members.me);
  if (!permissions?.has(PermissionsBitField.Flags.ManageChannels)) {
    return failed(needPermission('Manage Channels', 'to open application tickets'));
  }

  const current = stores.dynamicSlowMode.get(guild.id);
  const next = await stores.dynamicSlowMode.update(guild.id, {
    enabled: true,
    channelId: channel.id,
    quietSeconds: quiet,
    busySeconds: busy,
  });

  try {
    await stores.dynamicSlowModeManager?.handleSettingsChange?.(current, next);
  } catch (error) {
    console.warn('[setup] Could not apply the slow mode:', error.message);
  }

  return done(
    `Auto slowmode is on in <#${channel.id}>. Quiet: **${quiet} s**. Busy: **${busy} s**.`,
  );
}

/** Auto delete: one channel that stays empty. */
export async function applyAutoDelete(guild, stores, values = {}) {
  const channel = guild.channels.cache.get(String(values.channelId ?? ''));
  if (!isAutoDeleteChannel(channel)) {
    return failed(pickTheTextChannelThatFableShould);
  }

  const permissions = channel.permissionsFor(guild.members.me);
  if (!permissions?.has(PermissionsBitField.Flags.ManageMessages)) {
    return failed(needPermission('Manage Messages'));
  }

  await stores.autoDelete.update(guild.id, { enabled: true, channelId: channel.id });

  return done(
    [
      `Auto delete is on in <#${channel.id}>.`,
      fableDeletesEveryMemberMessageThereRight,
      botMessagesAndTheAnswersToSlash,
    ].join(' '),
  );
}

/** The apply function of one module, or null for the security panel. */
export function applyFor(moduleKey) {
  return APPLY[moduleKey] ?? null;
}

/** The switch-off function of one module, or null. */
export function offFor(moduleKey) {
  return OFF[moduleKey] ?? null;
}

const APPLY = {
  'join-roles': applyJoinRoles,
  security: enableSecurity,
  moderation: applyModeration,
  candy: applyCandy,
  voice: applyVoiceChannels,
  'slow-mode': applySlowMode,
  'auto-delete': applyAutoDelete,
};

const OFF = {
  'join-roles': disableJoinRoles,
  security: disableSecurity,
  moderation: disableModeration,
  candy: disableCandy,
  voice: disableVoiceChannels,
  'slow-mode': disableSlowMode,
  'auto-delete': disableAutoDelete,
};
