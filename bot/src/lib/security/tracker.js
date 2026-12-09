import { DUPLICATE_WINDOW_MS } from './constants.js';

/**
 * Remembers recent messages per member. A timeout is triggered when the same
 * member posts the same message in a different channel inside the window.
 */
export class CrossChannelTracker {
  constructor(windowMs = DUPLICATE_WINDOW_MS) {
    this.windowMs = windowMs;
    /** @type {Map<string, Array<{channelId: string, fingerprint: string, at: number}>>} */
    this.recent = new Map();
  }

  check({ guildId, userId, channelId, fingerprint, at = Date.now() }) {
    if (!fingerprint) return false;

    const key = `${guildId}:${userId}`;
    const now = Number(at);
    const entries = (this.recent.get(key) ?? []).filter(
      (entry) => Math.abs(now - entry.at) <= this.windowMs,
    );
    const match = entries.some(
      (entry) => entry.channelId !== channelId && entry.fingerprint === fingerprint,
    );

    if (match) {
      this.recent.delete(key);
      return true;
    }

    entries.push({ channelId, fingerprint, at: now });
    this.recent.set(key, entries.slice(-5));
    return false;
  }
}
