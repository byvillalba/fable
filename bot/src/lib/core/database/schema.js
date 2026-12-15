/**
 * The SQLite schema and the column migrations that keep an old database
 * readable. `openDatabase` runs both; nothing else imports this file.
 */

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS actions (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    channel_id TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT '',
    message_id TEXT NOT NULL DEFAULT '',
    roles_json TEXT NOT NULL DEFAULT '[]',
    message_json TEXT NOT NULL DEFAULT 'null',
    role_menu_id TEXT NOT NULL DEFAULT '',
    last_sent_at TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS actions_guild_idx ON actions (guild_id);

  CREATE TABLE IF NOT EXISTS message_drafts (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL DEFAULT '',
    channel_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    part_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS message_drafts_guild_idx ON message_drafts (guild_id);

  CREATE TABLE IF NOT EXISTS message_templates (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    part_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS message_templates_guild_idx ON message_templates (guild_id);

  CREATE TABLE IF NOT EXISTS guild_role_menus (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    emoji TEXT NOT NULL DEFAULT '',
    multi INTEGER NOT NULL DEFAULT 0,
    options_json TEXT NOT NULL DEFAULT '[]',
    remove_all TEXT NOT NULL DEFAULT 'button',
    remove_all_position TEXT NOT NULL DEFAULT 'bottom',
    remove_all_label TEXT NOT NULL DEFAULT 'Remove All',
    remove_all_description TEXT NOT NULL DEFAULT '',
    remove_all_emoji TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS guild_role_menus_guild_idx ON guild_role_menus (guild_id);

  CREATE TABLE IF NOT EXISTS scheduled_messages (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    parts_json TEXT NOT NULL,
    send_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS scheduled_messages_guild_idx ON scheduled_messages (guild_id);
  CREATE INDEX IF NOT EXISTS scheduled_messages_send_idx ON scheduled_messages (send_at);

  CREATE TABLE IF NOT EXISTS guild_retention (
    guild_id TEXT PRIMARY KEY,
    left_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild_moderation (
    guild_id TEXT PRIMARY KEY,
    log_channel_id TEXT NOT NULL DEFAULT '',
    report_channel_id TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    warnings_enabled INTEGER NOT NULL DEFAULT 1,
    warning_retention_days INTEGER NOT NULL DEFAULT 30,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild_security (
    guild_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    candy_enabled INTEGER NOT NULL DEFAULT 0,
    candy_channel_id TEXT NOT NULL DEFAULT '',
    candy_log_channel_id TEXT NOT NULL DEFAULT '',
    candy_message_id TEXT NOT NULL DEFAULT '',
    spam_action TEXT NOT NULL DEFAULT 'timeout',
    check_new_account INTEGER NOT NULL DEFAULT 1,
    check_first_images INTEGER NOT NULL DEFAULT 1,
    check_duplicates INTEGER NOT NULL DEFAULT 1,
    softban_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild_voice_channels (
    guild_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    category_id TEXT NOT NULL DEFAULT '',
    trigger_channel_id TEXT NOT NULL DEFAULT '',
    name_template TEXT NOT NULL DEFAULT 'Voice Channel {counter}',
    max_channels INTEGER NOT NULL DEFAULT 0,
    counter INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS voice_channel_sessions (
    channel_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    number INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    locked INTEGER NOT NULL DEFAULT 0,
    auto_locked INTEGER NOT NULL DEFAULT 0,
    user_limit INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS voice_channel_sessions_guild_idx
    ON voice_channel_sessions (guild_id);

  CREATE TABLE IF NOT EXISTS guild_dynamic_slow_mode (
    guild_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    channel_id TEXT NOT NULL DEFAULT '',
    quiet_seconds INTEGER NOT NULL DEFAULT 2,
    busy_seconds INTEGER NOT NULL DEFAULT 6,
    quiet_rate INTEGER NOT NULL DEFAULT 3,
    busy_rate INTEGER NOT NULL DEFAULT 12,
    window_minutes INTEGER NOT NULL DEFAULT 5,
    applied_seconds INTEGER,
    previous_seconds INTEGER,
    last_applied_at TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild_auto_delete (
    guild_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    channel_id TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild_sticky_messages (
    guild_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    channel_id TEXT NOT NULL DEFAULT '',
    message_id TEXT NOT NULL DEFAULT '',
    part_json TEXT NOT NULL DEFAULT 'null',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild_warnings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL DEFAULT '',
    moderator_id TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS guild_warnings_guild_user_idx
    ON guild_warnings (guild_id, user_id);
  CREATE INDEX IF NOT EXISTS guild_warnings_guild_created_idx
    ON guild_warnings (guild_id, created_at);

  CREATE TABLE IF NOT EXISTS guild_team (
    guild_id TEXT PRIMARY KEY,
    role_ids_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild_team_tiers (
    guild_id TEXT PRIMARY KEY,
    config_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild_team_members (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    tier TEXT NOT NULL DEFAULT 'member',
    set_by TEXT NOT NULL DEFAULT 'auto',
    role_id TEXT NOT NULL DEFAULT '',
    team_since TEXT NOT NULL,
    tier_since TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS guild_team_members_guild_idx
    ON guild_team_members (guild_id);

  CREATE TABLE IF NOT EXISTS guild_team_monitoring (
    guild_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    review_channel_id TEXT NOT NULL DEFAULT '',
    auto_junior_on_accept INTEGER NOT NULL DEFAULT 0,
    escalation_action TEXT NOT NULL DEFAULT 'none',
    limits_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild_team_juniors (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS guild_team_juniors_guild_idx
    ON guild_team_juniors (guild_id);

  CREATE TABLE IF NOT EXISTS guild_team_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    action TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 1,
    target_id TEXT NOT NULL DEFAULT '',
    target_name TEXT NOT NULL DEFAULT '',
    channel_id TEXT NOT NULL DEFAULT '',
    audit_entry_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS guild_team_events_lookup_idx
    ON guild_team_events (guild_id, user_id, action, created_at);

  CREATE UNIQUE INDEX IF NOT EXISTS guild_team_events_audit_idx
    ON guild_team_events (guild_id, audit_entry_id) WHERE audit_entry_id <> '';

  CREATE TABLE IF NOT EXISTS guild_team_incidents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role_id TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    count INTEGER NOT NULL,
    window_start TEXT NOT NULL,
    window_end TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'open',
    reviewed_by TEXT,
    reviewed_at TEXT,
    channel_id TEXT NOT NULL DEFAULT '',
    message_id TEXT NOT NULL DEFAULT '',
    escalated_at TEXT,
    escalation_action TEXT NOT NULL DEFAULT '',
    escalation_result TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS guild_team_incidents_guild_idx
    ON guild_team_incidents (guild_id, status, created_at);

  CREATE TABLE IF NOT EXISTS guild_join_roles (
    guild_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    roles_json TEXT NOT NULL DEFAULT '[]',
    rules_json TEXT,
    wait_for_screening INTEGER NOT NULL DEFAULT 1,
    recheck_enabled INTEGER NOT NULL DEFAULT 1,
    recheck_interval_minutes INTEGER NOT NULL DEFAULT 5,
    last_recheck_at TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS invite_counts (
    guild_id TEXT NOT NULL,
    inviter_id TEXT NOT NULL,
    inviter_name TEXT NOT NULL DEFAULT '',
    day TEXT NOT NULL,
    invites INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, inviter_id, day)
  );

  CREATE INDEX IF NOT EXISTS invite_counts_guild_day_idx
    ON invite_counts (guild_id, day);

  CREATE TABLE IF NOT EXISTS invite_members (
    guild_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    inviter_id TEXT NOT NULL DEFAULT '',
    joined_at TEXT NOT NULL,
    PRIMARY KEY (guild_id, member_id)
  );

  CREATE INDEX IF NOT EXISTS invite_members_guild_inviter_idx
    ON invite_members (guild_id, inviter_id);

  CREATE TABLE IF NOT EXISTS guild_stats (
    guild_id TEXT PRIMARY KEY,
    messages_sent INTEGER NOT NULL DEFAULT 0,
    action_runs INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guild_stats_daily (
    guild_id TEXT NOT NULL,
    day TEXT NOT NULL,
    messages_sent INTEGER NOT NULL DEFAULT 0,
    action_runs INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, day)
  );

  CREATE INDEX IF NOT EXISTS guild_stats_daily_guild_day_idx
    ON guild_stats_daily (guild_id, day);

  CREATE TABLE IF NOT EXISTS guild_moderation_daily (
    guild_id TEXT NOT NULL,
    day TEXT NOT NULL,
    timeouts INTEGER NOT NULL DEFAULT 0,
    kicks INTEGER NOT NULL DEFAULT 0,
    bans INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, day)
  );

  CREATE INDEX IF NOT EXISTS guild_moderation_daily_guild_day_idx
    ON guild_moderation_daily (guild_id, day);

  CREATE TABLE IF NOT EXISTS application_rules (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    role_id TEXT NOT NULL,
    questions_json TEXT NOT NULL DEFAULT '[]',
    closes_at TEXT,
    max_applications INTEGER,
    application_count INTEGER NOT NULL DEFAULT 0,
    reopen_pending INTEGER NOT NULL DEFAULT 0,
    category_id TEXT NOT NULL DEFAULT '',
    archive_mode TEXT NOT NULL DEFAULT 'delete',
    archive_category_id TEXT NOT NULL DEFAULT '',
    archive_delete_days INTEGER NOT NULL DEFAULT 7,
    reviewer_roles_json TEXT NOT NULL DEFAULT '[]',
    action_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS application_rules_guild_role_idx
    ON application_rules (guild_id, role_id);

  CREATE TABLE IF NOT EXISTS application_modals (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    name TEXT NOT NULL,
    modal_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS application_modals_guild_idx
    ON application_modals (guild_id, created_at);

  CREATE TABLE IF NOT EXISTS applications (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_tag TEXT NOT NULL DEFAULT '',
    channel_id TEXT NOT NULL,
    answers_json TEXT NOT NULL DEFAULT '[]',
    text TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    decided_at TEXT,
    decided_by TEXT,
    archive_delete_at TEXT
  );

  CREATE INDEX IF NOT EXISTS applications_guild_status_idx
    ON applications (guild_id, status, created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS applications_open_user_idx
    ON applications (guild_id, user_id) WHERE status = 'open';

  CREATE TABLE IF NOT EXISTS canvas_templates (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    size_id TEXT NOT NULL DEFAULT '',
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    data_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS canvas_templates_guild_idx ON canvas_templates (guild_id);

  CREATE TABLE IF NOT EXISTS publishing_templates (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    name TEXT NOT NULL,
    channel_id TEXT NOT NULL DEFAULT '',
    ping_role_id TEXT NOT NULL DEFAULT '',
    ping_role_ids TEXT NOT NULL DEFAULT '',
    variables_json TEXT NOT NULL DEFAULT '[]',
    part_json TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS publishing_templates_guild_idx ON publishing_templates (guild_id);

  CREATE TABLE IF NOT EXISTS guild_publishing (
    guild_id TEXT PRIMARY KEY,
    team_channel_id TEXT NOT NULL DEFAULT '',
    panel_message_id TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );
`;

/**
 * Adds columns that older databases do not have yet. CREATE TABLE IF NOT
 * EXISTS leaves an existing table untouched, so new columns need their own
 * migration.
 */

export function migrateColumns(db) {
  const publishingColumns = db.prepare('PRAGMA table_info(publishing_templates)').all();
  if (publishingColumns.length && !publishingColumns.some((column) => column.name === 'color')) {
    db.exec("ALTER TABLE publishing_templates ADD COLUMN color TEXT NOT NULL DEFAULT ''");
  }
  if (
    publishingColumns.length &&
    !publishingColumns.some((column) => column.name === 'ping_role_ids')
  ) {
    db.exec("ALTER TABLE publishing_templates ADD COLUMN ping_role_ids TEXT NOT NULL DEFAULT ''");
  }

  const actionsColumns = db.prepare('PRAGMA table_info(actions)').all();
  if (!actionsColumns.some((column) => column.name === 'role_menu_id')) {
    db.exec("ALTER TABLE actions ADD COLUMN role_menu_id TEXT NOT NULL DEFAULT ''");
  }

  const roleMenuColumns = db.prepare('PRAGMA table_info(guild_role_menus)').all();
  if (!roleMenuColumns.some((column) => column.name === 'remove_all')) {
    db.exec("ALTER TABLE guild_role_menus ADD COLUMN remove_all TEXT NOT NULL DEFAULT 'button'");
  }
  if (!roleMenuColumns.some((column) => column.name === 'remove_all_position')) {
    db.exec(
      "ALTER TABLE guild_role_menus ADD COLUMN remove_all_position TEXT NOT NULL DEFAULT 'bottom'",
    );
  }
  if (!roleMenuColumns.some((column) => column.name === 'remove_all_label')) {
    db.exec(
      "ALTER TABLE guild_role_menus ADD COLUMN remove_all_label TEXT NOT NULL DEFAULT 'Remove All'",
    );
  }
  if (!roleMenuColumns.some((column) => column.name === 'remove_all_description')) {
    db.exec(
      "ALTER TABLE guild_role_menus ADD COLUMN remove_all_description TEXT NOT NULL DEFAULT ''",
    );
  }
  if (!roleMenuColumns.some((column) => column.name === 'remove_all_emoji')) {
    db.exec(
      "ALTER TABLE guild_role_menus ADD COLUMN remove_all_emoji TEXT NOT NULL DEFAULT ''",
    );
  }

  const columns = db.prepare('PRAGMA table_info(guild_moderation)').all();
  if (!columns.some((column) => column.name === 'enabled')) {
    db.exec('ALTER TABLE guild_moderation ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1');
  }
  if (!columns.some((column) => column.name === 'warnings_enabled')) {
    db.exec(
      'ALTER TABLE guild_moderation ADD COLUMN warnings_enabled INTEGER NOT NULL DEFAULT 1',
    );
  }

  const applicationColumns = db.prepare('PRAGMA table_info(application_rules)').all();
  if (!applicationColumns.some((column) => column.name === 'modal_json')) {
    db.exec('ALTER TABLE application_rules ADD COLUMN modal_json TEXT');
  }
  if (!applicationColumns.some((column) => column.name === 'ticket_message_json')) {
    db.exec('ALTER TABLE application_rules ADD COLUMN ticket_message_json TEXT');
  }
  if (!applicationColumns.some((column) => column.name === 'max_applications')) {
    db.exec('ALTER TABLE application_rules ADD COLUMN max_applications INTEGER');
  }
  if (!applicationColumns.some((column) => column.name === 'application_count')) {
    db.exec(
      'ALTER TABLE application_rules ADD COLUMN application_count INTEGER NOT NULL DEFAULT 0',
    );
    db.exec(
      `UPDATE application_rules SET application_count = (
        SELECT COUNT(*) FROM applications WHERE applications.rule_id = application_rules.id
      )`,
    );
  }
  if (!applicationColumns.some((column) => column.name === 'reopen_pending')) {
    db.exec(
      'ALTER TABLE application_rules ADD COLUMN reopen_pending INTEGER NOT NULL DEFAULT 0',
    );
  }
  if (!columns.some((column) => column.name === 'warning_retention_days')) {
    db.exec(
      'ALTER TABLE guild_moderation ADD COLUMN warning_retention_days INTEGER NOT NULL DEFAULT 30',
    );
  }
  if (!columns.some((column) => column.name === 'report_channel_id')) {
    db.exec("ALTER TABLE guild_moderation ADD COLUMN report_channel_id TEXT NOT NULL DEFAULT ''");
  }

  // A temporary voice channel can be locked and can have a member limit.
  const sessionColumns = db.prepare('PRAGMA table_info(voice_channel_sessions)').all();
  if (!sessionColumns.some((column) => column.name === 'locked')) {
    db.exec('ALTER TABLE voice_channel_sessions ADD COLUMN locked INTEGER NOT NULL DEFAULT 0');
  }
  if (!sessionColumns.some((column) => column.name === 'user_limit')) {
    db.exec(
      'ALTER TABLE voice_channel_sessions ADD COLUMN user_limit INTEGER NOT NULL DEFAULT 0',
    );
  }
  if (!sessionColumns.some((column) => column.name === 'auto_locked')) {
    db.exec(
      'ALTER TABLE voice_channel_sessions ADD COLUMN auto_locked INTEGER NOT NULL DEFAULT 0',
    );
  }

  const securityColumns = db.prepare('PRAGMA table_info(guild_security)').all();
  if (!securityColumns.some((column) => column.name === 'spam_action')) {
    db.exec("ALTER TABLE guild_security ADD COLUMN spam_action TEXT NOT NULL DEFAULT 'timeout'");
  }
  if (!securityColumns.some((column) => column.name === 'check_new_account')) {
    db.exec('ALTER TABLE guild_security ADD COLUMN check_new_account INTEGER NOT NULL DEFAULT 1');
  }
  if (!securityColumns.some((column) => column.name === 'check_first_images')) {
    db.exec('ALTER TABLE guild_security ADD COLUMN check_first_images INTEGER NOT NULL DEFAULT 1');
  }
  if (!securityColumns.some((column) => column.name === 'check_duplicates')) {
    db.exec('ALTER TABLE guild_security ADD COLUMN check_duplicates INTEGER NOT NULL DEFAULT 1');
  }
  if (!securityColumns.some((column) => column.name === 'candy_log_channel_id')) {
    db.exec("ALTER TABLE guild_security ADD COLUMN candy_log_channel_id TEXT NOT NULL DEFAULT ''");
  }

  const voiceColumns = db.prepare('PRAGMA table_info(guild_voice_channels)').all();
  if (!voiceColumns.some((column) => column.name === 'trigger_channel_id')) {
    db.exec(
      "ALTER TABLE guild_voice_channels ADD COLUMN trigger_channel_id TEXT NOT NULL DEFAULT ''",
    );
  }

  const joinRoleColumns = db.prepare('PRAGMA table_info(guild_join_roles)').all();
  if (!joinRoleColumns.some((column) => column.name === 'rules_json')) {
    db.exec('ALTER TABLE guild_join_roles ADD COLUMN rules_json TEXT');
  }
  if (!joinRoleColumns.some((column) => column.name === 'recheck_enabled')) {
    db.exec(
      'ALTER TABLE guild_join_roles ADD COLUMN recheck_enabled INTEGER NOT NULL DEFAULT 1',
    );
  }
  if (!joinRoleColumns.some((column) => column.name === 'recheck_interval_minutes')) {
    db.exec(
      'ALTER TABLE guild_join_roles ADD COLUMN recheck_interval_minutes INTEGER NOT NULL DEFAULT 5',
    );
  }
  if (!joinRoleColumns.some((column) => column.name === 'last_recheck_at')) {
    db.exec('ALTER TABLE guild_join_roles ADD COLUMN last_recheck_at TEXT');
  }

  const monitoringColumns = db.prepare('PRAGMA table_info(guild_team_monitoring)').all();
  if (!monitoringColumns.some((column) => column.name === 'limits_json')) {
    db.exec("ALTER TABLE guild_team_monitoring ADD COLUMN limits_json TEXT NOT NULL DEFAULT '{}'");
  }
  if (!monitoringColumns.some((column) => column.name === 'escalation_action')) {
    db.exec(
      "ALTER TABLE guild_team_monitoring ADD COLUMN escalation_action TEXT NOT NULL DEFAULT 'none'",
    );
  }

  const incidentColumns = db.prepare('PRAGMA table_info(guild_team_incidents)').all();
  if (!incidentColumns.some((column) => column.name === 'escalated_at')) {
    db.exec('ALTER TABLE guild_team_incidents ADD COLUMN escalated_at TEXT');
  }
  if (!incidentColumns.some((column) => column.name === 'escalation_action')) {
    db.exec(
      "ALTER TABLE guild_team_incidents ADD COLUMN escalation_action TEXT NOT NULL DEFAULT ''",
    );
  }
  if (!incidentColumns.some((column) => column.name === 'escalation_result')) {
    db.exec(
      "ALTER TABLE guild_team_incidents ADD COLUMN escalation_result TEXT NOT NULL DEFAULT ''",
    );
  }

  const actionColumns = db.prepare('PRAGMA table_info(actions)').all();
  if (!actionColumns.some((column) => column.name === 'message_id')) {
    db.exec("ALTER TABLE actions ADD COLUMN message_id TEXT NOT NULL DEFAULT ''");
  }
  if (!actionColumns.some((column) => column.name === 'last_sent_at')) {
    db.exec("ALTER TABLE actions ADD COLUMN last_sent_at TEXT NOT NULL DEFAULT ''");
  }
}

/**
 * Opens the single SQLite file used by Fable. WAL lets the dashboard read while
 * the bot writes, and the file stays on the same persistent volume as the bot,
 * so it works the same on a local machine and on a Linux server.
 */
