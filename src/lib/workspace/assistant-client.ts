import { FREE_MODEL } from "@/lib/app/types";
import { AI_QUICK_REPLY_TTL_MS } from "@/lib/ai/quick-reply";
import { createAiImageDraft } from "@/lib/ai/image-client";
import type { AiImageInput } from "@/lib/ai/image-types";
import { isoToWallTime } from "@/lib/app/zoned-event-time";
import { withStableSession } from "@/lib/auth/client-session";
import type { AiEffort } from "@/lib/ai/effort";
import type { Locale } from "@/lib/i18n";
import type { AssistantState, AssistantTurn } from "./assistant-contract";

export type PlannerChoice = { model: string; freeModel?: string };
export type PlannerRequest = {
  action: "ask"; requestId: string; conversationId: string; prompt: string;
  date: string; zone: string; locale: Locale; effort?: AiEffort;
  images?: AiImageInput[];
} & PlannerChoice | { action: "apply" | "dismiss"; requestId: string };

export function plannerChoices(state: AssistantState) {
  return state.models.flatMap((model): PlannerChoice[] =>
    model === FREE_MODEL ? state.freeModels.map(freeModel => ({ model, freeModel })) : [{ model }]);
}

// A disappeared model must not silently switch providers or billing basis.
export function selectedChoice(state: AssistantState, explicit: PlannerChoice | null) {
  const model = explicit?.model ?? state.model;
  const free = explicit ? explicit.freeModel : state.freeModel;
  return plannerChoices(state).find(choice => choice.model === model &&
    (model !== FREE_MODEL || (free ? choice.freeModel === free : true))) ?? null;
}

export function draftDay(turn: AssistantTurn, zone: string) {
  const draft = turn.drafts[0]?.event;
  return draft?.allDay ? draft.date : draft?.startsAt ? isoToWallTime(draft.startsAt, zone).slice(0, 10) : undefined;
}

export class PlannerFailure extends Error {
  constructor(readonly status: number, readonly code: string) { super("Planner request failed"); }
}

export async function plannerRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const result = await withStableSession(() => fetch(url, {
    ...init, headers: { "Content-Type": "application/json", ...init?.headers },
    cache: "no-store", referrerPolicy: "no-referrer",
  }));
  if (!result.ok) {
    const data = await result.json().catch(() => null);
    throw new PlannerFailure(result.status, data?.code ?? data?.errorCode ?? data?.error ?? "retry");
  }
  return result.json();
}

export async function readAssistant(conversationId?: string, action?: PlannerRequest) {
  const query = !action && conversationId ? "?conversationId=" + encodeURIComponent(conversationId) : "";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), action?.action === "ask" ? action.images ? 155_000 : 95_000 : 20_000);
  try {
    return await plannerRequest<AssistantState>("/api/workspace/ai" + query, {
      signal: controller.signal,
      ...(action ? { method: "POST", body: JSON.stringify(action) } : {}),
    });
  } finally { clearTimeout(timeout); }
}

export function quickExpiry(state: AssistantState | null) {
  const last = state?.turns.at(-1);
  return !last || last.status === "started" ? null : Date.parse(last.createdAt) + AI_QUICK_REPLY_TTL_MS;
}

type Snapshot = {
  data: AssistantState | null;
  prompt: string;
  model: PlannerChoice | null;
  effort?: AiEffort;
  phase: "idle" | "loading" | "asking" | "reviewing";
  error: string | null;
};
const empty: Snapshot = { data: null, prompt: "", model: null, effort: undefined, phase: "idle", error: null };

/**
 * A planner mount, never the browser, owns the composer and transcript. A request may finish
 * while switching between the quick sheet and the AI tab. Reconnects only read the durable
 * turn: never repeat a paid POST or replay an ambiguous approval.
 */
export function createAssistant(read = readAssistant, pictures = createAiImageDraft()) {
  let state = empty;
  let epoch = 0;
  let outstanding: Pick<PlannerRequest, "requestId" | "action"> & { conversationId?: string } | undefined;
  let fresh = false;
  const listeners = new Set<() => void>();
  function set(patch: Partial<Snapshot>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }
  const busy = () => state.phase !== "idle" || state.data?.turns.at(-1)?.status === "started";
  function reset() {
    epoch++;
    fresh = false;
    outstanding = undefined;
    pictures.clear();
    set(empty);
  }

  async function load(id?: string, action?: PlannerRequest, switching = false): Promise<AssistantTurn | undefined> {
    if (state.phase !== "idle") return;
    const generation = ++epoch;
    if (action) outstanding = { action: action.action, requestId: action.requestId, conversationId: id };
    const pending = outstanding;
    const target = pending?.action === "ask" ? pending.conversationId : id;
    set({ phase: !action ? "loading" : action.action === "ask" ? "asking" : "reviewing", error: null });
    try {
      const result = await read(target, action);
      if (generation !== epoch) return;
      const receipt = pending && result.turns.find(turn => turn.requestId === pending.requestId);
      outstanding = undefined;
      if (action || switching || receipt) fresh = false;
      const data = fresh ? { ...result, turns: [], conversationId: null } : result;
      const clearDraft = switching || (pending?.action === "ask" && !!receipt);
      if (clearDraft) pictures.clear();
      set({
        data, phase: "idle", error: pending && !receipt ? "network" : null,
        ...(clearDraft ? { prompt: "" } : {}),
      });
      return receipt;
    } catch (error) {
      if (generation !== epoch) return;
      if (error instanceof PlannerFailure && (error.status === 401 || error.status === 403)) {
        reset();
        set({ error: "unavailable" });
        return;
      }
      // Check once after a lost response. Keep the draft if the server never accepted it.
      if (action && (!(error instanceof PlannerFailure) || error.status >= 500)) {
        set({ phase: "idle" });
        return load(id);
      }
      if (error instanceof PlannerFailure && error.status < 500) outstanding = undefined;
      set({ phase: "idle", error: error instanceof PlannerFailure ? error.code : "network" });
    }
  }
  const refresh = () => load(state.data?.conversationId ?? undefined);

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    get: () => state, reset, refresh, pictures,
    change(patch: Pick<Partial<Snapshot>, "prompt" | "model" | "effort">) {
      if (!busy()) set(patch);
    },
    select(id?: string) {
      if (busy() || !state.data) return;
      outstanding = undefined;
      if (id) return load(id, undefined, true);
      fresh = true;
      pictures.clear();
      set({ data: { ...state.data, turns: [], conversationId: null }, prompt: "", error: null });
    },
    ask(context: { date: string; zone: string; locale: Locale }, quick: boolean) {
      const { data, prompt, model, effort } = state;
      const { preparing, images } = pictures.getSnapshot();
      if (busy() || !data || (!prompt.trim() && !images.length) || outstanding || preparing) return;
      const choice = selectedChoice(data, model);
      if (!choice || (choice.model === FREE_MODEL && images.length)) return;
      const expiry = quick && quickExpiry(data);
      const conversationId = !data.conversationId || (expiry && expiry <= Date.now())
        ? crypto.randomUUID() : data.conversationId;
      return load(conversationId, {
        action: "ask", requestId: crypto.randomUUID(), conversationId, prompt: prompt.trim(),
        ...(images.length ? { images: images.map(image => image.input) } : {}),
        ...context, ...choice, ...(choice.model !== FREE_MODEL && effort ? { effort } : {}),
      });
    },
    review(requestId: string, action: "apply" | "dismiss") {
      const { data } = state;
      if (busy() || !data || outstanding || !data.turns.some(t => t.requestId === requestId && t.review === "pending")) return;
      return load(data.conversationId ?? undefined, { action, requestId });
    },
  };
}
