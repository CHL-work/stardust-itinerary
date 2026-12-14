import type { EventWeatherTargetRole } from "@/lib/weather/domain";
import type { LocalizedDisruptionDetails } from "@/lib/disruptions/localization";
import type { Locale } from "@/lib/i18n";

export type { EventWeatherTargetRole } from "@/lib/weather/domain";

export const DEFAULT_OWNER_MODEL = "gpt-6.2-sol" as const;
export const MEMBER_MODEL = "gpt-6.2-sol" as const;

/** Models a person can choose: owners in a sponsored trip, and anyone on their own key. */
export const selectableOwnerModels = [
  DEFAULT_OWNER_MODEL,
  "gpt-6.3-astra",
  "claude-haiku-5-5",
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "claude-fable-5-2",
  "gemini-4-carbon",
  "gemini-4-neon",
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
] as const;

/**
 * Historical persisted slot for keyless AI (JOB-071). JOB-086 makes it an explicit per-request
 * choice for everyone; it is not a keyed model or a trip's owner/shared default.
 */
export const GUEST_FREE_MODEL = "guest-free" as const;
export const FREE_MODEL = GUEST_FREE_MODEL;

/** Every request model. Funding policy still validates access; settings only accept keyed models. */
export const ownerModels = [...selectableOwnerModels, GUEST_FREE_MODEL] as const;

export type OwnerModel = (typeof ownerModels)[number];
export type SelectableOwnerModel = (typeof selectableOwnerModels)[number];

/** Retired selections accepted only as aliases; historical request records keep their actual model. */
export const retiredOwnerModelReplacements = {
  "claude-fable-5-1": "claude-fable-5-2",
  "gpt-6.2-astra": "gpt-6.3-astra",
  "gpt-6.1-sol": "gpt-6.2-sol",
  "gpt-6-astra": "gpt-6.3-astra",
  "gpt-6.1-terra": "gpt-6.2-sol",
  "gpt-6-luna": "gpt-6.2-sol",
  "gemini-4-argon": "gemini-4-carbon",
  "gemini-3.8-flash": "gemini-4-hydrogen",
} as const satisfies Record<string, SelectableOwnerModel>;

/** Preserve unknown input so request schemas still reject unsupported explicit selections. */
export function normalizeRetiredModelId(value: unknown): unknown {
  if (typeof value !== "string" || !Object.hasOwn(retiredOwnerModelReplacements, value)) return value;
  return retiredOwnerModelReplacements[value as keyof typeof retiredOwnerModelReplacements];
}

/** Old pods can still write retired defaults during a rolling release; never index the registry blindly. */
export function normalizeStoredOwnerModel(value: unknown): SelectableOwnerModel {
  const current = normalizeRetiredModelId(value);
  return typeof current === "string" && (selectableOwnerModels as readonly string[]).includes(current)
    ? current as SelectableOwnerModel
    : DEFAULT_OWNER_MODEL;
}

type OpenAiOwnerModelProfile = Readonly<{
  provider: "openai";
  transport: "codex_sdk";
  authenticationMode: "api_key";
  reasoningEffort: "low" | "medium" | "high" | "xhigh" | "max";
}>;

type AnthropicOwnerModelProfile = Readonly<{
  provider: "anthropic";
  transport: "claude_agent_sdk";
  authenticationMode: "api_key";
  effort: "low";
}>;

type GoogleOwnerModelProfile = Readonly<{
  provider: "google";
  transport: "gemini_api";
  authenticationMode: "api_key";
  thinkingLevel?: "low" | "medium" | "high";
}>;

type FreeGuestModelProfile = Readonly<{
  provider: "kilo";
  transport: "kilo_gateway";
  authenticationMode: "anonymous";
}>;

export type OwnerModelProfile = OpenAiOwnerModelProfile | AnthropicOwnerModelProfile | GoogleOwnerModelProfile | FreeGuestModelProfile;
/** Providers that users and the operator hold keys for. */
export type KeyedModelProvider = Exclude<OwnerModelProfile["provider"], "kilo">;

export const ownerModelRegistry = {
  "gpt-6.2-sol": {
    provider: "openai",
    transport: "codex_sdk",
    authenticationMode: "api_key",
    reasoningEffort: "low",
  },
  "gpt-6.3-astra": {
    provider: "openai",
    transport: "codex_sdk",
    authenticationMode: "api_key",
    reasoningEffort: "medium",
  },
  "claude-haiku-5-5": {
    provider: "anthropic",
    transport: "claude_agent_sdk",
    authenticationMode: "api_key",
    effort: "low",
  },
  "claude-sonnet-5-5": {
    provider: "anthropic",
    transport: "claude_agent_sdk",
    authenticationMode: "api_key",
    effort: "low",
  },
  "claude-opus-5-5": {
    provider: "anthropic",
    transport: "claude_agent_sdk",
    authenticationMode: "api_key",
    effort: "low",
  },
  "claude-fable-5-2": {
    provider: "anthropic",
    transport: "claude_agent_sdk",
    authenticationMode: "api_key",
    effort: "low",
  },
  "gemini-4-carbon": {
    provider: "google",
    transport: "gemini_api",
    authenticationMode: "api_key",
    thinkingLevel: "medium",
  },
  "gemini-4-neon": {
    provider: "google",
    transport: "gemini_api",
    authenticationMode: "api_key",
    thinkingLevel: "medium",
  },
  "gemini-4-hydrogen": {
    provider: "google",
    transport: "gemini_api",
    authenticationMode: "api_key",
    thinkingLevel: "medium",
  },
  "gemini-3.5-flash-lite": {
    provider: "google",
    transport: "gemini_api",
    authenticationMode: "api_key",
  },
  [GUEST_FREE_MODEL]: {
    provider: "kilo",
    transport: "kilo_gateway",
    authenticationMode: "anonymous",
  },
} as const satisfies Record<OwnerModel, OwnerModelProfile>;

/** The model used with a user's own key when they have not chosen one: a capable, moderately priced tier. */
export const providerDefaultModels = {
  openai: "gpt-6.2-sol",
  anthropic: "claude-sonnet-5-5",
  google: "gemini-4-hydrogen",
} as const satisfies Record<KeyedModelProvider, OwnerModel>;

/** The legacy marker is retained only to fence read-only archived chats. */
export type AiConversationPurpose = "trip" | "preferences";

export type ExpenseSplitAmount = import("@/lib/domain/expenses").ExpenseSplitAmount;

export type LinkedExpenseInput = {
  description: string;
  amountMinor: number;
  currency: string;
  payerMemberId: string;
  occurredAt: string;
  status?: "draft" | "posted";
  splitMemberIds: string[];
  splitAmounts?: ExpenseSplitAmount[];
};

export type ItineraryPatch = {
  tripDayId?: string;
  title?: string;
  itemType?: "activity" | "meal" | "transport" | "lodging" | "note";
  startsAt?: string | null;
  endsAt?: string | null;
  locationName?: string | null;
  mapUrl?: string | null;
  departureLocationName?: string | null;
  departureMapUrl?: string | null;
  destinationLocationName?: string | null;
  destinationMapUrl?: string | null;
  /** Transport events only (JOB-082). */
  flight?: import("@/lib/app/flight").FlightDetails | null;
  timeZones?: import("@/lib/app/event-time-zone-contract").EventTimeZones | null;
  notes?: string | null;
  visibility?: "trip" | "private";
  viewerMemberIds?: string[];
  status?: "draft" | "planned" | "cancelled" | "completed";
  isLocked?: boolean;
  linkedExpense?: LinkedExpenseInput;
};

export type PendingItineraryEditPatch = Omit<ItineraryPatch, "linkedExpense"> & {
  /** null explicitly removes an expense already attached to the pending proposal. */
  linkedExpense?: LinkedExpenseInput | null;
};

export type PendingItineraryEditInput = {
  proposalRevision: number;
  patch: PendingItineraryEditPatch;
  reason?: string;
};

export type PendingItineraryDraft = {
  tripDayId: string;
  title: string;
  itemType: NonNullable<ItineraryPatch["itemType"]>;
  startsAt: string | null;
  endsAt: string | null;
  locationName: string | null;
  mapUrl: string | null;
  departureLocationName: string | null;
  departureMapUrl: string | null;
  destinationLocationName: string | null;
  destinationMapUrl: string | null;
  flight: import("@/lib/app/flight").FlightDetails | null;
  timeZones?: import("@/lib/app/event-time-zone-contract").EventTimeZones | null;
  notes: string | null;
  visibility: NonNullable<ItineraryPatch["visibility"]>;
  viewerMemberIds: string[];
  status: NonNullable<ItineraryPatch["status"]>;
  isLocked: boolean;
  linkedExpense: LinkedExpenseInput | null;
};

export type PendingItineraryProjection = {
  sourceCalendar?: import("@/lib/calendar/import-contracts").CalendarSourceMetadata;
  requestId: string;
  status: "pending";
  operation: "create" | "update" | "cancel" | "restore";
  targetItemId: string | null;
  createdByMemberId: string;
  requestedByMemberId: string;
  requestedByName: string;
  createdAt: string;
  updatedAt: string;
  proposalRevision: number;
  tripDayId: string;
  title: string;
  itemType: "activity" | "meal" | "transport" | "lodging" | "note";
  startsAt: string | null;
  endsAt: string | null;
  locationName: string | null;
  mapUrl: string | null;
  departureLocationName: string | null;
  departureMapUrl: string | null;
  destinationLocationName: string | null;
  destinationMapUrl: string | null;
  flight: import("@/lib/app/flight").FlightDetails | null;
  timeZones?: import("@/lib/app/event-time-zone-contract").EventTimeZones | null;
  notes: string | null;
  visibility: "trip" | "private";
  viewerMemberIds: string[];
};

export type PendingItineraryEditDetail = {
  requestId: string;
  status: "pending";
  operation: "create" | "update";
  targetItemId: string | null;
  createdByMemberId: string;
  requestedByMemberId: string;
  requestedByName: string;
  source: "member" | "owner" | "ai" | "import";
  reason: string;
  proposalRevision: number;
  createdAt: string;
  updatedAt: string;
  patch: PendingItineraryDraft;
};

export type PendingExpenseProjection = {
  requestId: string;
  proposalRevision: number;
  status: "pending";
  requestedByMemberId: string;
  requestedByName: string;
  createdAt: string;
  description: string;
  amountMinor: number;
  currency: string;
  payerMemberId: string;
  payerName: string;
  itineraryItemId: string | null;
  itineraryItemTitle: string | null;
  occurredAt: string;
  splits: Array<{ memberId: string; memberName: string; shareMinor: number }>;
};

export type EventWeatherForecast = {
  targetRole: EventWeatherTargetRole;
  forecastAt: string;
  sampledAt: string;
  fetchedAt: string;
  staleAfter: string;
  stale: boolean;
  locationLabel: string;
  locationPrecision: "event" | "trip_destination";
  provider: "open-meteo";
  weatherCode: number;
  condition: string;
  icon: string;
  temperatureCelsius: number | null;
  apparentTemperatureCelsius: number | null;
  precipitationProbabilityPercent: number | null;
};

export const disruptionReasonCodes = [
  "cancellation",
  "closure",
  "delay",
  "transit_disruption",
  "road_disruption",
  "weather",
  "hours_change",
  "strike",
  "access_change",
  "other",
] as const;

export type DisruptionReasonCode = (typeof disruptionReasonCodes)[number];

export type EventDisruption = {
  observationId: string;
  evidenceFingerprint: string;
  state: "possible" | "confirmed";
  reasonCode: DisruptionReasonCode;
  severity: "info" | "warning" | "critical";
  detail: string;
  localizedDetails?: LocalizedDisruptionDetails | null;
  sourceUrls: string[];
  firstSeenAt: string;
  lastSeenAt: string;
  checkedAt: string;
  staleAfter: string;
};

export type ApprovalRequest = {
  id: string;
  requestedByName: string;
  source: string;
  entityType: string;
  entityId: string | null;
  operation: string;
  baseRevision: number | null;
  patch: Record<string, unknown>;
  reason: string;
  status: "pending" | "approved" | "rejected" | "superseded";
  reviewNote: string | null;
  createdAt: string;
  reviewedAt: string | null;
  proposalRevision?: number;
  updatedAt?: string;
  reviewBlockedReason?: "member_removed";
  display?: import("@/lib/app/approval-presentation-types").ApprovalDisplay;
};

export type ApprovalHistoryPage = {
  requests: ApprovalRequest[];
  nextCursor: string | null;
};

export type ExpensePatch = {
  description?: string;
  amountMinor?: number;
  currency?: string;
  payerMemberId?: string;
  itineraryItemId?: string | null;
  occurredAt?: string;
  status?: "draft" | "posted" | "void";
  splitMemberIds?: string[];
  splitAmounts?: ExpenseSplitAmount[];
};

export type ChangeOperation = "create" | "update" | "cancel" | "restore" | "void";

export type ChangeRequestInput = {
  entityType: "itinerary_item" | "expense";
  entityId?: string | null;
  operation: ChangeOperation;
  baseRevision?: number | null;
  patch: ItineraryPatch | ExpensePatch;
  reason: string;
  source?: "member" | "owner" | "ai" | "import";
};

export type TripSettingsInput = {
  destinationName?: string;
  timeZone?: string;
  /** The whole destination list, in order (JOB-098); the first is the trip's name and zone. */
  destinations?: import("@/lib/app/trip-destinations").TripDestination[];
  maxMembers?: number;
  startsOn?: string;
  endsOn?: string;
  expectedStartsOn?: string;
  expectedEndsOn?: string;
};

export type CreateTripInput = {
  name: string;
  destinationName: string;
  timeZone: string;
  destinationLookupId?: string;
  defaultLocale: Locale;
  defaultCurrency: string;
  startsOn: string;
  endsOn: string;
  maxMembers: number;
  /** Optional full list in order (JOB-098); the first must be `destinationName` in `timeZone`. */
  destinations?: import("@/lib/app/trip-destinations").TripDestination[];
};
