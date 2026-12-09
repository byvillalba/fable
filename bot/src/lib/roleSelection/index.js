/**
 * Public exports for the roleSelection area. Import this file from outside the folder.
 */
export { MAX_ROLES_PER_OPTION, MAX_ROLE_MENUS, MAX_ROLE_OPTIONS, REMOVE_ALL_MODES, REMOVE_ALL_POSITIONS, ROLE_MENU_PREFIX, ROLE_MENU_REMOVE_ALL_VALUE } from './constants.js';
export { canAssignRole, dangerousPermissionsForRole, ensureRoleMenuResetAction, roleMenuPayload, roleMenuResetActionName } from './payload.js';
export { RoleMenuStore } from './store.js';
export { buildRoleMenuRow, buildRoleMenuRows, roleMenuComponentsWithoutSelections, roleMenuIds, selectedRoleMenus } from './render.js';
export { applyRoleSelection, clearRoleMenuSelection, handleRoleMenuInteraction, isRoleMenuInteraction, isRoleMenuMessageFromBot, removeRoleMenuRoles, roleMenuResultContainer } from './interactions.js';
