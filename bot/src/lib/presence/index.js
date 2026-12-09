import { ActivityType } from 'discord.js';
import { readAppState, writeAppState } from '../core/database.js';
import {
  activityTextMustBeAtMost128,
  activityTextMustNotBeEmpty,
  streamURLIsNotAValidURL,
  streamURLIsRequiredForTheStreaming,
  streamURLMustStartWithHttp,
} from './messages.js';

/** Maps the API/dashboard names to discord.js activity types. */
export const ACTIVITY_TYPES = {
  playing: ActivityType.Playing,
  streaming: ActivityType.Streaming,
  listening: ActivityType.Listening,
  watching: ActivityType.Watching,
  custom: ActivityType.Custom,
  competing: ActivityType.Competing,
};

export const PRESENCE_STATUSES = ['online', 'idle', 'dnd', 'invisible'];

const DEFAULT_PRESENCE = Object.freeze({
  status: 'online',
  type: 'watching',
  text: 'over the server',
  url: null,
});

function normalize(input, fallback = DEFAULT_PRESENCE) {
  const status = input?.status ?? fallback.status;
  const type = input?.type ?? fallback.type;
  const text = typeof input?.text === 'string' ? input.text.trim() : fallback.text;
  const url = typeof input?.url === 'string' ? input.url.trim() : fallback.url;

  if (!PRESENCE_STATUSES.includes(status)) {
    throw new Error(`Invalid status "${status}". Use one of: ${PRESENCE_STATUSES.join(', ')}.`);
  }
  if (!(type in ACTIVITY_TYPES)) {
    throw new Error(`Invalid activity type "${type}". Use one of: ${Object.keys(ACTIVITY_TYPES).join(', ')}.`);
  }
  if (!text) {
    throw new Error(activityTextMustNotBeEmpty);
  }
  if (text.length > 128) {
    throw new Error(activityTextMustBeAtMost128);
  }

  let streamUrl = null;
  if (type === 'streaming') {
    if (!url) {
      throw new Error(streamURLIsRequiredForTheStreaming);
    }
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(streamURLIsNotAValidURL);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(streamURLMustStartWithHttp);
    }
    streamUrl = parsed.toString();
  }

  return { status, type, text, url: streamUrl };
}

/**
 * Keeps the bot presence in memory, applies it to the Discord client and
 * persists it in SQLite so the status survives restarts.
 */
export class PresenceStore {
  constructor(db) {
    this.db = db;
    this.current = { ...DEFAULT_PRESENCE };
  }

  async load() {
    try {
      const stored = readAppState(this.db, 'presence');
      if (stored) this.current = normalize(stored);
    } catch (error) {
      console.warn('[presence] Could not load the saved status:', error.message);
    }
    return this.current;
  }

  async update(input) {
    this.current = normalize(input, this.current);
    await this.save();
    return this.current;
  }

  async save() {
    try {
      writeAppState(this.db, 'presence', this.current);
    } catch (error) {
      console.warn('[presence] Could not save the status:', error.message);
    }
  }

  apply(client) {
    if (!client.user) return;

    const activity = {
      name: this.current.text,
      type: ACTIVITY_TYPES[this.current.type],
    };

    if (this.current.type === 'streaming') {
      activity.url = this.current.url;
    }
    if (this.current.type === 'custom') {
      // Discord renders the custom status text from "state".
      activity.name = 'Custom Status';
      activity.state = this.current.text;
    }

    client.user.setPresence({ status: this.current.status, activities: [activity] });
  }
}
