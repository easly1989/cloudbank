-- Conditional GETs (#830). A wallet's revision moves on every write to its
-- data, and the shared revision on every write to what wallet pages show from
-- outside it (people, their AI and notification settings, instance settings).
-- A wallet GET answers 304 while both, the user, the day and the app version
-- are what the client last saw. Triggers do the counting, so no write path
-- can forget it; store/revision_test.go fails for a table left out of both
-- lists without a reason.
ALTER TABLE wallets ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE data_revision (
    id       INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL
);
INSERT INTO data_revision (id, revision) VALUES (1, 0);

-- The wallet's own row: a new title or base currency.
CREATE TRIGGER rev_wallets_upd AFTER UPDATE ON wallets WHEN NEW.revision = OLD.revision
BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.id; END;

-- Tables that carry their wallet.
CREATE TRIGGER rev_accounts_ins AFTER INSERT ON accounts BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_accounts_upd AFTER UPDATE ON accounts BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_accounts_del AFTER DELETE ON accounts BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_ai_proposals_ins AFTER INSERT ON ai_proposals BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_ai_proposals_upd AFTER UPDATE ON ai_proposals BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_ai_proposals_del AFTER DELETE ON ai_proposals BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_ai_report_runs_ins AFTER INSERT ON ai_report_runs BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_ai_report_runs_upd AFTER UPDATE ON ai_report_runs BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_ai_report_runs_del AFTER DELETE ON ai_report_runs BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_ai_reports_ins AFTER INSERT ON ai_reports BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_ai_reports_upd AFTER UPDATE ON ai_reports BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_ai_reports_del AFTER DELETE ON ai_reports BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_ai_sends_ins AFTER INSERT ON ai_sends BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_ai_sends_upd AFTER UPDATE ON ai_sends BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_ai_sends_del AFTER DELETE ON ai_sends BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_ai_unusual_ins AFTER INSERT ON ai_unusual BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_ai_unusual_upd AFTER UPDATE ON ai_unusual BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_ai_unusual_del AFTER DELETE ON ai_unusual BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_ai_unusual_scans_ins AFTER INSERT ON ai_unusual_scans BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_ai_unusual_scans_upd AFTER UPDATE ON ai_unusual_scans BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_ai_unusual_scans_del AFTER DELETE ON ai_unusual_scans BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_ai_wallets_off_ins AFTER INSERT ON ai_wallets_off BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_ai_wallets_off_upd AFTER UPDATE ON ai_wallets_off BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_ai_wallets_off_del AFTER DELETE ON ai_wallets_off BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_assignments_ins AFTER INSERT ON assignments BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_assignments_upd AFTER UPDATE ON assignments BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_assignments_del AFTER DELETE ON assignments BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_attachments_ins AFTER INSERT ON attachments BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_attachments_upd AFTER UPDATE ON attachments BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_attachments_del AFTER DELETE ON attachments BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_bank_connections_ins AFTER INSERT ON bank_connections BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_bank_connections_upd AFTER UPDATE ON bank_connections BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_bank_connections_del AFTER DELETE ON bank_connections BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_bank_ebanking_auth_ins AFTER INSERT ON bank_ebanking_auth BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_bank_ebanking_auth_upd AFTER UPDATE ON bank_ebanking_auth BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_bank_ebanking_auth_del AFTER DELETE ON bank_ebanking_auth BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_bank_ebanking_config_ins AFTER INSERT ON bank_ebanking_config BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_bank_ebanking_config_upd AFTER UPDATE ON bank_ebanking_config BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_bank_ebanking_config_del AFTER DELETE ON bank_ebanking_config BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_bank_pluggy_config_ins AFTER INSERT ON bank_pluggy_config BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_bank_pluggy_config_upd AFTER UPDATE ON bank_pluggy_config BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_bank_pluggy_config_del AFTER DELETE ON bank_pluggy_config BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_budgets_ins AFTER INSERT ON budgets BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_budgets_upd AFTER UPDATE ON budgets BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_budgets_del AFTER DELETE ON budgets BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_calendar_feeds_ins AFTER INSERT ON calendar_feeds BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_calendar_feeds_upd AFTER UPDATE ON calendar_feeds BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_calendar_feeds_del AFTER DELETE ON calendar_feeds BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_categories_ins AFTER INSERT ON categories BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_categories_upd AFTER UPDATE ON categories BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_categories_del AFTER DELETE ON categories BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_csv_mappings_ins AFTER INSERT ON csv_mappings BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_csv_mappings_upd AFTER UPDATE ON csv_mappings BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_csv_mappings_del AFTER DELETE ON csv_mappings BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_currencies_ins AFTER INSERT ON currencies BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_currencies_upd AFTER UPDATE ON currencies BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_currencies_del AFTER DELETE ON currencies BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_duplicate_dismissals_ins AFTER INSERT ON duplicate_dismissals BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_duplicate_dismissals_upd AFTER UPDATE ON duplicate_dismissals BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_duplicate_dismissals_del AFTER DELETE ON duplicate_dismissals BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_goals_ins AFTER INSERT ON goals BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_goals_upd AFTER UPDATE ON goals BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_goals_del AFTER DELETE ON goals BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_mailboxes_ins AFTER INSERT ON mailboxes BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_mailboxes_upd AFTER UPDATE ON mailboxes BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_mailboxes_del AFTER DELETE ON mailboxes BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_notification_wallets_off_ins AFTER INSERT ON notification_wallets_off BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_notification_wallets_off_upd AFTER UPDATE ON notification_wallets_off BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_notification_wallets_off_del AFTER DELETE ON notification_wallets_off BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_notifications_ins AFTER INSERT ON notifications BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_notifications_upd AFTER UPDATE ON notifications BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_notifications_del AFTER DELETE ON notifications BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_payee_cleanups_ins AFTER INSERT ON payee_cleanups BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_payee_cleanups_upd AFTER UPDATE ON payee_cleanups BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_payee_cleanups_del AFTER DELETE ON payee_cleanups BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_payees_ins AFTER INSERT ON payees BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_payees_upd AFTER UPDATE ON payees BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_payees_del AFTER DELETE ON payees BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_recurring_ignored_ins AFTER INSERT ON recurring_ignored BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_recurring_ignored_upd AFTER UPDATE ON recurring_ignored BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_recurring_ignored_del AFTER DELETE ON recurring_ignored BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_review_snoozes_ins AFTER INSERT ON review_snoozes BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_review_snoozes_upd AFTER UPDATE ON review_snoozes BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_review_snoozes_del AFTER DELETE ON review_snoozes BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_review_waiting_ins AFTER INSERT ON review_waiting BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_review_waiting_upd AFTER UPDATE ON review_waiting BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_review_waiting_del AFTER DELETE ON review_waiting BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_schedules_ins AFTER INSERT ON schedules BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_schedules_upd AFTER UPDATE ON schedules BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_schedules_del AFTER DELETE ON schedules BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_tags_ins AFTER INSERT ON tags BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_tags_upd AFTER UPDATE ON tags BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_tags_del AFTER DELETE ON tags BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_templates_ins AFTER INSERT ON templates BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_templates_upd AFTER UPDATE ON templates BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_templates_del AFTER DELETE ON templates BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_transaction_merges_ins AFTER INSERT ON transaction_merges BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_transaction_merges_upd AFTER UPDATE ON transaction_merges BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_transaction_merges_del AFTER DELETE ON transaction_merges BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_transactions_ins AFTER INSERT ON transactions BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_transactions_upd AFTER UPDATE ON transactions BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_transactions_del AFTER DELETE ON transactions BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_vehicles_ins AFTER INSERT ON vehicles BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_vehicles_upd AFTER UPDATE ON vehicles BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_vehicles_del AFTER DELETE ON vehicles BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
CREATE TRIGGER rev_wallet_members_ins AFTER INSERT ON wallet_members BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_wallet_members_upd AFTER UPDATE ON wallet_members BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_wallet_members_del AFTER DELETE ON wallet_members BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;

-- Tables that reach their wallet through a parent.
CREATE TRIGGER rev_asset_valuations_ins AFTER INSERT ON asset_valuations BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM accounts WHERE id = NEW.account_id); END;
CREATE TRIGGER rev_asset_valuations_upd AFTER UPDATE ON asset_valuations BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM accounts WHERE id = OLD.account_id), (SELECT wallet_id FROM accounts WHERE id = NEW.account_id)); END;
CREATE TRIGGER rev_asset_valuations_del AFTER DELETE ON asset_valuations BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM accounts WHERE id = OLD.account_id); END;
CREATE TRIGGER rev_merged_import_refs_ins AFTER INSERT ON merged_import_refs BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM accounts WHERE id = NEW.account_id); END;
CREATE TRIGGER rev_merged_import_refs_upd AFTER UPDATE ON merged_import_refs BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM accounts WHERE id = OLD.account_id), (SELECT wallet_id FROM accounts WHERE id = NEW.account_id)); END;
CREATE TRIGGER rev_merged_import_refs_del AFTER DELETE ON merged_import_refs BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM accounts WHERE id = OLD.account_id); END;
CREATE TRIGGER rev_assignment_tags_ins AFTER INSERT ON assignment_tags BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM assignments WHERE id = NEW.assignment_id); END;
CREATE TRIGGER rev_assignment_tags_upd AFTER UPDATE ON assignment_tags BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM assignments WHERE id = OLD.assignment_id), (SELECT wallet_id FROM assignments WHERE id = NEW.assignment_id)); END;
CREATE TRIGGER rev_assignment_tags_del AFTER DELETE ON assignment_tags BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM assignments WHERE id = OLD.assignment_id); END;
CREATE TRIGGER rev_bank_links_ins AFTER INSERT ON bank_links BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM bank_connections WHERE id = NEW.connection_id); END;
CREATE TRIGGER rev_bank_links_upd AFTER UPDATE ON bank_links BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM bank_connections WHERE id = OLD.connection_id), (SELECT wallet_id FROM bank_connections WHERE id = NEW.connection_id)); END;
CREATE TRIGGER rev_bank_links_del AFTER DELETE ON bank_links BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM bank_connections WHERE id = OLD.connection_id); END;
CREATE TRIGGER rev_bank_sync_runs_ins AFTER INSERT ON bank_sync_runs BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM bank_connections WHERE id = NEW.connection_id); END;
CREATE TRIGGER rev_bank_sync_runs_upd AFTER UPDATE ON bank_sync_runs BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM bank_connections WHERE id = OLD.connection_id), (SELECT wallet_id FROM bank_connections WHERE id = NEW.connection_id)); END;
CREATE TRIGGER rev_bank_sync_runs_del AFTER DELETE ON bank_sync_runs BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM bank_connections WHERE id = OLD.connection_id); END;
CREATE TRIGGER rev_exchange_rates_ins AFTER INSERT ON exchange_rates BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM currencies WHERE id = NEW.currency_id); END;
CREATE TRIGGER rev_exchange_rates_upd AFTER UPDATE ON exchange_rates BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM currencies WHERE id = OLD.currency_id), (SELECT wallet_id FROM currencies WHERE id = NEW.currency_id)); END;
CREATE TRIGGER rev_exchange_rates_del AFTER DELETE ON exchange_rates BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM currencies WHERE id = OLD.currency_id); END;
CREATE TRIGGER rev_goal_contributions_ins AFTER INSERT ON goal_contributions BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM goals WHERE id = NEW.goal_id); END;
CREATE TRIGGER rev_goal_contributions_upd AFTER UPDATE ON goal_contributions BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM goals WHERE id = OLD.goal_id), (SELECT wallet_id FROM goals WHERE id = NEW.goal_id)); END;
CREATE TRIGGER rev_goal_contributions_del AFTER DELETE ON goal_contributions BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM goals WHERE id = OLD.goal_id); END;
CREATE TRIGGER rev_mail_messages_ins AFTER INSERT ON mail_messages BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM mailboxes WHERE id = NEW.mailbox_id); END;
CREATE TRIGGER rev_mail_messages_upd AFTER UPDATE ON mail_messages BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM mailboxes WHERE id = OLD.mailbox_id), (SELECT wallet_id FROM mailboxes WHERE id = NEW.mailbox_id)); END;
CREATE TRIGGER rev_mail_messages_del AFTER DELETE ON mail_messages BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM mailboxes WHERE id = OLD.mailbox_id); END;
CREATE TRIGGER rev_mail_patterns_ins AFTER INSERT ON mail_patterns BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM mailboxes WHERE id = NEW.mailbox_id); END;
CREATE TRIGGER rev_mail_patterns_upd AFTER UPDATE ON mail_patterns BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM mailboxes WHERE id = OLD.mailbox_id), (SELECT wallet_id FROM mailboxes WHERE id = NEW.mailbox_id)); END;
CREATE TRIGGER rev_mail_patterns_del AFTER DELETE ON mail_patterns BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM mailboxes WHERE id = OLD.mailbox_id); END;
CREATE TRIGGER rev_mail_sources_ins AFTER INSERT ON mail_sources BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM mailboxes WHERE id = NEW.mailbox_id); END;
CREATE TRIGGER rev_mail_sources_upd AFTER UPDATE ON mail_sources BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM mailboxes WHERE id = OLD.mailbox_id), (SELECT wallet_id FROM mailboxes WHERE id = NEW.mailbox_id)); END;
CREATE TRIGGER rev_mail_sources_del AFTER DELETE ON mail_sources BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM mailboxes WHERE id = OLD.mailbox_id); END;
CREATE TRIGGER rev_splits_ins AFTER INSERT ON splits BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM transactions WHERE id = NEW.transaction_id); END;
CREATE TRIGGER rev_splits_upd AFTER UPDATE ON splits BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM transactions WHERE id = OLD.transaction_id), (SELECT wallet_id FROM transactions WHERE id = NEW.transaction_id)); END;
CREATE TRIGGER rev_splits_del AFTER DELETE ON splits BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM transactions WHERE id = OLD.transaction_id); END;
CREATE TRIGGER rev_transaction_tags_ins AFTER INSERT ON transaction_tags BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM transactions WHERE id = NEW.transaction_id); END;
CREATE TRIGGER rev_transaction_tags_upd AFTER UPDATE ON transaction_tags BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM transactions WHERE id = OLD.transaction_id), (SELECT wallet_id FROM transactions WHERE id = NEW.transaction_id)); END;
CREATE TRIGGER rev_transaction_tags_del AFTER DELETE ON transaction_tags BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM transactions WHERE id = OLD.transaction_id); END;
CREATE TRIGGER rev_transfers_ins AFTER INSERT ON transfers BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM transactions WHERE id = NEW.txn_from_id); END;
CREATE TRIGGER rev_transfers_upd AFTER UPDATE ON transfers BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM transactions WHERE id = OLD.txn_from_id), (SELECT wallet_id FROM transactions WHERE id = NEW.txn_from_id)); END;
CREATE TRIGGER rev_transfers_del AFTER DELETE ON transfers BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM transactions WHERE id = OLD.txn_from_id); END;
CREATE TRIGGER rev_template_splits_ins AFTER INSERT ON template_splits BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM templates WHERE id = NEW.template_id); END;
CREATE TRIGGER rev_template_splits_upd AFTER UPDATE ON template_splits BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM templates WHERE id = OLD.template_id), (SELECT wallet_id FROM templates WHERE id = NEW.template_id)); END;
CREATE TRIGGER rev_template_splits_del AFTER DELETE ON template_splits BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM templates WHERE id = OLD.template_id); END;

-- What wallet pages show from outside the wallet.
CREATE TRIGGER rev_users_ins AFTER INSERT ON users BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_users_upd AFTER UPDATE ON users BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_users_del AFTER DELETE ON users BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_ai_settings_ins AFTER INSERT ON ai_settings BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_ai_settings_upd AFTER UPDATE ON ai_settings BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_ai_settings_del AFTER DELETE ON ai_settings BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_settings_ins AFTER INSERT ON notification_settings BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_settings_upd AFTER UPDATE ON notification_settings BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_settings_del AFTER DELETE ON notification_settings BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_prefs_ins AFTER INSERT ON notification_prefs BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_prefs_upd AFTER UPDATE ON notification_prefs BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_prefs_del AFTER DELETE ON notification_prefs BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_thresholds_ins AFTER INSERT ON notification_thresholds BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_thresholds_upd AFTER UPDATE ON notification_thresholds BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_thresholds_del AFTER DELETE ON notification_thresholds BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_channels_ins AFTER INSERT ON notification_channels BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_channels_upd AFTER UPDATE ON notification_channels BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_notification_channels_del AFTER DELETE ON notification_channels BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_instance_settings_ins AFTER INSERT ON instance_settings BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_instance_settings_upd AFTER UPDATE ON instance_settings BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_instance_settings_del AFTER DELETE ON instance_settings BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_app_config_ins AFTER INSERT ON app_config BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_app_config_upd AFTER UPDATE ON app_config BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER rev_app_config_del AFTER DELETE ON app_config BEGIN UPDATE data_revision SET revision = revision + 1 WHERE id = 1; END;
