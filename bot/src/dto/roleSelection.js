/**
 * Role menus with live role names and permission warnings.
 */

import { roleMenuPayload } from '../lib/roleSelection/index.js';

/** Reusable role menus with live role names and permission warnings. */
export function roleMenusPayload(context, guild) {
  return (context.roleMenus?.list?.(guild.id) ?? []).map((menu) =>
    roleMenuPayload(guild, menu),
  );
}
