-- JOB-103: current Google models. Historical requests, lookups and verification evidence keep
-- the model that actually ran. A new model must pass its own search check before routine work resumes.
UPDATE trip_ai_settings
   SET owner_default_model = CASE owner_default_model
         WHEN 'gemini-4-argon' THEN 'gemini-4-carbon'
         WHEN 'gemini-3.8-flash' THEN 'gemini-4-hydrogen'
       END
 WHERE owner_default_model IN ('gemini-4-argon', 'gemini-3.8-flash');

UPDATE account_ai_preferences
   SET routine_model = CASE routine_model
         WHEN 'gemini-4-argon' THEN 'gemini-4-carbon'
         WHEN 'gemini-3.8-flash' THEN 'gemini-4-hydrogen'
         ELSE routine_model
       END,
       routine_enabled = CASE WHEN routine_model IN ('gemini-4-argon', 'gemini-3.8-flash')
         THEN false ELSE routine_enabled END,
       routine_check_model = NULL,
       routine_check_at = NULL,
       routine_check_result = NULL,
       revision = revision + 1,
       updated_at = CURRENT_TIMESTAMP
 WHERE routine_model IN ('gemini-4-argon', 'gemini-3.8-flash')
    OR routine_check_model IN ('gemini-4-argon', 'gemini-3.8-flash');

-- Use the picker's independent revision fence so a tab open before migration cannot overwrite it.
UPDATE account_ai_preferences
   SET last_chat_model = CASE last_chat_model
         WHEN 'gemini-4-argon' THEN 'gemini-4-carbon'
         WHEN 'gemini-3.8-flash' THEN 'gemini-4-hydrogen'
       END,
       picker_revision = picker_revision + 1,
       updated_at = CURRENT_TIMESTAMP
 WHERE last_chat_model IN ('gemini-4-argon', 'gemini-3.8-flash');
