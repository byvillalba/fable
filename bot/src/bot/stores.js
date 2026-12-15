/**
 * Builds and loads every store and manager Fable needs.
 *
 * One object per feature, all sharing the same database handle. index.js hands
 * the result to the API and to the event listeners.
 */

import { ActionStore } from '../lib/actions/index.js';
import { ApplicationStore } from '../lib/applications/index.js';
import { AutoDeleteManager, AutoDeleteStore } from '../lib/autoDelete/index.js';
import { BotOwnerStore } from '../lib/core/dashboardAccess.js';
import { CanvasStore } from '../lib/canvas/index.js';
import { DynamicSlowModeManager, DynamicSlowModeStore } from '../lib/dynamicSlowMode/index.js';
import { GuildRetentionStore } from '../lib/core/guildRetention.js';
import { GuildStatsStore } from '../lib/core/guildStats.js';
import { InviteStatsStore, InviteStore, InviteTracker } from '../lib/invites/index.js';
import { JoinRolesStore } from '../lib/joinRoles/index.js';
import { MessageStore } from '../lib/messages/index.js';
import { ModerationStore, WarningStore } from '../lib/moderation/index.js';
import { PresenceStore } from '../lib/presence/index.js';
import { PublishingStore } from '../lib/publishing/index.js';
import { RoleMenuStore } from '../lib/roleSelection/index.js';
import { SecurityEnforcer, SecurityStore } from '../lib/security/index.js';
import { SettingsStore } from '../lib/settings/index.js';
import { StickyMessageManager, StickyMessageStore } from '../lib/stickyMessages/index.js';
import { TeamStore } from '../lib/team/index.js';
import { TeamMonitoring } from '../lib/monitoring/index.js';
import { VoiceChannelManager, VoiceChannelStore } from '../lib/voiceChannels/index.js';
import { WelcomeStore } from '../lib/welcome/index.js';

/**
 * Opens every store and manager Fable needs, loads its saved state and hangs
 * the ones the slash commands read from `client`.
 *
 * `createApiServer` receives this same object, so the dashboard and the bot
 * always read one set of stores. Add a new store in one place only.
 */
export async function createStores({ client, db }) {
  const stores = {
    presence: new PresenceStore(db),
    welcome: new WelcomeStore(db),
    invites: new InviteStore(db),
    inviteStats: new InviteStatsStore(db),
    actions: new ActionStore(db),
    settings: new SettingsStore(db),
    botOwners: new BotOwnerStore(db),
    messages: new MessageStore(db),
    roleMenus: new RoleMenuStore(db),
    retention: new GuildRetentionStore(db),
    moderation: new ModerationStore(db),
    security: new SecurityStore(db),
    warnings: new WarningStore(db),
    joinRoles: new JoinRolesStore(db),
    stats: new GuildStatsStore(db),
    applications: new ApplicationStore(db),
    team: new TeamStore(db),
    inviteTracker: new InviteTracker(),
    voiceChannels: new VoiceChannelStore(db),
    dynamicSlowMode: new DynamicSlowModeStore(db),
    autoDelete: new AutoDeleteStore(db),
    stickyMessages: new StickyMessageStore(db),
    canvas: new CanvasStore(db),
    publishing: new PublishingStore(db),
  };

  stores.teamMonitoring = new TeamMonitoring(db, client, stores.team, stores.moderation);
  stores.securityEnforcer = new SecurityEnforcer({
    client,
    security: stores.security,
    moderation: stores.moderation,
  });
  stores.voiceChannelManager = new VoiceChannelManager({
    client,
    voice: stores.voiceChannels,
  });
  stores.dynamicSlowModeManager = new DynamicSlowModeManager({
    client,
    slowMode: stores.dynamicSlowMode,
  });
  stores.autoDeleteManager = new AutoDeleteManager({ autoDelete: stores.autoDelete });
  stores.stickyMessageManager = new StickyMessageManager({
    client,
    stickyMessages: stores.stickyMessages,
    actions: stores.actions,
    applications: stores.applications,
    roleMenus: stores.roleMenus,
    stats: stores.stats,
  });

  await stores.presence.load();
  await stores.welcome.load();
  await stores.invites.load();
  await stores.actions.load();
  await stores.settings.load();
  await stores.botOwners.load();
  await stores.messages.load();
  await stores.roleMenus.load();
  await stores.retention.load();
  await stores.moderation.load();
  await stores.security.load();
  await stores.warnings.load();
  await stores.voiceChannels.load();
  await stores.dynamicSlowMode.load();
  await stores.autoDelete.load();
  await stores.stickyMessages.load();
  await stores.canvas.load();
  await stores.publishing.load();
  await stores.joinRoles.load();
  await stores.team.load();
  await stores.teamMonitoring.load();

  // The slash commands and the API read these from the client.
  client.teamMonitoring = stores.teamMonitoring;
  client.settings = stores.settings;
  client.moderation = stores.moderation;
  client.warnings = stores.warnings;
  client.voiceChannels = stores.voiceChannelManager;
  // The whole set, for a command that needs more than one store.
  client.stores = stores;

  return stores;
}
