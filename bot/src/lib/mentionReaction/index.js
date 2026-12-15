/**
 * The emoji Fable adds when a member mentions the bot.
 *
 * The switch and the emoji are part of the general server settings. A custom
 * emoji uses the Discord code `<:name:id>` or `<a:name:id>`; a Unicode emoji is
 * one grapheme. The dashboard mirrors the basic checks in its own helper.
 */

export const MAX_EMOJI_LENGTH = 64;

export const DEFAULT_MENTION_REACTION = Object.freeze({
  enabled: false,
  emoji: '👋',
});

const CUSTOM_EMOJI = /^<a?:[A-Za-z0-9_]{2,32}:\d{5,25}>$/;
const FLAG = /^[\u{1F1E6}-\u{1F1FF}]{2}$/u;
const SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** Returns why an emoji cannot be used as a reaction, or null when it can. */
export function mentionReactionProblem(value) {
  const emoji = String(value ?? '').trim();
  if (!emoji) return 'Choose an emoji.';
  if (emoji.length > MAX_EMOJI_LENGTH) {
    return `The emoji must be at most ${MAX_EMOJI_LENGTH} characters long.`;
  }
  if (CUSTOM_EMOJI.test(emoji)) return null;
  if (emoji.startsWith('<')) {
    return 'Use a custom emoji code such as <:name:1234567890>.';
  }
  if ([...SEGMENTER.segment(emoji)].length !== 1) return 'Use one emoji.';
  if (!/\p{Extended_Pictographic}/u.test(emoji) && !FLAG.test(emoji)) {
    return 'Use a Unicode emoji or a custom emoji code.';
  }
  return null;
}

/** Reads the saved mention reaction and fills a missing or empty value. */
export function normalizeMentionReaction(input, fallback = DEFAULT_MENTION_REACTION) {
  const base = fallback ?? DEFAULT_MENTION_REACTION;
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const emoji =
    typeof source.emoji === 'string' && source.emoji.trim()
      ? source.emoji.trim().slice(0, MAX_EMOJI_LENGTH)
      : String(base.emoji ?? DEFAULT_MENTION_REACTION.emoji).trim();

  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : base.enabled === true,
    emoji: emoji || DEFAULT_MENTION_REACTION.emoji,
  };
}

/**
 * Adds the saved reaction when a member mentions the bot. Bots, direct
 * messages and messages without a mention are ignored. Returns true when the
 * reaction was added.
 */
export async function reactToMention(message, { client, stores } = {}) {
  const botId = client?.user?.id;
  if (!botId || !message?.guild || message.system) return false;
  if (!message.author || message.author.bot || message.author.id === botId) return false;
  if (!message.mentions?.has?.(botId)) return false;

  const config = stores?.settings?.get?.(message.guild.id)?.mentionReaction;
  if (!config?.enabled || !config.emoji) return false;

  const problem = mentionReactionProblem(config.emoji);
  if (problem) {
    console.warn(`[mention] ${problem}`);
    return false;
  }

  await message.react(config.emoji);
  return true;
}
