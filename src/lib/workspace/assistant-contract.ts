import type { PersonalDraft } from "./types";

export type AssistantDraft = {
  action: "create" | "update";
  event: PersonalDraft;
};
export type AssistantTurn = {
  requestId: string;
  prompt: string;
  answer: string;
  model: string;
  createdAt: string;
  status: "started" | "succeeded" | "failed";
  review: "pending" | "applied" | "dismissed" | null;
  drafts: AssistantDraft[];
};
export type AssistantState = {
  models: string[];
  freeModels: string[];
  model: string | null;
  freeModel: string | null;
  conversationId: string | null;
  conversations: {id: string; title: string; updatedAt: string}[];
  turns: AssistantTurn[];
};
