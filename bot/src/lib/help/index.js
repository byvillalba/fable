/**
 * The /help panels.
 *
 * One list holds the commands every member can use, a second list holds the
 * commands for the team. A command can hide itself: /voice only appears while
 * Voice Channels is on for the server, so the list never shows a command that
 * cannot work.
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js';
import { displayVersion } from '../core/version.js';
import { textContainer } from '../shared/embedV2.js';
import {
  addsAWarningToAMember,
  adminCommandsExplanation,
  bansAMemberWithAReason,
  deletesUpTo100Messages,
  endsATimeoutBeforeItsTimeIs,
  everyCommandHereWorksForEveryMember,
  kicksAMemberWithAReason,
  listsTheWarningsOfAMemberDelete,
  reportsAMemberToTheTeamYou,
  setsUpJoinRolesSpamProtectionModeration,
  showsHowManyMembersSomeoneInvited,
  thisListPressTheButtonToSwitch,
  timesOutAMemberForAChosen,
  whatFableAndFableConnectAre,
  yourOwnTemporaryVoiceChannelCreateIt,
} from './messages.js';

/** The custom IDs of the two buttons. */
export const HELP_IDS = Object.freeze({
  all: 'help:all',
  team: 'help:team',
});

/** Who may open the team list: the owner, Manage Server or a moderation permission. */
const TEAM_PERMISSIONS = [
  PermissionsBitField.Flags.ManageGuild,
  PermissionsBitField.Flags.BanMembers,
  PermissionsBitField.Flags.KickMembers,
  PermissionsBitField.Flags.ModerateMembers,
];

/**
 * Every command, in the order the panel shows it.
 *
 * `when` hides a command while its module is off for the server.
 */
export const HELP_COMMANDS = Object.freeze([
  {
    name: 'about',
    team: false,
    description: whatFableAndFableConnectAre,
  },
  {
    name: 'help',
    team: false,
    description: thisListPressTheButtonToSwitch,
  },
  {
    name: 'invites',
    team: false,
    description: showsHowManyMembersSomeoneInvited,
  },
  {
    name: 'report',
    team: false,
    description: reportsAMemberToTheTeamYou,
  },
  {
    name: 'voice',
    team: false,
    description:
      yourOwnTemporaryVoiceChannelCreateIt,
    when: (stores, guildId) => stores?.voiceChannels?.get?.(guildId)?.enabled === true,
  },
  {
    name: 'setup',
    team: true,
    description:
      setsUpJoinRolesSpamProtectionModeration,
  },
  {
    name: 'ban',
    team: true,
    description: bansAMemberWithAReason,
  },
  {
    name: 'kick',
    team: true,
    description: kicksAMemberWithAReason,
  },
  {
    name: 'timeout',
    team: true,
    description: timesOutAMemberForAChosen,
  },
  {
    name: 'untimeout',
    team: true,
    description: endsATimeoutBeforeItsTimeIs,
  },
  {
    name: 'warn',
    team: true,
    description: addsAWarningToAMember,
  },
  {
    name: 'warnings',
    team: true,
    description: listsTheWarningsOfAMemberDelete,
  },
  {
    name: 'cleanup',
    team: true,
    description: deletesUpTo100Messages,
  },
]);

/** True when the member may open the team list. */
export function canSeeTeamCommands(member) {
  if (!member) return false;
  const guild = member.guild;
  if (guild?.ownerId && member.id === guild.ownerId) return true;
  return TEAM_PERMISSIONS.some((flag) => member.permissions?.has?.(flag));
}

/** The commands of one view that apply to the server right now. */
export function visibleCommands({ team = false, stores, guildId } = {}) {
  return HELP_COMMANDS.filter(
    (command) => command.team === team && (!command.when || command.when(stores, guildId)),
  );
}

/** The panel of one view. */
export function buildHelpPayload({ view = 'all', stores, guildId, member } = {}) {
  const team = view === 'team' && canSeeTeamCommands(member);
  const list = visibleCommands({ team, stores, guildId });

  // One command per block: the name on one line, the text below it.
  const body = list.map((command) => `**/${command.name}**\n${command.description}`).join('\n\n');

  const lines = [
    team ? '## Help: team commands' : '## Help',
    team
      ? adminCommandsExplanation
      : everyCommandHereWorksForEveryMember,
    '',
    body,
  ];

  lines.push('', `-# Fable ${displayVersion()}`);

  const container = textContainer(lines.join('\n'));

  if (team) {
    container.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(HELP_IDS.all)
          .setLabel('Commands for everyone')
          .setStyle(ButtonStyle.Secondary),
      ),
    );
  } else if (canSeeTeamCommands(member)) {
    container.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(HELP_IDS.team)
          .setLabel('Team commands')
          .setStyle(ButtonStyle.Secondary),
      ),
    );
  }

  return {
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    components: [container],
  };
}

/** Switches the two lists. Returns false for every other interaction. */
export async function handleHelpComponent(interaction, stores) {
  const customId = String(interaction?.customId ?? '');
  if (customId !== HELP_IDS.all && customId !== HELP_IDS.team) return false;

  const view = customId === HELP_IDS.team ? 'team' : 'all';
  await interaction
    .update(
      buildHelpPayload({
        view,
        stores,
        guildId: interaction.guildId,
        member: interaction.member,
      }),
    )
    .catch(() => {});
  return true;
}
