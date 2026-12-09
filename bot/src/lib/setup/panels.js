/**
 * The Components V2 panels of /setup.
 *
 * Every panel uses the same frame: title and status at the top, the buttons
 * that change the state beside them, then a description, then the saved
 * settings, then the controls. Dividers separate the three text blocks, so a
 * member sees at once whether the module is on and what it is set to.
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  MessageFlags,
  RoleSelectMenuBuilder,
  SectionBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { toneColor } from '../shared/colors.js';
import { textContainer } from '../shared/embedV2.js';
import { MAX_JOIN_RULES, MAX_ROLES_PER_RULE } from '../joinRoles/index.js';
import { WARNING_RETENTION_DAYS } from '../moderation/index.js';
import { DEFAULT_VOICE_NAME_TEMPLATE } from '../voiceChannels/index.js';
import {
  SECURITY_ACTION_CHOICES,
  SECURITY_CHECK_BUTTONS,
  SECURITY_PANEL_IDS,
} from './securityPanel.js';
import {
  banKickWarnAndTimeOutMembers,
  botMessagesAndTheAnswersToSlash,
  busyValueMustBeAtLeast,
  catchSpamBotsWithAutomaticTimeoutsKicks,
  deleteEveryMessageInOneChannelRight,
  everyMemberMessageInTheTrapChannel,
  fableDeletesEveryMemberMessage,
  fableLogsEveryBanKickTimeout,
  fableSetsTheQuietValueWhile,
  fableTakesTheCategoryOfThatChannel,
  giveNewMembersRolesAutomaticallyAfterThey,
  membersWhoJoinThePickedVoiceChannel,
  pickAChannelThatOnlyExists,
  pickTheChannelAndBothValuesThen,
  pickTheChannelAndTheValuesThen,
  pickTheChannelThenPressTurn,
  pickTheTrapChannelThenPressSwitch,
  pickTheVoiceChannelThenPressTurn,
  pressACheckButtonToSwitch,
  raiseOrLowerSlowModeAutomaticallyFrom,
  temporaryVoiceChannelsThatMembersCreate,
  turnItOffBeforeYouChange,
  turnItOffBeforeYouPickAnother,
  warningsCanExpireAWarningThatExpired,
} from './messages.js';
import { DASHBOARD_NEEDED } from '../shared/messages.js';

/** The hosted dashboard, the only target of the menu button. */
export const SETUP_DASHBOARD_URL = 'https://dashboard.fableconnect.app';

/** The custom IDs of the setup panels. */
export const SETUP_IDS = Object.freeze({
  menu: 'setup:menu',
  home: 'setup:home',
  roles: 'setup:pick:roles',
  delay: 'setup:pick:delay',
  channel: 'setup:pick:channel',
  quiet: 'setup:pick:quiet',
  busy: 'setup:pick:busy',
  rule: 'setup:pick:rule',
  log: 'setup:pick:log',
  warnings: 'setup:warnings',
  retention: 'setup:pick:retention',
  apply: 'setup:apply',
  off: 'setup:off',
  saveRule: 'setup:rule:save',
});

/**
 * The modules the menu offers, in the order the panel shows them.
 *
 * The descriptions repeat the wording of the dashboard pages, so a member reads
 * the same sentence in Discord and in the dashboard.
 */
export const SETUP_MODULES = Object.freeze([
  {
    key: 'join-roles',
    label: 'Join Roles',
    description: giveNewMembersRolesAutomaticallyAfterThey,
  },
  {
    key: 'security',
    label: 'Spam Protection',
    description: catchSpamBotsWithAutomaticTimeoutsKicks,
  },
  {
    key: 'moderation',
    label: 'Moderation',
    description: banKickWarnAndTimeOutMembers,
  },
  {
    key: 'candy',
    label: 'Free Candy for Spammers',
    description: pickAChannelThatOnlyExists,
  },
  {
    key: 'voice',
    label: 'Voice Channels',
    description:
      temporaryVoiceChannelsThatMembersCreate,
  },
  {
    key: 'slow-mode',
    label: 'Auto Slowmode',
    description: raiseOrLowerSlowModeAutomaticallyFrom,
  },
  {
    key: 'auto-delete',
    label: 'Auto Delete',
    description: deleteEveryMessageInOneChannelRight,
  },
]);

/** The delays in seconds; 5 seconds is the default. */
export const JOIN_ROLE_DELAYS = Object.freeze([0, 3, 5, 10, 15, 20, 25, 30]);

/** One default delay, also used when a rule has none. */
export const DEFAULT_JOIN_ROLE_DELAY_SECONDS = 5;

/** The slow-mode values the dropdowns offer. */
export const SLOW_MODE_CHOICES = Object.freeze([0, 1, 2, 3, 5, 6, 10, 15, 20, 30, 60, 120]);

/** True for every custom ID of the setup panels. */
export function isSetupId(customId) {
  return String(customId ?? '').startsWith('setup:');
}

/** The module entry of a key, or null. */
export function moduleFor(key) {
  return SETUP_MODULES.find((entry) => entry.key === key) ?? null;
}

/** The short dashboard text of a module. */
function moduleDescription(key) {
  return moduleFor(key)?.description ?? '';
}

/** True for a custom ID that belongs to the spam-protection panel. */
export function isSecurityPanelId(customId) {
  return String(customId ?? '').startsWith(SECURITY_PANEL_IDS.prefix);
}

/** The button that returns to the module list. */
function backButton() {
  return new ButtonBuilder()
    .setCustomId(SETUP_IDS.home)
    .setLabel('Back to modules')
    .setStyle(ButtonStyle.Secondary);
}

/** The primary action button of a module: switch on while off, and the reverse. */
function stateButton({ on, labelOn = 'Turn on', labelOff = 'Turn off' }) {
  return on
    ? new ButtonBuilder().setCustomId(SETUP_IDS.off).setLabel(labelOff).setStyle(ButtonStyle.Danger)
    : new ButtonBuilder().setCustomId(SETUP_IDS.apply).setLabel(labelOn).setStyle(ButtonStyle.Primary);
}

/**
 * The frame every module panel uses.
 *
 * Title and status, the state button, a divider, the description, a divider, the
 * saved settings, then the controls. Discord allows at most 5 rows and 10
 * children in one container, so the controls stay at 4 rows.
 */
function panelBlocks({ title, on, labels, description, settings, notice = '', controls = [] }) {
  const container = textContainer(`## ${title}\n**Status:** ${on ? 'On' : 'Off'}`);

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      stateButton({ on, labelOn: labels?.on, labelOff: labels?.off }),
      backButton(),
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(description));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(notice ? `${settings}\n\n${notice}` : settings),
  );
  if (controls.length) container.addActionRowComponents(...controls.slice(0, 4));

  return {
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    components: [container],
  };
}

/** The draft of one join-role rule: an existing one, or a new one when -1. */
export function joinRuleDraft(index, rules = []) {
  const rule = Number(index) >= 0 ? rules[Number(index)] : null;
  return {
    ruleIndex: rule ? Number(index) : -1,
    roleIds: Array.isArray(rule?.roleIds) ? [...rule.roleIds] : [],
    delaySeconds: rule?.waitSeconds ?? DEFAULT_JOIN_ROLE_DELAY_SECONDS,
  };
}

/** The existing values of one module, so the panel opens on the saved state. */
export function initialValues(moduleKey, guild, stores) {
  switch (moduleKey) {
    case 'join-roles': {
      const rules = stores.joinRoles.get(guild.id).rules ?? [];
      return joinRuleDraft(rules.length ? 0 : -1, rules);
    }
    case 'moderation': {
      const config = stores.moderation.stateFor(guild.id);
      return {
        channelId: config.channelId ?? '',
        warnings: config.warningsEnabled !== false,
        retentionDays: config.warningRetentionDays ?? null,
      };
    }
    case 'candy':
      return { channelId: stores.security.get(guild.id).candyChannelId ?? '' };
    case 'voice':
      return { channelId: stores.voiceChannels.get(guild.id).triggerChannelId ?? '' };
    case 'slow-mode': {
      const config = stores.dynamicSlowMode.get(guild.id);
      return {
        channelId: config.channelId ?? '',
        quiet: config.quietSeconds ?? 2,
        busy: config.busySeconds ?? 6,
      };
    }
    case 'auto-delete':
      return { channelId: stores.autoDelete.get(guild.id).channelId ?? '' };
    default:
      return {};
  }
}

/** The panel the command opens: the title, the dashboard note and the modules. */
export function menuPayload() {
  const select = new StringSelectMenuBuilder()
    .setCustomId(SETUP_IDS.menu)
    .setPlaceholder('Pick a module to set up')
    .addOptions(
      SETUP_MODULES.map((entry) => ({
        value: entry.key,
        label: entry.label,
        description: entry.description.slice(0, 100),
      })),
    );

  // One line per feature, with its own text below it and a gap before the next.
  const features = SETUP_MODULES.map(
    (entry) => `**${entry.label}**\n${entry.description}`,
  ).join('\n\n');

  const dashboard = new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel('Dashboard')
    .setURL(SETUP_DASHBOARD_URL);

  const container = textContainer(
    '## Setup\nSet up one module at a time, right here in Discord. Pick it below, then change the settings in the next panel.',
  );
  container.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          '**Not every module works with this command.**\n' +
            DASHBOARD_NEEDED,
        ),
      )
      .setButtonAccessory(dashboard),
  );
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(features));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(select));

  return {
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    components: [container],
  };
}

/**
 * One module panel with its controls.
 *
 * The tone colours the panel: a saved module turns green, a refused one red.
 */
export function modulePayload({ moduleKey, guild, stores, values, notice = '', tone = 'default' }) {
  const build = PANELS[moduleKey];
  if (!build) return menuPayload();
  const payload = build({ guild, stores, values, notice });
  payload.components[0]?.setAccentColor?.(toneColor(tone));
  return payload;
}

/** The text of the saved channel, or a hint when nothing is saved. */
function channelText(channelId) {
  return channelId ? `<#${channelId}>` : '_not set_';
}

const PANELS = {
  'join-roles': ({ guild, stores, values, notice }) => {
    const config = stores.joinRoles.get(guild.id);
    const rules = config.rules ?? [];
    const index = Number(values.ruleIndex);
    const editing = index >= 0 && rules[index];

    const settings = [
      ...Array.from({ length: MAX_JOIN_RULES }, (_, slot) => {
        const rule = rules[slot];
        if (!rule) return `**Rule ${slot + 1}:** _not set_`;
        const names = roleNames(guild, rule.roleIds) || '_no roles_';
        return `**Rule ${slot + 1}:** ${names} · ${rule.waitSeconds} s`;
      }),
      '',
      editing ? `-# You edit rule ${index + 1}.` : '-# You add a new rule.',
    ].join('\n');

    const ruleSelect = new StringSelectMenuBuilder()
      .setCustomId(SETUP_IDS.rule)
      .setPlaceholder('Rule to edit')
      .addOptions(
        Array.from({ length: MAX_JOIN_RULES }, (_, slot) => {
          const rule = rules[slot];
          const label = rule
            ? `Rule ${slot + 1}: ${roleNames(guild, rule.roleIds)} (${rule.waitSeconds} s)`
            : `Rule ${slot + 1}: not set`;
          return {
            value: String(slot),
            label: label.slice(0, 100),
            default: index === slot,
          };
        }),
      );

    return panelBlocks({
      title: 'Join Roles',
      on: config.enabled === true,
      labels: { on: 'Turn on join roles', off: 'Turn off join roles' },
      description: [
        moduleDescription('join-roles'),
        '',
        `Pick a rule slot, then up to ${MAX_ROLES_PER_RULE} roles and the delay.`,
        '**Save this rule** writes the rule. A saved rule is changed in its own slot.',
      ].join('\n'),
      settings,
      notice,
      controls: [
        new ActionRowBuilder().addComponents(ruleSelect),
        new ActionRowBuilder().addComponents(
          new RoleSelectMenuBuilder()
            .setCustomId(SETUP_IDS.roles)
            .setPlaceholder(
              values.roleIds.length ? roleNames(guild, values.roleIds) : 'Pick the roles',
            )
            .setMinValues(0)
            .setMaxValues(MAX_ROLES_PER_RULE),
        ),
        new ActionRowBuilder().addComponents(
          numberSelect({
            customId: SETUP_IDS.delay,
            placeholder: 'Delay before the roles are added',
            values: JOIN_ROLE_DELAYS,
            current: values.delaySeconds,
            label: (seconds) =>
              seconds === DEFAULT_JOIN_ROLE_DELAY_SECONDS ? '5 s (default)' : `${seconds} s`,
          }),
        ),
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(SETUP_IDS.saveRule)
            .setLabel(editing ? 'Save this rule' : 'Add this rule')
            .setStyle(ButtonStyle.Success),
        ),
      ],
    });
  },

  security: ({ guild, stores, notice }) => securityPanel(stores.security.get(guild.id), notice),

  moderation: ({ guild, stores, values, notice }) => {
    const config = stores.moderation.stateFor(guild.id);
    const warnings = values.warnings !== false;
    const retention = values.retentionDays ?? null;

    return panelBlocks({
      title: 'Moderation',
      on: config.enabled === true,
      labels: { on: 'Turn on', off: 'Turn off' },
      description: [
        moduleDescription('moderation'),
        '',
        fableLogsEveryBanKickTimeout,
        warningsCanExpireAWarningThatExpired,
        pickTheChannelAndTheValuesThen,
      ].join('\n'),
      settings: [
        `**Log channel:** ${channelText(config.channelId)}`,
        `**Warnings:** ${warnings ? 'On' : 'Off'}`,
        `**Delete warnings after:** ${retention ? `${retention} days` : 'Never'}`,
      ].join('\n'),
      notice,
      controls: [
        channelRow({
          customId: SETUP_IDS.log,
          placeholder: values.channelId ? `Channel ${values.channelId}` : 'Pick the moderation log channel',
          types: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
        }),
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(SETUP_IDS.warnings)
            .setLabel(`Warnings: ${warnings ? 'On' : 'Off'}`)
            .setStyle(warnings ? ButtonStyle.Success : ButtonStyle.Secondary),
        ),
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(SETUP_IDS.retention)
            .setPlaceholder('Delete warnings after')
            .addOptions(
              WARNING_RETENTION_DAYS.map((days) => ({
                value: String(days),
                label: `${days} days`,
                default: Number(retention) === days,
              })),
            )
            .addOptions({ value: 'never', label: 'Never', default: retention === null }),
        ),
      ],
    });
  },

  candy: ({ guild, stores, values, notice }) => {
    const config = stores.security.get(guild.id);
    const on = config.candyEnabled === true;
    return panelBlocks({
      title: 'Free Candy for Spammers',
      on,
      labels: { on: 'Switch on', off: 'Switch off' },
      description: [
        moduleDescription('candy'),
        '',
        everyMemberMessageInTheTrapChannel,
        on ? turnItOffBeforeYouPickAnother : pickTheTrapChannelThenPressSwitch,
      ].join('\n'),
      settings: `**Trap channel:** ${channelText(config.candyChannelId)}`,
      notice,
      controls: [
        channelRow({
          customId: SETUP_IDS.channel,
          placeholder: values.channelId ? `Channel ${values.channelId}` : 'Pick the trap channel',
          types: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
        }),
      ],
    });
  },

  voice: ({ guild, stores, values, notice }) => {
    const config = stores.voiceChannels.get(guild.id);
    const on = config.enabled === true;
    const category = config.categoryId
      ? (guild.channels.cache.get(config.categoryId)?.name ?? config.categoryId)
      : '_not set_';
    return panelBlocks({
      title: 'Voice Channels',
      on,
      labels: { on: 'Turn on', off: 'Turn off' },
      description: [
        moduleDescription('voice'),
        '',
        membersWhoJoinThePickedVoiceChannel,
        fableTakesTheCategoryOfThatChannel,
        on ? turnItOffBeforeYouPickAnother : pickTheVoiceChannelThenPressTurn,
      ].join('\n'),
      settings: [
        `**Channel:** ${channelText(config.triggerChannelId)}`,
        `**Category:** ${category}`,
        `**Name of a new channel:** ${config.nameTemplate || DEFAULT_VOICE_NAME_TEMPLATE}`,
      ].join('\n'),
      notice,
      controls: [
        channelRow({
          customId: SETUP_IDS.channel,
          placeholder: values.channelId ? `Channel ${values.channelId}` : 'Pick the join-to-create channel',
          types: [ChannelType.GuildVoice],
        }),
      ],
    });
  },

  'slow-mode': ({ guild, stores, values, notice }) => {
    const config = stores.dynamicSlowMode.get(guild.id);
    const on = config.enabled === true;
    return panelBlocks({
      title: 'Auto Slowmode',
      on,
      labels: { on: 'Turn on', off: 'Turn off' },
      description: [
        moduleDescription('slow-mode'),
        '',
        fableSetsTheQuietValueWhile,
        busyValueMustBeAtLeast,
        on
          ? turnItOffBeforeYouChange
          : pickTheChannelAndBothValuesThen,
      ].join('\n'),
      settings: [
        `**Channel:** ${channelText(config.channelId)}`,
        `**Quiet slow mode:** ${values.quiet} s`,
        `**Busy slow mode:** ${values.busy} s`,
      ].join('\n'),
      notice,
      controls: [
        channelRow({
          customId: SETUP_IDS.channel,
          placeholder: values.channelId ? `Channel ${values.channelId}` : 'Pick the channel to watch',
          types: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
        }),
        new ActionRowBuilder().addComponents(
          numberSelect({
            customId: SETUP_IDS.quiet,
            placeholder: 'Quiet slow mode',
            values: SLOW_MODE_CHOICES,
            current: values.quiet,
            label: (seconds) => `Quiet: ${seconds} s`,
          }),
        ),
        new ActionRowBuilder().addComponents(
          numberSelect({
            customId: SETUP_IDS.busy,
            placeholder: 'Busy slow mode',
            values: SLOW_MODE_CHOICES,
            current: values.busy,
            label: (seconds) => `Busy: ${seconds} s`,
          }),
        ),
      ],
    });
  },

  'auto-delete': ({ guild, stores, values, notice }) => {
    const config = stores.autoDelete.get(guild.id);
    const on = config.enabled === true;
    return panelBlocks({
      title: 'Auto Delete',
      on,
      labels: { on: 'Turn on', off: 'Turn off' },
      description: [
        moduleDescription('auto-delete'),
        '',
        fableDeletesEveryMemberMessage,
        botMessagesAndTheAnswersToSlash,
        on ? turnItOffBeforeYouPickAnother : pickTheChannelThenPressTurn,
      ].join('\n'),
      settings: `**Channel:** ${channelText(config.channelId)}`,
      notice,
      controls: [
        channelRow({
          customId: SETUP_IDS.channel,
          placeholder: values.channelId ? `Channel ${values.channelId}` : 'Pick the channel to keep empty',
          types: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
        }),
      ],
    });
  },
};

/** The spam-protection panel with the current settings. */
export function securityPanel(config = {}, notice = '') {
  const checks = config.checks ?? {};
  const action = config.spamAction ?? 'timeout';
  const actionLabel =
    SECURITY_ACTION_CHOICES.find((entry) => entry.value === action)?.label ?? action;

  return panelBlocks({
    title: 'Spam Protection',
    on: config.enabled === true,
    labels: { on: 'Turn on', off: 'Turn off' },
    description: [
      moduleDescription('security'),
      '',
      ...SECURITY_CHECK_BUTTONS.map((entry) => `**${entry.label}:** ${entry.hint}`),
      '',
      pressACheckButtonToSwitch,
    ].join('\n'),
    settings: [
      ...SECURITY_CHECK_BUTTONS.map(
        (entry) => `**${entry.label}:** ${checks[entry.key] ? 'On' : 'Off'}`,
      ),
      '',
      `**Action when a spammer is found:** ${actionLabel}`,
    ].join('\n'),
    notice,
    controls: [
      new ActionRowBuilder().addComponents(
        SECURITY_CHECK_BUTTONS.map((entry) =>
          new ButtonBuilder()
            .setCustomId(entry.customId)
            .setLabel(`${entry.label}: ${checks[entry.key] ? 'On' : 'Off'}`)
            .setStyle(checks[entry.key] ? ButtonStyle.Success : ButtonStyle.Secondary),
        ),
      ),
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(SECURITY_PANEL_IDS.action)
          .setPlaceholder('Action for detected spam')
          .addOptions(
            SECURITY_ACTION_CHOICES.map((entry) => ({
              value: entry.value,
              label: entry.label,
              default: entry.value === action,
            })),
          ),
      ),
    ],
  });
}

/** One row with a number dropdown and the current value marked. */
function numberSelect({ customId, placeholder, values, current, label }) {
  return new StringSelectMenuBuilder()
    .setCustomId(customId)
    .setPlaceholder(placeholder)
    .addOptions(
      values.map((value) => ({
        value: String(value),
        label: label(value),
        default: Number(current) === Number(value),
      })),
    );
}

/** One row with a channel dropdown; the placeholder names the saved channel. */
function channelRow({ customId, placeholder, types }) {
  return new ActionRowBuilder().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .addChannelTypes(...types),
  );
}

function roleNames(guild, roleIds) {
  return (Array.isArray(roleIds) ? roleIds : [])
    .map((roleId) => guild?.roles?.cache?.get?.(roleId)?.name)
    .filter(Boolean)
    .map((name) => `**${name}**`)
    .join(', ');
}
