/**
 * Public exports for the voiceChannels area. Import this file from outside the folder.
 */
export { DEFAULT_VOICE_NAME_TEMPLATE, EMPTY_VOICE_CHANNEL_GRACE_MS, MAX_VOICE_CHANNELS, MAX_VOICE_COUNTER } from './constants.js';
export { normalizeVoiceNameTemplate, renderVoiceChannelName } from './naming.js';
export { VoiceChannelStore } from './store.js';
export { VoiceChannelManager } from './manager.js';
