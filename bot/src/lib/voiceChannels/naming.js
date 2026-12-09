import { containerPayload } from '../shared/embedV2.js';
import { DEFAULT_VOICE_NAME_TEMPLATE, MAX_NAME_TEMPLATE_LENGTH } from './constants.js';
import {
  configuredVoiceCategoryIsNoLongerAvailable,
  fableCouldNotCreateTheVoiceChannel,
  fableCouldNotCreateTheVoiceChannelPleaseTry,
  fableCouldNotSaveTheNewVoice,
  youAlreadyHaveATemporaryVoiceChannel,
} from './messages.js';

/**
 * Renders a voice-channel name. Unknown placeholders become empty, so a typo
 * never leaves braces in the Discord channel list.
 */
export function renderVoiceChannelName(template, context = {}) {
  const source =
    normalizeVoiceNameTemplate(template) || normalizeVoiceNameTemplate(DEFAULT_VOICE_NAME_TEMPLATE);
  const values = {
    counter: String(context.counter ?? 1),
    username: String(context.username ?? ''),
    displayname: String(context.displayName ?? context.username ?? ''),
    user: String(context.username ?? ''),
    server: String(context.serverName ?? ''),
    guild: String(context.serverName ?? ''),
  };

  const rendered = source
    .replace(/\{([a-z_]+)\}/gi, (_match, key) => {
      const name = String(key).toLowerCase().replace(/_/g, '');
      return values[name] ?? '';
    })
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return rendered.slice(0, MAX_NAME_TEMPLATE_LENGTH).trim() || 'Voice Channel';
}

/** Cleans a template before it is stored; placeholders stay untouched. */
export function normalizeVoiceNameTemplate(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_TEMPLATE_LENGTH)
    .trim();
}

export function sessionAgeMs(session) {
  const createdAt = Date.parse(session?.createdAt);
  return Number.isFinite(createdAt) ? Math.max(0, Date.now() - createdAt) : Number.POSITIVE_INFINITY;
}

export function creationErrorMessage(reason, config, channelId = null) {
  if (reason === 'owned') {
    return `You already have a temporary voice channel${
      channelId ? `: <#${channelId}>` : ''
    }. Wait until it is deleted before creating another.`;
  }
  if (reason === 'owned-pending') {
    return youAlreadyHaveATemporaryVoiceChannel;
  }
  if (reason === 'category') {
    return configuredVoiceCategoryIsNoLongerAvailable;
  }
  if (reason === 'limit') {
    return `The voice channel limit of ${config.maxChannels} active channel${
      config.maxChannels === 1 ? '' : 's'
    } has been reached. Try again when a channel is empty and deleted.`;
  }
  if (reason === 'create') {
    return fableCouldNotCreateTheVoiceChannel;
  }
  if (reason === 'track') {
    return fableCouldNotSaveTheNewVoice;
  }
  return fableCouldNotCreateTheVoiceChannelPleaseTry;
}

export async function replyEphemeral(interaction, content, { tone = 'default' } = {}) {
  const payload = containerPayload(content, { ephemeral: true, tone });
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp(payload).catch(() => {});
  } else {
    await interaction.reply(payload).catch(() => {});
  }
}
