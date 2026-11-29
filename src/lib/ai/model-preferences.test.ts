import { describe, expect, it } from "vitest";
import { aiModelPreferencesInputSchema } from "@/lib/ai/model-preferences";
import { eligibleRememberedChoice, normalizeChatModelChoice, storedChatModelChoice } from "@/lib/ai/model-preferences-types";

describe("remembered account model choices", () => {
  const free = "free:reflection/beam-free";
  it("normalizes retired models but refuses arbitrary ids and unqualified free choices", () => {
    expect(normalizeChatModelChoice("gpt-6-astra")).toBe("gpt-6.2-astra");
    for (const value of ["guest-free", "invented-model", "__proto__", "free:../../private", null, {}, "free:bad provider/model"]) expect(normalizeChatModelChoice(value)).toBeNull();
    expect(normalizeChatModelChoice(free)).toBe(free);
    expect(storedChatModelChoice("guest-free", "reflection/beam-free")).toBe(free);
    expect(aiModelPreferencesInputSchema.parse({ expectedRevision: 1, modelChoice: "gpt-6-astra" }).modelChoice).toBe("gpt-6.2-astra");
  });
  it("requires a changed field and does not accept account identity or routine fields", () => {
    for (const value of [{ expectedRevision: 0 }, { expectedRevision: 0, showFreeModels: true, userId: "other" },
      { expectedRevision: 0, modelChoice: "guest-free" }, { expectedRevision: 0, routine: { enabled: true } }]) {
      expect(aiModelPreferencesInputSchema.safeParse(value).success).toBe(false);
    }
  });
  it("restores only a model that the current account can fund", () => {
    expect(eligibleRememberedChoice("gpt-6.2-astra", ["gpt-6.2-astra"], false)).toBe("gpt-6.2-astra");
    expect(eligibleRememberedChoice("gpt-6.2-astra", ["claude-opus-5-5"], true)).toBe("");
    expect(eligibleRememberedChoice(free, ["gpt-6.2-sol"], false)).toBe("");
    expect(eligibleRememberedChoice(free, [], true)).toBe(free);
  });
  it("retains a visible named free choice independently of catalog availability or paid keys", () => {
    expect(eligibleRememberedChoice(free, ["gpt-6.2-sol"], true)).toBe(free);
    expect(eligibleRememberedChoice(free, [], true)).toBe(free);
  });
});
