import { GUEST_FREE_MODEL, normalizeRetiredModelId, selectableOwnerModels, type KeyedModelProvider } from "@/lib/app/types";

export const FREE_MODEL_CHOICE_PREFIX = "free:";
export type AiModelPreferences = {
  showFreeModels: boolean;
  lastModelChoice: string | null;
  usableProviders: KeyedModelProvider[];
  revision: number;
};
export type AiModelPreferencesPatch = { expectedRevision: number; showFreeModels?: boolean; modelChoice?: string };

/** Stored aliases normalize, but unavailable/unknown IDs never become a paid choice. */
export function normalizeChatModelChoice(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.startsWith(FREE_MODEL_CHOICE_PREFIX)) {
    const id = value.slice(FREE_MODEL_CHOICE_PREFIX.length);
    return id.length <= 160 && /^[a-z0-9][a-z0-9._:-]*\/[a-z0-9][a-z0-9._:-]*$/u.test(id) ? value : null;
  }
  const normalized = normalizeRetiredModelId(value);
  return typeof normalized === "string" && (selectableOwnerModels as readonly string[]).includes(normalized) ? normalized : null;
}

export function storedChatModelChoice(model: unknown, freeModel: unknown): string | null {
  return normalizeChatModelChoice(model === GUEST_FREE_MODEL && typeof freeModel === "string" ? `${FREE_MODEL_CHOICE_PREFIX}${freeModel}` : model);
}

/** Only an explicitly hidden free choice may be discarded; catalog changes must never change its funding. */
export function eligibleRememberedChoice(choice: string | null, paidModels: readonly string[], showFree: boolean): string {
  const normalized = normalizeChatModelChoice(choice);
  if (!normalized) return "";
  if (!normalized.startsWith(FREE_MODEL_CHOICE_PREFIX)) return paidModels.includes(normalized) ? normalized : "";
  if (!showFree) return "";
  // Request admission checks catalog availability separately. Retain an unavailable named
  // free choice so the composer blocks sending until the user deliberately picks another.
  return normalized;
}
