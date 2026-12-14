/**
 * The built-in variables of a publishing post.
 *
 * A template may use tokens such as `{server.name}` or `{timestamp.date}`
 * beside its own variables. The bot fills them when it renders the post, so the
 * dashboard and the Discord panel send the same text. A token without a value
 * keeps its braces, so the author sees what did not fill in.
 */

import { dateTimeForGuild, formatDateTime } from '../shared/dateFormat.js';

/** The author of a post, from a Discord member or the signed-in user. */
export function standardAuthor(member, user) {
  const person = user ?? member?.user ?? null;
  return {
    id: String(member?.id ?? person?.id ?? ''),
    name: member?.displayName || person?.globalName || person?.username || '',
    username: person?.username ?? '',
  };
}

/**
 * The values of every standard token, keyed without braces.
 *
 * `zeppVersion` comes from the dashboard: the bot does not run Zepp and never
 * guesses its version.
 */
export function standardValues({ guild, channel, author, version, zeppVersion } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const datetime = dateTimeForGuild(guild);
  const values = {};

  const put = (key, value) => {
    const text = String(value ?? '').trim();
    if (text) values[key] = text;
  };

  put('server.name', guild?.name);
  if (guild?.memberCount !== undefined && guild?.memberCount !== null) {
    put('server.member_count', Number(guild.memberCount).toLocaleString('en-US'));
  }
  put('channel.name', channel?.name);
  put('channel.mention', channel?.id ? `<#${channel.id}>` : '');
  put('author.mention', author?.id ? `<@${author.id}>` : '');
  put('author.name', author?.name);
  put('author.username', author?.username);

  // The server format is plain text; only the relative time stays Discord markup.
  put('timestamp.full', formatDateTime(now * 1000, datetime));
  put('timestamp.date', formatDateTime(now * 1000, datetime, { time: false }));
  put('timestamp.time', formatDateTime(now * 1000, datetime, { date: false }));
  put('timestamp.relative', `<t:${now}:R>`);

  put('version.fable', version);
  put('version.zepp', zeppVersion);

  return values;
}
