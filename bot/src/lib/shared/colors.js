/**
 * The accent colours of every Fable message.
 *
 * One source for all containers, so a new answer cannot invent its own colour.
 * `default` and `info` are the /about purple on purpose: a normal answer and an
 * informational answer look the same.
 */

/**
 * Every colour of Fable, written once, as hex text. Change a value here and
 * every message follows.
 */
const PALETTE = Object.freeze({
  /** The normal accent, the same purple as /about. */
  default: '#a081f4',
  /** Neutral information: lists, panels, counts. */
  info: '#a081f4',
  /** Something needs attention, for example warnings or a full channel. */
  warning: '#faa61a',
  /** An action worked. */
  success: '#57f287',
  /** An action failed or was refused. */
  error: '#ed4245',
  /** A member was kicked. */
  kick: '#e67e22',
  /** A member was timed out. */
  timeout: '#fee75c',
  /** Discord blue: the colour a message shows when it has none of its own. */
  blurple: '#5865f2',
  /** Default colour of a junior team category. */
  teamJunior: '#f0b232',
  /** Default colour of a senior team category. */
  teamSenior: '#ffcc4d',
  /** Accent of the default application ticket. */
  application: '#4a9fd8',
  /** The value Discord uses for a role without a colour. */
  roleNone: '#000000',
});

/** Accent colours as numbers, the form Discord wants. */
export const COLORS = Object.freeze({
  default: hexToNumber(PALETTE.default),
  info: hexToNumber(PALETTE.info),
  warning: hexToNumber(PALETTE.warning),
  success: hexToNumber(PALETTE.success),
  error: hexToNumber(PALETTE.error),
  kick: hexToNumber(PALETTE.kick),
  timeout: hexToNumber(PALETTE.timeout),
});

/** The same palette as hex text, for the message builder, settings and the API. */
export const COLOR_HEX = Object.freeze({
  ...PALETTE,
  /** The colour stored for a message that has no accent of its own yet. */
  fallback: PALETTE.blurple,
  /** The middle team category uses the same blue as an empty message. */
  teamMember: PALETTE.blurple,
});

/** Every tone name that `toneColor` accepts. */
export const TONES = Object.freeze(['default', 'info', 'warning', 'success', 'error']);

/** The colour of a tone; an unknown tone falls back to the default. */
export function toneColor(tone) {
  return COLORS[tone] ?? COLORS.default;
}

/** Turns `#a081f4` into the number Discord uses. */
function hexToNumber(hex) {
  return Number.parseInt(hex.slice(1), 16);
}
