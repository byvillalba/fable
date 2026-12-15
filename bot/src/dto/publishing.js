/**
 * Publishing templates as the dashboard reads them.
 *
 * The stored ids stay as they are; the channel and role names are added for
 * the list, so the page does not need a second request.
 */

import { MAX_PUBLISH_TEMPLATES } from '../lib/publishing/constants.js';

/** One publishing template with the names the dashboard shows. */
export function publishingTemplate(context, template) {
  const guild = context.client.guilds.cache.get(template.guildId);
  const channel = context.client.channels.cache.get(template.channelId);
  return {
    ...template,
    channelName: channel?.name || '',
    pingRoleNames: template.pingRoleIds.map(
      (roleId) => guild?.roles?.cache?.get?.(roleId)?.name ?? '',
    ),
  };
}

/** Templates and team channel of one server. */
export function guildPublishing(context, guildId) {
  return {
    templates: context.publishing
      .listTemplates(guildId)
      .map((template) => publishingTemplate(context, template)),
    settings: context.publishing.settingsFor(guildId),
    maxTemplates: MAX_PUBLISH_TEMPLATES,
  };
}
