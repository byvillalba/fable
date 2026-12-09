/**
 * Drafts, templates, scheduled messages and stored action messages.
 */

export function storedMessage(context, item) {
  const guild = context.client.guilds.cache.get(item.guildId);
  const channel = context.client.channels.cache.get(item.channelId);
  return {
    ...item,
    guildName: guild?.name || '',
    channelName: channel?.name || '',
  };
}

export function guildDrafts(context, guildId) {
  return context.messages
    .listDrafts()
    .filter((draft) => draft.guildId === guildId)
    .map((draft) => storedMessage(context, draft));
}

export function guildScheduled(context, guildId) {
  return context.messages
    .listScheduled()
    .filter((item) => item.guildId === guildId)
    .map((item) => storedMessage(context, item));
}

export function guildTemplates(context, guildId) {
  return context.messages
    .listTemplates()
    .filter((template) => template.guildId === guildId)
    .map((template) => storedMessage(context, template));
}
