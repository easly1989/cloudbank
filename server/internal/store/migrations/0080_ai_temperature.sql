-- The sampling temperature sent with every call to the model (#956). NULL
-- sends none, so the provider's default applies: recent Claude models refuse
-- any other. Existing settings keep the 0 always sent until now.
ALTER TABLE ai_settings ADD COLUMN temperature REAL DEFAULT 0;
