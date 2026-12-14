-- Current choices only. Keep audit history, verification evidence and opt-outs.
ALTER TABLE feedback_triage_runs
  DROP CONSTRAINT feedback_triage_runs_model_check,
  ADD CONSTRAINT feedback_triage_runs_model_check CHECK (model IN ('gpt-6-astra', 'gpt-6.2-astra', 'gpt-6.3-astra')),
  ALTER COLUMN model SET DEFAULT 'gpt-6.3-astra';

UPDATE trip_ai_settings SET owner_default_model = 'gpt-6.3-astra'
 WHERE owner_default_model IN ('gpt-6.2-astra', 'gpt-6-astra');

UPDATE account_ai_preferences
   SET routine_model = CASE WHEN routine_model IN ('gpt-6.2-astra', 'gpt-6-astra') THEN 'gpt-6.3-astra' ELSE routine_model END,
       routine_enabled = CASE WHEN routine_model IN ('gpt-6.2-astra', 'gpt-6-astra') THEN false ELSE routine_enabled END,
       routine_check_model = NULL, routine_check_at = NULL, routine_check_result = NULL,
       revision = revision + 1, updated_at = CURRENT_TIMESTAMP
 WHERE routine_model IN ('gpt-6.2-astra', 'gpt-6-astra') OR routine_check_model IN ('gpt-6.2-astra', 'gpt-6-astra');

UPDATE account_ai_preferences
   SET last_chat_model = 'gpt-6.3-astra', picker_revision = picker_revision + 1, updated_at = CURRENT_TIMESTAMP
 WHERE last_chat_model IN ('gpt-6.2-astra', 'gpt-6-astra');
