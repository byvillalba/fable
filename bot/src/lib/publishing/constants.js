/**
 * Limits and defaults of the publishing templates.
 *
 * The numbers live here so the store, the dashboard and the Discord panel
 * enforce the same limits.
 */

/** Templates one server can keep. */
export const MAX_PUBLISH_TEMPLATES = 10;

/** Variables one template can define; a Discord modal holds five fields. */
export const MAX_PUBLISH_VARIABLES = 5;

/** Longest value one variable can fill in. */
export const MAX_VARIABLE_VALUE = 4000;

/** Longest template name. */
export const MAX_TEMPLATE_NAME = 80;

/** Ping roles one template or one post can mention. */
export const MAX_PING_ROLES = 3;

/** A template keeps at most one variable with this key. */
export const VARIABLE_KEY = /^[a-z][a-z0-9_]{0,23}$/;

/** Shortest accepted placeholder name. */
export const MIN_VARIABLE_KEY = 2;
