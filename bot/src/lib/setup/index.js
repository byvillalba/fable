/**
 * The one /setup flow: a module list, one panel per module, and one action.
 *
 * The command only opens the list. This module moves between the panels, keeps
 * the picks of one member and writes a module when its action button is pressed.
 */

import { canUseSetup, setupRefusal } from './access.js';
import { applyFor, disableCandy, offFor } from './apply.js';
import {
  SETUP_IDS,
  initialValues,
  isSecurityPanelId,
  isSetupId,
  joinRuleDraft,
  menuPayload,
  moduleFor,
  modulePayload,
  securityPanel,
} from './panels.js';
import { setupReplyPayload } from './replies.js';
import { SECURITY_CHECK_BUTTONS, SECURITY_PANEL_IDS } from './securityPanel.js';
import { clearSetupState, readSetupState, writeSetupState } from './session.js';
import { SECURITY_ACTION_VALUES } from '../security/index.js';
import {
  fableCouldNotOpenThatPanelTry,
  pickTimeoutKickOrBan,
  setupPanelWorksInsideAServerOnly,
} from './messages.js';

export {
  MAX_SETUP_ROLES,
  canUseSetup,
  hasManageServer,
  isSetupEnabled,
  setupRefusal,
  setupRoleIds,
} from './access.js';
export {
  applyAutoDelete,
  applyCandy,
  applyJoinRoles,
  applyModeration,
  applySlowMode,
  applyVoiceChannels,
  disableAutoDelete,
  disableCandy,
  disableJoinRoles,
  disableModeration,
  disableSecurity,
  disableSlowMode,
  disableVoiceChannels,
  enableSecurity,
  offFor,
} from './apply.js';
export {
  DEFAULT_JOIN_ROLE_DELAY_SECONDS,
  JOIN_ROLE_DELAYS,
  SETUP_DASHBOARD_URL,
  SETUP_IDS,
  SETUP_MODULES,
  SLOW_MODE_CHOICES,
  initialValues,
  isSecurityPanelId,
  isSetupId,
  joinRuleDraft,
  menuPayload,
  moduleFor,
  modulePayload,
  securityPanel,
} from './panels.js';
export {
  SECURITY_ACTION_CHOICES,
  SECURITY_CHECK_BUTTONS,
  SECURITY_PANEL_IDS,
  isSetupSecurityId,
  securityCheckFor,
} from './securityPanel.js';
export { isComponentsV2Payload, setupReplyPayload, setupReplyText } from './replies.js';
export { clearSetupState, readSetupState, resetSetupSessions, writeSetupState } from './session.js';

/** The pick controls and the part of the pending values they change. */
const PICK_CONTROLS = new Map([
  [SETUP_IDS.roles, (values, picked) => ({ ...values, roleIds: picked.slice(0, 3) })],
  [SETUP_IDS.delay, (values, picked) => ({ ...values, delaySeconds: Number(picked[0]) })],
  [SETUP_IDS.channel, (values, picked) => ({ ...values, channelId: String(picked[0] ?? '') })],
  [SETUP_IDS.log, (values, picked) => ({ ...values, channelId: String(picked[0] ?? '') })],
  [
    SETUP_IDS.retention,
    (values, picked) => ({
      ...values,
      retentionDays: picked[0] === 'never' ? null : Number(picked[0]),
    }),
  ],
  [SETUP_IDS.quiet, (values, picked) => ({ ...values, quiet: Number(picked[0]) })],
  [SETUP_IDS.busy, (values, picked) => ({ ...values, busy: Number(picked[0]) })],
]);

/** One private answer, and a failure to answer never breaks the handler. */
async function replyPrivate(interaction, content, { tone = 'error' } = {}) {
  await interaction.reply(setupReplyPayload(content, { tone })).catch(() => {});
}

/** Replaces the open panel with a new payload. */
async function show(interaction, payload) {
  await interaction.update(payload).catch(() => {});
}

/** The pending values, or the saved ones when the panel has no state yet. */
function valuesOf(open, moduleKey, guild, stores) {
  return open?.module === moduleKey ? { ...(open.values ?? {}) } : initialValues(moduleKey, guild, stores);
}

/**
 * Answers every component interaction of /setup.
 *
 * Returns false for every other interaction, so the generic component handler
 * keeps its normal path. Each press repeats the access check: a member who lost
 * the role may not change the settings either.
 *
 * An unexpected error must still answer the interaction: an unanswered press
 * shows "didn't respond in time" and hides the cause.
 */
export async function handleSetupComponent(interaction, stores) {
  try {
    return await dispatchSetupComponent(interaction, stores);
  } catch (error) {
    console.error('[setup] Could not answer the panel:', error);
    const message = fableCouldNotOpenThatPanelTry;
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp?.(setupReplyPayload(message, { tone: 'error' })).catch(() => {});
    } else {
      await replyPrivate(interaction, message);
    }
    return true;
  }
}

async function dispatchSetupComponent(interaction, stores) {
  const customId = String(interaction?.customId ?? '');
  if (!isSetupId(customId)) return false;

  if (!interaction.guildId) {
    await replyPrivate(interaction, setupPanelWorksInsideAServerOnly);
    return true;
  }

  const guild = interaction.guild;
  const settings = stores.settings?.get?.(guild.id);
  if (!canUseSetup({ member: interaction.member, settings })) {
    await replyPrivate(interaction, setupRefusal(settings, guild));
    return true;
  }

  const userId = String(interaction.user?.id ?? interaction.member?.id ?? '');
  const open = readSetupState(guild.id, userId);

  // 1. The module list: open one module on the saved values.
  if (customId === SETUP_IDS.menu) {
    const key = String(interaction.values?.[0] ?? '');
    const module = moduleFor(key);
    if (!module) {
      await show(interaction, menuPayload());
      return true;
    }
    const values = initialValues(key, guild, stores);
    writeSetupState(guild.id, userId, { module: key, values });
    await show(interaction, modulePayload({ moduleKey: key, guild, stores, values }));
    return true;
  }

  // 2. Back to the list forgets the picks.
  if (customId === SETUP_IDS.home) {
    clearSetupState(guild.id, userId);
    await show(interaction, menuPayload());
    return true;
  }

  // 3. The spam-protection controls act right away.
  if (isSecurityPanelId(customId)) {
    const current = stores.security.get(guild.id);

    if (customId === SECURITY_PANEL_IDS.action) {
      const action = String(interaction.values?.[0] ?? '');
      if (!SECURITY_ACTION_VALUES.includes(action)) {
        await replyPrivate(interaction, pickTimeoutKickOrBan);
        return true;
      }
      const next = await stores.security.update(guild.id, { enabled: true, spamAction: action });
      await show(interaction, securityPanel(next));
      return true;
    }

    const button = SECURITY_CHECK_BUTTONS.find((entry) => entry.customId === customId);
    if (!button) return false;
    const checks = { ...(current.checks ?? {}), [button.key]: !current.checks?.[button.key] };
    const next = await stores.security.update(guild.id, { enabled: true, checks });
    await show(interaction, securityPanel(next));
    return true;
  }

  const moduleKey = open?.module ?? '';
  if (!moduleKey) {
    await show(interaction, menuPayload());
    return true;
  }

  const values = valuesOf(open, moduleKey, guild, stores);

  // 4. The join-role slot: load that rule into the picks.
  if (customId === SETUP_IDS.rule) {
    const rules = stores.joinRoles.get(guild.id).rules ?? [];
    const next = joinRuleDraft(Number(interaction.values?.[0]), rules);
    writeSetupState(guild.id, userId, { module: moduleKey, values: next });
    await show(interaction, modulePayload({ moduleKey, guild, stores, values: next }));
    return true;
  }

  // 5. The warnings switch only flips the pending value.
  if (customId === SETUP_IDS.warnings) {
    const next = { ...values, warnings: values.warnings === false };
    writeSetupState(guild.id, userId, { module: moduleKey, values: next });
    await show(interaction, modulePayload({ moduleKey, guild, stores, values: next }));
    return true;
  }

  // 6. A pick only changes the pending values.
  const pick = PICK_CONTROLS.get(customId);
  if (pick) {
    const next = pick(values, Array.isArray(interaction.values) ? interaction.values : []);
    writeSetupState(guild.id, userId, { module: moduleKey, values: next });
    await show(interaction, modulePayload({ moduleKey, guild, stores, values: next }));
    return true;
  }

  // 7. Apply writes the open module with the pending values. The join-role
  // panel has its own save button next to the state button.
  if (customId === SETUP_IDS.apply || customId === SETUP_IDS.saveRule) {
    const apply = applyFor(moduleKey);
    if (!apply) {
      await show(interaction, modulePayload({ moduleKey, guild, stores, values }));
      return true;
    }
    const result = await apply(guild, stores, values);
    const notice = result.ok ? `✅ ${result.message}` : `⚠️ ${result.message}`;
    const tone = result.ok ? 'success' : 'error';
    if (result.ok) {
      const saved = initialValues(moduleKey, guild, stores);
      writeSetupState(guild.id, userId, { module: moduleKey, values: saved });
      await show(
        interaction,
        modulePayload({ moduleKey, guild, stores, values: saved, notice, tone }),
      );
      return true;
    }
    await show(interaction, modulePayload({ moduleKey, guild, stores, values, notice, tone }));
    return true;
  }

  // 8. Switch the open module off.
  if (customId === SETUP_IDS.off) {
    const off = offFor(moduleKey) ?? (moduleKey === 'candy' ? disableCandy : null);
    if (!off) {
      await show(interaction, modulePayload({ moduleKey, guild, stores, values }));
      return true;
    }
    const result = await off(guild, stores);
    const notice = result.ok ? `✅ ${result.message}` : `⚠️ ${result.message}`;
    await show(
      interaction,
      modulePayload({
        moduleKey,
        guild,
        stores,
        values,
        notice,
        tone: result.ok ? 'success' : 'error',
      }),
    );
    return true;
  }

  return false;
}
