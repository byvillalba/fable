import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from 'discord.js';
import {
  isApplicationReviewAction,
  isApplicationReviewCustomId,
  reviewPlaceholderCustomId,
} from '../applications/review.js';
import {
  dropdownOptionHasNoValidAction,
  dropdownOptionsCanOnlyRunMessageActions,
  linkButtonNeedsValidUrl,
  reviewButtonsCannotUseTheLinkStyle,
  thatButtonActionNoLongerExists,
} from './messages.js';

const BUTTON_STYLES = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
  link: ButtonStyle.Link,
};

/**
 * Resolves the buttons and dropdown of a part against the stored actions.
 * Message actions stay clickable, link actions become link buttons. With
 * `strict` a missing action is an error; otherwise the entry is dropped.
 */
export function resolvePartComponents(part = {}, actions, { strict = true } = {}) {
  const buttons = (Array.isArray(part?.buttons) ? part.buttons : [])
    .map((button) => {
      const rawActionId = String(button?.actionId ?? '');
      const reviewAction =
        isApplicationReviewAction(rawActionId) || isApplicationReviewCustomId(rawActionId);
      const action = rawActionId && !reviewAction ? actions.get(rawActionId) : null;
      if (rawActionId && !reviewAction && !action) {
        if (strict) throw new Error(thatButtonActionNoLongerExists);
        return null;
      }

      // A link action or a URL typed into the button itself turns the button
      // into a link button; everything else runs a message action.
      const directUrl = String(button?.url ?? '').trim();
      const linkStyle = String(button?.style ?? '') === 'link';
      if (reviewAction && linkStyle) {
        if (strict) throw new Error(reviewButtonsCannotUseTheLinkStyle);
        return null;
      }

      let url = '';
      if (action?.type === 'link') {
        url = action.url;
      } else if (!action && !reviewAction && (linkStyle || directUrl)) {
        if (!/^https?:\/\/\S+$/i.test(directUrl)) {
          if (strict) throw new Error(linkButtonNeedsValidUrl);
          return null;
        }
        url = directUrl;
      }

      return {
        ...button,
        style: url ? 'link' : linkStyle ? 'secondary' : button?.style,
        url,
        actionId: reviewAction ? rawActionId : action && action.type !== 'link' ? action.id : '',
      };
    })
    .filter(Boolean);

  let select = null;
  if (part?.select && Array.isArray(part.select.options) && part.select.options.length) {
    const options = part.select.options
      .map((option) => {
        const action = option?.actionId ? actions.get(String(option.actionId)) : null;
        if (!action) {
          if (strict) throw new Error(dropdownOptionHasNoValidAction);
          return null;
        }
        if (action.type === 'link') {
          if (strict) throw new Error(dropdownOptionsCanOnlyRunMessageActions);
          return null;
        }
        return { ...option, actionId: action.id };
      })
      .filter(Boolean);

    if (options.length) select = { ...part.select, options };
  }

  return { ...part, buttons, select };
}

/**
 * Builds the action rows for one message part. Link buttons carry their URL,
 * every other button and dropdown option runs an action (`act:<id>:<ephemeral>`
 * and `<id>|<ephemeral>` values).
 */
export function buildComponents(part = {}, { previewButtonId = '' } = {}) {
  const rows = [];

  const buttons = Array.isArray(part.buttons) ? part.buttons.slice(0, 5) : [];
  if (buttons.length) {
    const row = new ActionRowBuilder();
    for (const button of buttons) {
      const actionId = String(button.actionId ?? '');
      const reviewAction =
        isApplicationReviewAction(actionId) || isApplicationReviewCustomId(actionId);
      const isLink = Boolean(button.url) && !button.actionId;
      const builder = new ButtonBuilder()
        .setLabel(String(button.label || 'Open').slice(0, 80))
        .setStyle(isLink ? ButtonStyle.Link : BUTTON_STYLES[button.style] || ButtonStyle.Secondary);

      if (button.emoji) {
        try {
          builder.setEmoji(button.emoji);
        } catch {
          /* ignore invalid emoji input */
        }
      }

      if (isLink) {
        builder.setURL(button.url);
      } else if (previewButtonId) {
        builder.setCustomId(previewButtonId);
      } else if (isApplicationReviewCustomId(actionId)) {
        builder.setCustomId(actionId);
      } else if (reviewAction) {
        builder.setCustomId(reviewPlaceholderCustomId(actionId));
      } else {
        builder.setCustomId(`act:${button.actionId || 'none'}:${button.ephemeral ? 1 : 0}`);
      }

      row.addComponents(builder);
    }
    rows.push(row);
  }

  const select = part.select;
  if (select && Array.isArray(select.options) && select.options.length) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId('msgsel')
      .setPlaceholder(String(select.placeholder || 'Select an option').slice(0, 150))
      .addOptions(
        select.options.slice(0, 25).map((option, index) => ({
          label: String(option.label || `Option ${index + 1}`).slice(0, 100),
          value: `${option.actionId || 'none'}|${option.ephemeral ? 1 : 0}`.slice(0, 100),
          description: option.description ? String(option.description).slice(0, 100) : undefined,
        })),
      );
    rows.push(new ActionRowBuilder().addComponents(menu));
  }

  return rows;
}
