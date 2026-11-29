-- Account-scoped picker preferences do not share the routine-check revision.
ALTER TABLE account_ai_preferences
  ADD COLUMN show_free_models boolean NOT NULL DEFAULT false,
  ADD COLUMN last_chat_model text CHECK (last_chat_model IS NULL OR length(last_chat_model) BETWEEN 1 AND 160),
  ADD COLUMN last_free_model text CHECK (last_free_model IS NULL OR length(last_free_model) BETWEEN 1 AND 160),
  ADD COLUMN picker_revision integer NOT NULL DEFAULT 0 CHECK (picker_revision >= 0),
  ADD CONSTRAINT account_ai_picker_choice_check CHECK (
    (last_chat_model IS NULL AND last_free_model IS NULL)
    OR (last_chat_model = 'guest-free' AND last_free_model IS NOT NULL)
    OR (last_chat_model IS NOT NULL AND last_chat_model <> 'guest-free' AND last_free_model IS NULL)
  );
