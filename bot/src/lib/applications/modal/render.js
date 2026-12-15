import { reviewButton, reviewCustomId } from '../review.js';
import { COLOR_HEX } from '../../shared/colors.js';
import { dateTimeForGuild, formatDateTime } from '../../shared/dateFormat.js';
import { text } from '../../shared/text.js';
import { defaultApplicationModal } from './normalize.js';
import { MAX_MODAL_COMPONENTS, MAX_TITLE_LENGTH } from './constants.js';

export function labelPayload(component, index) {
  const customId = `m${index}`;
  const common = {
    custom_id: customId,
    required: component.required,
  };

  if (component.type === 'textInput') {
    return {
      type: 4,
      ...common,
      style: component.style === 'paragraph' ? 2 : 1,
      min_length: component.minLength,
      max_length: component.maxLength,
      ...(component.placeholder ? { placeholder: component.placeholder } : {}),
    };
  }

  if (component.type === 'stringSelect') {
    return {
      type: 3,
      ...common,
      options: component.options,
      min_values: component.minValues || undefined,
      max_values: component.maxValues,
      ...(component.placeholder ? { placeholder: component.placeholder } : {}),
    };
  }

  if (component.type === 'userSelect') return { type: 5, ...common, min_values: component.minValues || undefined, max_values: component.maxValues, ...(component.placeholder ? { placeholder: component.placeholder } : {}) };
  if (component.type === 'roleSelect') return { type: 6, ...common, min_values: component.minValues || undefined, max_values: component.maxValues, ...(component.placeholder ? { placeholder: component.placeholder } : {}) };
  if (component.type === 'mentionableSelect') return { type: 7, ...common, min_values: component.minValues || undefined, max_values: component.maxValues, ...(component.placeholder ? { placeholder: component.placeholder } : {}) };
  if (component.type === 'channelSelect') return { type: 8, ...common, min_values: component.minValues || undefined, max_values: component.maxValues, ...(component.placeholder ? { placeholder: component.placeholder } : {}) };
  if (component.type === 'fileUpload') {
    return {
      type: 19,
      ...common,
      min_values: component.minValues,
      max_values: component.maxValues,
    };
  }
  if (component.type === 'radioGroup') {
    return { type: 21, ...common, options: component.options };
  }
  if (component.type === 'checkboxGroup') {
    return {
      type: 22,
      ...common,
      options: component.options,
      min_values: component.minValues,
      max_values: component.maxValues,
    };
  }

  return { type: 23, custom_id: customId, default: component.defaultValue };
}

/** Builds the raw Discord modal payload for an application rule. */
export function applicationModalPayload(rule, roleName) {
  const config = rule?.modal?.components?.length
    ? rule.modal
    : defaultApplicationModal(rule?.questions);
  const title = (config.title || `Apply: ${roleName || 'a role'}`).slice(0, MAX_TITLE_LENGTH);

  return {
    custom_id: `apply:${rule.id}`,
    title,
    components: config.components.map((component, index) => {
      if (component.type === 'textDisplay') {
        return { type: 10, content: component.content };
      }
      return {
        type: 18,
        label: component.label,
        ...(component.description ? { description: component.description } : {}),
        component: labelPayload(component, index),
      };
    }),
  };
}

export function optionLabels(options, values) {
  return values.map((value) => {
    const option = options.find((entry) => entry.value === value);
    return option?.label || value;
  });
}

export function fieldValue(read) {
  try {
    return read();
  } catch {
    return null;
  }
}

/**
 * Reads the submitted modal values and turns them into ticket answers. File
 * uploads become links, user/role/channel selections become mentions and
 * option values resolve back to their labels.
 */
export function readApplicationAnswers(rule, interaction) {
  const config = rule?.modal?.components?.length
    ? rule.modal
    : defaultApplicationModal(rule?.questions);
  const answers = [];

  config.components.forEach((component, index) => {
    if (component.type === 'textDisplay') return;
    const customId = `m${index}`;
    let answer = '';

    if (component.type === 'textInput') {
      answer = String(fieldValue(() => interaction.fields.getTextInputValue(customId)) ?? '').trim();
    } else if (component.type === 'stringSelect') {
      const values = fieldValue(() => interaction.fields.getStringSelectValues(customId)) ?? [];
      answer = optionLabels(component.options, values).join(', ');
    } else if (component.type === 'userSelect') {
      const users = fieldValue(() => interaction.fields.getSelectedUsers(customId));
      answer = users ? users.map((user) => `<@${user.id}>`).join(', ') : '';
    } else if (component.type === 'roleSelect') {
      const roles = fieldValue(() => interaction.fields.getSelectedRoles(customId));
      answer = roles ? roles.map((role) => `<@&${role.id}>`).join(', ') : '';
    } else if (component.type === 'mentionableSelect') {
      const selected = fieldValue(() => interaction.fields.getSelectedMentionables(customId));
      if (selected) {
        answer = [
          ...selected.users.map((user) => `<@${user.id}>`),
          ...selected.roles.map((role) => `<@&${role.id}>`),
        ].join(', ');
      }
    } else if (component.type === 'channelSelect') {
      const channels = fieldValue(() => interaction.fields.getSelectedChannels(customId));
      answer = channels ? channels.map((channel) => `<#${channel.id}>`).join(', ') : '';
    } else if (component.type === 'fileUpload') {
      const files = fieldValue(() => interaction.fields.getUploadedFiles(customId));
      answer = files
        ? files.map((file) => `[${file.name || 'file'}](${file.url})`).join(', ')
        : '';
    } else if (component.type === 'radioGroup') {
      const value = fieldValue(() => interaction.fields.getRadioGroup(customId));
      answer = value ? optionLabels(component.options, [value]).join(', ') : '';
    } else if (component.type === 'checkboxGroup') {
      const values = fieldValue(() => interaction.fields.getCheckboxGroup(customId)) ?? [];
      answer = optionLabels(component.options, values).join(', ');
    } else if (component.type === 'checkbox') {
      const checked = fieldValue(() => interaction.fields.getCheckbox(customId));
      answer = checked === null ? '' : checked ? 'Yes' : 'No';
    }

    if (answer) answers.push({ question: component.label, answer });
  });

  return answers;
}

/**
 * The default ticket message uses Components V2 so it matches the rest of the
 * dashboard's message editor. Placeholders are replaced per application.
 */
export function defaultTicketMessage() {
  return {
    mode: 'components',
    nodes: [
      {
        type: 'container',
        accentColor: COLOR_HEX.application,
        spoiler: false,
        items: [
          {
            type: 'content',
            content: '## Application: {role}\n{user} applied for **{role}**.',
            button: null,
          },
          { type: 'content', content: '{answers}', button: null },
          { type: 'separator', divider: true, spacing: 'small' },
          { type: 'content', content: 'Submitted {date}', button: null },
          { type: 'row', buttons: [reviewButton('accept'), reviewButton('reject')] },
        ],
      },
    ],
  };
}

/** The message a rule's ticket uses; null means no ticket message at all. */
export function ticketMessageForRule(rule) {
  if (!rule?.ticketMessage) return defaultTicketMessage();
  if (rule.ticketMessage.mode === 'none') return null;
  return rule.ticketMessage;
}

export function ticketMessageMode(rule) {
  if (!rule?.ticketMessage) return 'default';
  return rule.ticketMessage.mode === 'none' ? 'none' : 'custom';
}

export function answerText(entry) {
  return `**${entry.question}**\n${entry.answer}`;
}

export function formatAnswers(answers) {
  const content = (Array.isArray(answers) ? answers : [])
    .map(answerText)
    .join('\n\n');
  return content.slice(0, 3500);
}

/** Builds one text block per question, with separators between the answers. */
export function answerNodes(answers) {
  const nodes = [];
  let remaining = 3500;
  for (const entry of Array.isArray(answers) ? answers : []) {
    if (remaining <= 0) break;
    const content = answerText(entry).slice(0, remaining);
    if (!content) continue;
    if (nodes.length) {
      nodes.push({ type: 'separator', divider: true, spacing: 'small' });
    }
    nodes.push({ type: 'content', content, button: null });
    remaining -= content.length;
  }
  return nodes;
}

/** Replaces an exact {answers} component with separated answer components. */
export function expandAnswerNodes(nodes, answers) {
  return (Array.isArray(nodes) ? nodes : []).flatMap((node) => {
    if (node?.type === 'container') {
      return [{ ...node, items: expandAnswerNodes(node.items, answers) }];
    }
    if (
      node?.type === 'content' &&
      typeof node.content === 'string' &&
      node.content.trim() === '{answers}'
    ) {
      return answerNodes(answers);
    }
    return [node];
  });
}

export function replacePlaceholders(value, samples) {
  if (typeof value !== 'string') return value;
  return value.replace(
    /\{(user|username|server|role|answers|date)\}/g,
    (match, key) => samples[key] ?? match,
  );
}

export function renderButton(button, applicationId) {
  if (!button || typeof button !== 'object') return button;
  return { ...button, actionId: reviewCustomId(button.actionId, applicationId) };
}

export function renderNode(node, samples, applicationId) {
  if (!node || typeof node !== 'object') return node;
  const copy = structuredClone(node);
  const walk = (entry) => {
    if (typeof entry.content === 'string') entry.content = replacePlaceholders(entry.content, samples);
    if (entry.button) entry.button = renderButton(entry.button, applicationId);
    if (Array.isArray(entry.buttons)) {
      entry.buttons = entry.buttons.map((button) => renderButton(button, applicationId));
    }
    if (Array.isArray(entry.items)) entry.items.forEach(walk);
  };
  walk(copy);
  return copy;
}

/** Fills ticket placeholders in an embed or Components V2 message part. */
export function renderTicketMessage(part, { guild, role, user, application }) {
  const samples = {
    user: `<@${user.id}>`,
    username: user.username || user.tag || 'member',
    server: guild.name || 'this server',
    role: role?.name || 'the role',
    answers: formatAnswers(application?.answers),
    date: formatDateTime(application?.createdAt || Date.now(), dateTimeForGuild(guild)),
  };

  if (part.mode === 'components') {
    return {
      mode: 'components',
      nodes: expandAnswerNodes(part.nodes, application?.answers).map((node) =>
        renderNode(node, samples, application?.id),
      ),
    };
  }

  return {
    mode: 'embed',
    content: replacePlaceholders(part.content || '', samples),
    embed: part.embed
      ? {
          ...structuredClone(part.embed),
          ...(part.embed.title ? { title: replacePlaceholders(part.embed.title, samples) } : {}),
          ...(part.embed.description
            ? { description: replacePlaceholders(part.embed.description, samples) }
            : {}),
          ...(Array.isArray(part.embed.fields)
            ? {
                fields: part.embed.fields.map((field) => ({
                  ...field,
                  name: replacePlaceholders(field.name, samples),
                  value: replacePlaceholders(field.value, samples),
                })),
              }
            : {}),
          ...(part.embed.footer?.text
            ? {
                footer: {
                  ...part.embed.footer,
                  text: replacePlaceholders(part.embed.footer.text, samples),
                },
              }
            : {}),
        }
      : null,
    buttons: Array.isArray(part.buttons)
      ? part.buttons.map((button) => renderButton(button, application?.id))
      : [],
    select: part.select || null,
  };
}

export { MAX_MODAL_COMPONENTS };
