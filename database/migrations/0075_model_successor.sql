-- Current choices only. Keep audit history, verification evidence and opt-outs.
UPDATE trip_ai_settings SET owner_default_model = 'claude-fable-5-2'
 WHERE owner_default_model IN ('claude-fable-5-1');

UPDATE account_ai_preferences
   SET routine_model = CASE WHEN routine_model IN ('claude-fable-5-1') THEN 'claude-fable-5-2' ELSE routine_model END,
       routine_enabled = CASE WHEN routine_model IN ('claude-fable-5-1') THEN false ELSE routine_enabled END,
       routine_check_model = NULL, routine_check_at = NULL, routine_check_result = NULL,
       revision = revision + 1, updated_at = CURRENT_TIMESTAMP
 WHERE routine_model IN ('claude-fable-5-1') OR routine_check_model IN ('claude-fable-5-1');

UPDATE account_ai_preferences
   SET last_chat_model = 'claude-fable-5-2', picker_revision = picker_revision + 1, updated_at = CURRENT_TIMESTAMP
 WHERE last_chat_model IN ('claude-fable-5-1');
