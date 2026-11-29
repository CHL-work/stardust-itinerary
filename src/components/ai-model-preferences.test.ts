import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AiModelSettings, currentModelPreferenceState } from "@/components/ai-model-preferences";
import { AiCard } from "@/components/app-shell";
import { messages, locales } from "@/lib/i18n";
import { aiTabMessages } from "@/lib/ai/ai-tab-i18n";

describe("account model settings presentation", () => {
  it("discards another account's state and the old key generation before rendering", () => {
    const state = { scope: "trip:member:account-a", refreshToken: "openai:0:0", saving: false, failed: false,
      preferences: { showFreeModels: false, lastModelChoice: "gpt-6.2-sol", usableProviders: ["openai" as const], revision: 1 } };
    expect(currentModelPreferenceState(state, state.scope, state.refreshToken).preferences).toEqual(state.preferences);
    expect(currentModelPreferenceState(state, "trip:member:account-b", state.refreshToken).preferences).toBeNull();
    expect(currentModelPreferenceState(state, state.scope, ":1:0").preferences).toBeNull();
  });
  it.each(locales)("localizes the self-only visibility setting in %s", (locale) => {
    const html = renderToStaticMarkup(createElement(AiModelSettings, { locale, state: { scope: "synthetic-member", saving: false, failed: false,
      preferences: { showFreeModels: true, lastModelChoice: null, usableProviders: ["openai"], revision: 2 } }, save: async () => undefined }));
    expect(html).toContain(aiTabMessages(locale).showFreeModels);
    expect(html).toContain('checked=""');
  });
  it("does not offer a model or submit before account preferences are loaded", () => {
    const html = renderToStaticMarkup(createElement(AiCard, { modelPreferencesLoading: true, locale: "en", messages: messages.en,
      overview: {} as never, prompt: "", setPrompt: () => {}, reply: null, sources: [], memory: null,
      busy: false, thinking: false, selectedModel: "gpt-6.2-sol", setModel: async () => {}, submit: async () => {} }));
    expect(html).toContain("Loading…");
    expect(html).not.toMatch(/textarea|select|form/u);
  });
  it("offers retry when loading failed", () => {
    const html = renderToStaticMarkup(createElement(AiCard, { modelPreferencesLoading: true, modelPreferencesError: true,
      retryModelPreferences: () => {}, locale: "en", messages: messages.en, overview: {} as never, prompt: "", setPrompt: () => {},
      reply: null, sources: [], memory: null, busy: false, thinking: false, selectedModel: "gpt-6.2-sol", setModel: async () => {}, submit: async () => {} }));
    expect(html).toContain("Settings could not be loaded.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("textarea");
  });
});
