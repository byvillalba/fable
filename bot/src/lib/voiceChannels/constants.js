/**
 * Fixed values of the voice-channel feature.
 *
 * Channel limits, the name template and the empty-channel grace period live
 * here; the manager and the dashboard both read them.
 */

/** The counter wraps after this number and starts again at one. */
export const MAX_VOICE_COUNTER = 99;

/** A newly created empty channel is removed after this grace period. */
export const EMPTY_VOICE_CHANNEL_GRACE_MS = 30_000;

/** The largest number a server may allow as its simultaneous channel limit. */
export const MAX_VOICE_CHANNELS = 99;

/** The default name used when a server has not configured one. */
export const DEFAULT_VOICE_NAME_TEMPLATE = 'Voice Channel {counter}';

export const MAX_ID_LENGTH = 32;

export const MAX_NAME_TEMPLATE_LENGTH = 100;

export const DEFAULT_VOICE_SETTINGS = Object.freeze({
  guildId: '',
  enabled: false,
  categoryId: '',
  triggerChannelId: '',
  nameTemplate: DEFAULT_VOICE_NAME_TEMPLATE,
  maxChannels: 0,
  counter: 0,
  updatedAt: null,
});
