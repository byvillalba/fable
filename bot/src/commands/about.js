/**
 * /about - what Fable and Fable Connect are, and where to find everything.
 */

import { readFileSync } from 'node:fs';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  SlashCommandBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { displayVersion } from '../lib/core/version.js';
import { COLORS } from '../lib/shared/colors.js';
import {
  needHelpWithSomethingJoinOurSupport,
  showsWhatFableAndFableConnectAre,
} from '../lib/commands/messages.js';

const packageJson = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
);
const banner = readFileSync(new URL('../../assets/about-banner.webp', import.meta.url));

/** Public links shown by /about. */
const LINKS = Object.freeze({
  website: 'https://fableconnect.app/',
  docs: 'https://docs.fableconnect.app',
  dashboard: 'https://dashboard.fableconnect.app',
  support: 'https://discord.gg/TgGqtKQpqQ',
  source: 'https://github.com/byvillalba/fable',
  developer: 'https://github.com/byvillalba',
  x: 'https://x.com/byvillalbadev',
  discord: 'https://discord.com/users/884114936622637136',
  license: 'https://www.apache.org/licenses/LICENSE-2.0',
});

const ACCENT = COLORS.default;

function linkButton(label, url) {
  return new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url);
}

export default {
  data: new SlashCommandBuilder()
    .setName('about')
    .setDescription(showsWhatFableAndFableConnectAre),

  async execute(interaction) {
    const usefulLinks = new ActionRowBuilder().addComponents(
      linkButton('Website', LINKS.website),
      linkButton('Docs', LINKS.docs),
      linkButton('Dashboard', LINKS.dashboard),
      linkButton('Support', LINKS.support),
      linkButton('Source', LINKS.source),
    );

    const container = new ContainerBuilder()
      .setAccentColor(ACCENT)
      .addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL('attachment://about-banner.webp'),
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          '## About Fable\n' +
            '**Fable** is an open-source bot that makes everyday work on Discord easier. ' +
            'It sends welcome messages, tracks invites and gives new members their join ' +
            'roles. It runs moderation, security and spam protection, manages voice ' +
            'channels and changes the slow mode of a channel with its activity. It also ' +
            'runs applications, team applications, and team management with monitoring.\n\n' +
            'The biggest part is the look of your server. Fable has a message builder ' +
            'with custom messages, reaction roles and dropdown roles, and custom button ' +
            'actions that open tickets, links or messages.\n\n' +
            'Fable is open source: free to use, free to change and free to host yourself.\n' +
            needHelpWithSomethingJoinOurSupport,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent('### Built with\ndiscord.js'),
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          '## Fable Connect\n' +
            'Fable Connect is the dashboard behind Fable. Every module, permission, ' +
            'message and log has a page there, so you do not need a single command to ' +
            'set up your server.\n' +
            '- **Your own bot** — connect a bot you host yourself to the dashboard and ' +
            'keep full control of the code and the data.\n' +
            '- **Free to use** — one Discord login is enough for every server you manage. ' +
            'Fable and the other project bots share the same account.\n' +
            '- **No API keys** — the bot and the dashboard talk to each other by ' +
            'themselves, so there is nothing to edit in a config file.',
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent('### Useful links'))
      .addActionRowComponents(usefulLinks)
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          '### Developer\n' +
            'I am **Ángel Villalba**. I design and build Fable, its dashboard and the ' +
            'shared UI, and I keep them free for every server. I also work on Discord ' +
            'bots, dashboards and open-source tools.\n' +
            'Send me feedback, bug reports and feature ideas on Discord.\n\n' +
            `[GitHub](${LINKS.developer}) · [X](${LINKS.x}) · [Discord](${LINKS.discord})\n` +
            `-# Version ${displayVersion({ baseVersion: packageJson.version })} · [Apache License 2.0](${LINKS.license})`,
        ),
      );

    // Private: only the member who ran the command sees the answer.
    await interaction.reply({
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      components: [container],
      files: [new AttachmentBuilder(banner, { name: 'about-banner.webp' })],
    });
  },
};
