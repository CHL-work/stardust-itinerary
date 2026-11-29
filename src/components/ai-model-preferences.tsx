"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { aiTabMessages } from "@/lib/ai/ai-tab-i18n";
import type { AiModelPreferences, AiModelPreferencesPatch } from "@/lib/ai/model-preferences-types";
import type { Locale } from "@/lib/i18n";

type Request = <T>(url: string, init?: RequestInit) => Promise<T>;
type State = { scope: string | null; refreshToken?: string; preferences: AiModelPreferences | null; saving: boolean; failed: boolean };

export function currentModelPreferenceState(state: State, scope: string | null, refreshToken: string): State {
  return state.scope === scope && state.refreshToken === refreshToken ? state
    : { scope, refreshToken, preferences: null, saving: false, failed: false };
}

/** One account-backed preference state for the quick composer, chat and Settings. No browser persistence. */
export function useAiModelPreferences(scope: string | null, tripId: string | null, request: Request, refreshToken: string) {
  const [state, setState] = useState<State>({ scope: null, preferences: null, saving: false, failed: false });
  const current = useRef<State>(state);
  const generation = useRef(0);
  const serial = useRef(Promise.resolve());
  const [retry, setRetry] = useState(0);
  const versionToken = `${refreshToken}:${retry}`;
  const url = tripId ? `/api/trips/${encodeURIComponent(tripId)}/ai/model-preferences` : null;
  useEffect(() => {
    const version = ++generation.current;
    current.current = { scope, refreshToken: versionToken, preferences: null, saving: false, failed: false };
    if (!scope || !url) return;
    const timer = window.setTimeout(() => {
      void request<AiModelPreferences>(url, { cache: "no-store" }).then((preferences) => {
        if (generation.current !== version) return;
        current.current = { scope, refreshToken: versionToken, preferences, saving: false, failed: false };
        setState(current.current);
      }, () => {
        if (generation.current !== version) return;
        current.current = { scope, refreshToken: versionToken, preferences: null, saving: false, failed: true };
        setState(current.current);
      });
    }, 0);
    return () => { generation.current += 1; window.clearTimeout(timer); };
  }, [scope, url, request, versionToken]);
  const save = useCallback((patch: Omit<AiModelPreferencesPatch, "expectedRevision">) => {
    const version = generation.current;
    // Serialize rapid selections; a later choice is not lost to an earlier request's response.
    const operation = serial.current.then(async () => {
      if (!scope || !url || generation.current !== version || current.current.scope !== scope
        || current.current.refreshToken !== versionToken || !current.current.preferences) return;
      const preferences = current.current.preferences;
      current.current = { ...current.current, saving: true, failed: false };
      setState(current.current);
      try {
        const next = await request<AiModelPreferences>(url, { method: "PATCH", body: JSON.stringify({ ...patch, expectedRevision: preferences.revision }) });
        if (generation.current !== version) return;
        current.current = { scope, refreshToken: versionToken, preferences: next, saving: false, failed: false };
        setState(current.current);
      } catch {
        if (generation.current !== version) return;
        current.current = { ...current.current, saving: false, failed: true };
        setState(current.current);
        // Reload for a subsequent deliberate retry; never replay a stale choice automatically.
        try {
          const latest = await request<AiModelPreferences>(url, { cache: "no-store" });
          if (generation.current !== version) return;
          current.current = { ...current.current, preferences: latest };
          setState(current.current);
        } catch { /* Keep the error visible without changing the current selection. */ }
      }
    });
    serial.current = operation;
    return operation;
  }, [request, scope, url, versionToken]);
  return { state: currentModelPreferenceState(state, scope, versionToken), save, reload: () => setRetry((value) => value + 1) };
}

export function AiModelSettings({ locale, state, save, reload }: { locale: Locale; state: State;
  save: (patch: Omit<AiModelPreferencesPatch, "expectedRevision">) => Promise<void>; reload?: () => void }) {
  const copy = aiTabMessages(locale);
  return <article className="settings-card"><h2>{copy.modelPreferences}</h2>
    {state.preferences ? <>
      <label className="check-field"><input type="checkbox" data-feedback-action="settings_save"
        checked={state.preferences.showFreeModels} disabled={state.saving}
        onChange={(event) => void save({ showFreeModels: event.target.checked })} />{copy.showFreeModels}</label>
      <small>{copy.showFreeModelsHelp}</small>
    </> : <p role="status">{state.failed ? copy.loadFailed : copy.loading}</p>}
    {state.failed && state.preferences ? <p role="alert">{copy.saveFailed}</p> : null}
    {state.failed && reload ? <button className="ghost-button" onClick={reload}>{copy.usageRetry}</button> : null}
  </article>;
}
