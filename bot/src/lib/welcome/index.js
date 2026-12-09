import { writeAppState } from '../core/database.js';
import { COLOR_HEX } from '../shared/colors.js';
import { SERVER_REQUIRED } from '../shared/messages.js';
import {
  weAreHappyToHaveYouHere,
  welcomeMessageNeedsAtLeastOneComponent,
  welcomeMessageNeedsTextAnEmbed,
} from './messages.js';

/** Maximum length of a direct message on Discord. */
const MAX_MESSAGE_LENGTH = 2000;
const MAX_BUTTONS = 5;
const MAX_SELECT_OPTIONS = 25;
const BUTTON_STYLES = ['primary', 'secondary', 'success', 'danger', 'link'];

export const DEFAULT_WELCOME = Object.freeze({
  enabled: true,
  mode: 'embed',
  message:
    'Hey {user}, welcome to **{server}**!\n\n' +
    weAreHappyToHaveYouHere,
  embed: null,
  nodes: [],
  buttons: [],
  select: null,
  updatedAt: null,
});

/** The state after the welcome message has been deleted. */
export const EMPTY_WELCOME = Object.freeze({
  enabled: false,
  mode: null,
  message: '',
  embed: null,
  nodes: [],
  buttons: [],
  select: null,
  updatedAt: null,
});

/**
 * Replaces the supported placeholders with values from the new member.
 * Unknown placeholders are left untouched.
 */
export function renderWelcome(template, member) {
  if (typeof template !== 'string') return '';

  const values = {
    user: `<@${member.id}>`,
    username: member.user.username,
    server: member.guild.name,
    memberCount: Number(member.guild.memberCount ?? 0).toLocaleString('en-US'),
  };

  return template.replace(
    /\{(user|username|server|memberCount)\}/g,
    (placeholder, key) => values[key] ?? placeholder,
  );
}

export function cleanEmbed(input) {
  if (!input || typeof input !== 'object') return null;

  const color = String(input.color ?? '').trim();
  const embed = {
    title: String(input.title ?? '').slice(0, 256).trim(),
    description: String(input.description ?? '').slice(0, 4096).trim(),
    color: /^#[0-9a-f]{6}$/i.test(color) ? color : COLOR_HEX.fallback,
    imageUrl: String(input.imageUrl ?? '').slice(0, 2048).trim(),
    timestamp: Boolean(input.timestamp),
  };

  const empty = !embed.title && !embed.description && !embed.imageUrl;
  return empty ? null : embed;
}

export function cleanButtons(input, fallback) {
  const list = Array.isArray(input) ? input : Array.isArray(fallback) ? fallback : [];

  return list
    .slice(0, MAX_BUTTONS)
    .map((button) => ({
      label: String(button?.label ?? '').slice(0, 80).trim(),
      style: BUTTON_STYLES.includes(button?.style) ? button.style : 'primary',
      emoji: String(button?.emoji ?? '').slice(0, 64).trim(),
      actionId: String(button?.actionId ?? '').slice(0, 64),
      url: String(button?.url ?? '').slice(0, 512).trim(),
      ephemeral: Boolean(button?.ephemeral),
    }))
    .filter((button) => button.label || button.actionId || button.url);
}

const MESSAGE_FIELDS = ['mode', 'message', 'embed', 'buttons', 'select', 'nodes'];

/** Whether a save changed the message itself instead of only its settings. */
export function messagePartChanged(next, previous) {
  return MESSAGE_FIELDS.some(
    (key) => JSON.stringify(next?.[key]) !== JSON.stringify(previous?.[key]),
  );
}

export function cleanSelect(input, fallback) {
  const select = input === undefined ? fallback : input;
  if (!select || typeof select !== 'object') return null;

  const options = (Array.isArray(select.options) ? select.options : [])
    .slice(0, MAX_SELECT_OPTIONS)
    .map((option) => ({
      label: String(option?.label ?? '').slice(0, 100).trim(),
      description: String(option?.description ?? '').slice(0, 100).trim(),
      actionId: String(option?.actionId ?? '').slice(0, 64),
      ephemeral: Boolean(option?.ephemeral),
    }))
    .filter((option) => option.label || option.actionId);

  if (!options.length) return null;

  return {
    placeholder: String(select.placeholder ?? '').slice(0, 150).trim(),
    options,
  };
}

function normalize(input, fallback = DEFAULT_WELCOME, { allowEmpty = false } = {}) {
  const enabled = typeof input?.enabled === 'boolean' ? input.enabled : fallback.enabled;
  const raw = typeof input?.message === 'string' ? input.message : fallback.message;
  const message = raw.trim();
  const embed = input?.embed === undefined ? cleanEmbed(fallback.embed) : cleanEmbed(input.embed);
  const nodes = Array.isArray(input?.nodes)
    ? input.nodes
    : Array.isArray(fallback.nodes)
      ? fallback.nodes
      : [];

  const mode =
    input?.mode === 'components' || input?.mode === 'embed'
      ? input.mode
      : nodes.length
        ? 'components'
        : message || embed
          ? 'embed'
          : null;

  if (mode === 'components' && !nodes.length) {
    throw new Error(welcomeMessageNeedsAtLeastOneComponent);
  }
  if (mode !== 'components') {
    if (!message && !embed && !allowEmpty) {
      throw new Error(welcomeMessageNeedsTextAnEmbed);
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      throw new Error(`The welcome message must be at most ${MAX_MESSAGE_LENGTH} characters long.`);
    }
  }

  const componentsMode = mode === 'components';
  const embedMode = mode === 'embed';
  const updatedAt =
    input?.updatedAt === null
      ? null
      : typeof input?.updatedAt === 'string'
        ? input.updatedAt
        : typeof fallback?.updatedAt === 'string'
          ? fallback.updatedAt
          : null;

  return {
    enabled,
    mode,
    message: embedMode ? message : '',
    embed: embedMode ? embed : null,
    nodes: componentsMode ? nodes : [],
    buttons: embedMode ? cleanButtons(input?.buttons, fallback.buttons) : [],
    select: embedMode ? cleanSelect(input?.select, fallback.select) : null,
    updatedAt,
  };
}

/**
 * Keeps one welcome message per server in memory, persists it in SQLite and
 * renders it for new members. A server that has not saved its own message keeps
 * using the old bot-wide message, so an existing setup does not change.
 */
export class WelcomeStore {
  constructor(db) {
    this.db = db;
    /** @type {Map<string, object>} */
    this.guilds = new Map();
    this.legacy = null;
  }

  async load() {
    try {
      const rows = this.db
        .prepare("SELECT key, value FROM app_state WHERE key = 'welcome' OR key LIKE 'welcome:%'")
        .all();
      this.guilds = new Map();
      this.legacy = null;

      for (const row of rows) {
        let stored;
        try {
          stored = JSON.parse(row.value);
        } catch {
          continue;
        }
        if (row.key === 'welcome') {
          this.legacy = normalize(stored, EMPTY_WELCOME, { allowEmpty: true });
        } else {
          this.guilds.set(
            row.key.slice('welcome:'.length),
            normalize(stored, EMPTY_WELCOME, { allowEmpty: true }),
          );
        }
      }
    } catch (error) {
      console.warn('[welcome] Could not load the saved messages:', error.message);
    }
    return this;
  }

  /** The welcome settings of one server. */
  get(guildId) {
    const id = String(guildId ?? '');
    return this.guilds.get(id) ?? this.legacy ?? { ...EMPTY_WELCOME };
  }

  async update(guildId, input) {
    const id = String(guildId ?? '');
    if (!id) throw new Error(SERVER_REQUIRED);
    const current = this.get(id);
    const next = normalize(input, current);
    if (messagePartChanged(next, current)) next.updatedAt = new Date().toISOString();
    this.guilds.set(id, next);
    this.write(id, next);
    return next;
  }

  /** Removes the saved message so the dashboard shows the create card again. */
  async clear(guildId) {
    const id = String(guildId ?? '');
    const empty = { ...EMPTY_WELCOME, buttons: [] };
    this.guilds.set(id, empty);
    this.write(id, empty);
    return empty;
  }

  write(id, value) {
    try {
      writeAppState(this.db, `welcome:${id}`, value);
    } catch (error) {
      console.warn('[welcome] Could not save the message:', error.message);
    }
  }

  /** Drops the message of a server after the retention period. */
  async removeForGuild(guildId) {
    const id = String(guildId ?? '');
    this.guilds.delete(id);
    this.db.prepare('DELETE FROM app_state WHERE key = ?').run(`welcome:${id}`);
  }

  listGuildIds() {
    return [...this.guilds.keys()];
  }

  /** Whether the saved welcome message has anything to send. */
  hasMessage(guildId) {
    const state = this.get(guildId);
    if (state.mode === 'components') return state.nodes.length > 0;
    return Boolean(state.message || state.embed);
  }

  /** Builds the final text for a member. */
  render(guildId, member) {
    return renderWelcome(this.get(guildId).message, member);
  }
}
