import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";

import { itineraryProposalLocalDate } from "@/lib/ai/itinerary-local-date";
import { containsReservationSecret } from "@/lib/ai/reservation-secrets";
import { expenseSplitsForPatch } from "@/lib/app/expense-split-patch";
import {
  AppConflictError, AppForbiddenError, AppInvalidInputError, AppNotFoundError,
  createAiCreateRequestsWithClient, createChangeRequestWithClient,
  updatePendingItineraryRequestWithClient,
} from "@/lib/app/repository";
import { isSupportedLedgerCurrency } from "@/lib/app/supported-currencies";
import { resolveItineraryLocationState, transportHasEndpoint } from "@/lib/app/transport";
import { lockCurrentTripActor, type TripActor } from "@/lib/app/trip-authorization";
import { destinationClockAt, tripDayIdForInstant, tripDayZones } from "@/lib/app/trip-destinations";
import type { ChangeRequestInput, ItineraryPatch } from "@/lib/app/types";
import { expensePatchSchema, itineraryPatchSchema, linkedExpenseSchema } from "@/lib/app/validation";
import { context, describeTrip, visibleEvents } from "./reads";

// Unlike ordinary own-key requests, a delegated change never approves itself.
// The client handles conversation, OCR and public research. No model call here.
type ConnectorActor = TripActor & { grantId: string };
const requestId = z.uuid().describe("Fresh UUID for this user action. Retry with the SAME UUID and identical input.");
const reason = z.string().trim().min(1).max(1000).describe("Short explanation for reviewers, without private chat or confirmation codes.");
const instant = z.iso.datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)))
  .transform(value => new Date(value).toISOString()).describe("ISO 8601 with Z or an explicit UTC offset at the venue.");
const bill = linkedExpenseSchema.strict().extend({
  currency: linkedExpenseSchema.shape.currency.refine(isSupportedLedgerCurrency),
  occurredAt: instant,
  amountMinor: linkedExpenseSchema.shape.amountMinor.describe("Exact total in minor units: yen/won as-is, USD/HKD in cents. Never use a guessed or advertised price."),
  splitMemberIds: linkedExpenseSchema.shape.splitMemberIds.describe("Everyone sharing the cost. Defaults to equal shares; for exact shares include matching splitAmounts."),
});
const eventPatch = itineraryPatchSchema.omit({ isLocked: true, linkedExpense: true }).strict().extend({
  startsAt: instant.nullable().optional(),
  endsAt: instant.nullable().optional(),
});
const newEvent = eventPatch.required({ title: true, tripDayId: true, visibility: true, viewerMemberIds: true })
  .extend({ linkedExpense: bill.optional() });
const newExpense = bill.extend({ itineraryItemId: expensePatchSchema.shape.itineraryItemId });
const creates = z.strictObject({
  requestId,
  items: z.array(z.strictObject({
    reason,
    event: newEvent.optional(),
    expense: newExpense.optional(),
  }).refine(item => Boolean(item.event) !== Boolean(item.expense))).min(1).max(20),
});
const edit = z.strictObject({
  requestId,
  reason,
  action: z.enum(["update", "cancel", "restore", "update_pending"]),
  entityId: z.uuid().describe("Canonical event ID, or the pending request ID for update_pending."),
  baseRevision: z.number().int().positive().describe("Current event revision, or proposalRevision for update_pending."),
  patch: eventPatch.optional(),
}).refine(({ action, patch }) =>
  (action === "update" || action === "update_pending") === (Object.keys(patch ?? {}).length > 0));

function schema(contract: typeof creates | typeof edit) {
  const json = z.toJSONSchema(contract, { io: "input" });
  return { type: "object" as const, properties: json.properties, required: json.required, additionalProperties: false };
}

const createName = "stardust_propose_creates";
const editName = "stardust_propose_event_change";
const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export const changeTools = [
  {
    name: createName,
    description: "Submit 1–20 new items together for owner review, only when asked. Load the trip first; use its exact day and member IDs. Each item has a reason and exactly ONE event or expense. For a new event's bill use event.linkedExpense; for an existing event use expense.itineraryItemId. Use visibility trip + viewerMemberIds [] unless private; keep private splits inside the audience. Include a named endpoint for transport. Omit booking secrets. Ask about uncertain amounts or people.",
    inputSchema: schema(creates), annotations,
  },
  {
    name: editName,
    description: "Propose one event update, cancellation or restoration for owner review. Check current events first. To revise a pending proposal use update_pending with its request ID and proposal revision. Only send fields explicitly changed; no bill, lock or approval edits. Omit patch for cancel or restore. Use a fresh requestId distinct from the target ID.",
    inputSchema: schema(edit), annotations,
  },
];

async function tripContext(client: PoolClient, actor: TripActor) {
  const trip = await describeTrip(client, actor, await context(client, actor));
  const clocks = {
    tripZone: trip.timeZone,
    dayIdByDate: new Map(trip.days.map(day => [day.date, day.id])),
    dayZones: tripDayZones(trip.destinations, trip.timeZone, trip.days),
  };
  const members = new Set(trip.members.map(member => member.id));
  const eligible = (ids: string[]) => {
    if (new Set(ids).size !== ids.length || ids.some(id => !members.has(id))) {
      throw new AppInvalidInputError("Use unique, current trip member IDs.");
    }
  };
  const signatures = new Set<string>();
  const once = (parts: unknown[]) => {
    const key = JSON.stringify(parts);
    if (signatures.has(key)) throw new AppInvalidInputError("A new event or bill was repeated.");
    signatures.add(key);
  };
  return {
    expense(expense: z.infer<typeof bill>, event?: ItineraryPatch) {
      if (!trip.canEditExpenses) throw new AppForbiddenError("Expense changes are not allowed.");
      eligible(expense.splitMemberIds);
      const involved = [expense.payerMemberId, ...expense.splitMemberIds];
      eligible([...new Set(involved)]);
      if (event?.visibility === "private"
        && involved.some(id => id !== actor.memberId && !event.viewerMemberIds?.includes(id))) {
        throw new AppInvalidInputError("A linked expense must stay within the private audience.");
      }
      if (!event && !clocks.dayIdByDate.has(destinationClockAt(expense.occurredAt, trip.timeZone, trip.destinations).date)) {
        throw new AppInvalidInputError("Use an expense date in this trip.");
      }
      let shares;
      try { shares = expenseSplitsForPatch(expense); }
      catch { throw new AppInvalidInputError("Expense shares must match participants and total exactly."); }
      once(["bill", expense.description.toLowerCase(), expense.amountMinor, expense.currency, expense.payerMemberId,
        expense.occurredAt, shares?.sort((a, b) => a.participantId.localeCompare(b.participantId))]);
    },
    event(patch: ItineraryPatch, current?: ItineraryPatch) {
      if (!trip.canEditItinerary) throw new AppForbiddenError("Itinerary changes are not allowed.");
      const effective = { ...current, ...patch };
      const day = trip.days.find(d => d.id === effective.tripDayId);
      if (!day) throw new AppInvalidInputError("Use a day from this trip.");
      if (patch.viewerMemberIds) eligible(patch.viewerMemberIds);
      if (effective.visibility === "trip" && patch.viewerMemberIds?.length) {
        throw new AppInvalidInputError("Only private events may have selected viewers.");
      }
      const locations = resolveItineraryLocationState(patch, current);
      for (const link of [patch.mapUrl, patch.departureMapUrl, patch.destinationMapUrl]) {
        if (!link) continue;
        const url = new URL(link); // Already validated as a Google Maps HTTPS URL.
        if (url.username || url.password || url.port || url.hash ||
            [...url.searchParams.keys()].some(key => /token|auth|credential|secret|session|signature/i.test(key))) {
          throw new AppInvalidInputError("Use a public map link or just the place name.");
        }
      }
      if (!transportHasEndpoint(locations) || (locations.itemType !== "transport"
          && (patch.departureLocationName || patch.destinationLocationName || patch.departureMapUrl || patch.destinationMapUrl || patch.flight))) {
        throw new AppInvalidInputError("Only transport can have route details; name a departure or destination.");
      }
      if ((patch.departureMapUrl && !locations.departureLocationName) ||
          (patch.destinationMapUrl && !locations.destinationLocationName)) {
        throw new AppInvalidInputError("Each transport map link requires its named endpoint.");
      }
      if (effective.startsAt && effective.endsAt && Date.parse(effective.endsAt) <= Date.parse(effective.startsAt)) {
        throw new AppInvalidInputError("The end time must be after the start.");
      }
      if (effective.startsAt && (patch.startsAt || patch.tripDayId)) {
        const venue = itineraryProposalLocalDate(patch, current, trip.timeZone, day.timeZone);
        const match = tripDayIdForInstant(effective.startsAt, { ...clocks, eventZone: venue.timeZone, assignedDayId: day.id });
        if (match !== day.id) throw new AppInvalidInputError("The start does not match the selected trip day.");
      }
      if (!current) once(["event", day.id, patch.title?.toLowerCase(), patch.startsAt,
        (locations.locationName ?? locations.departureLocationName)?.toLowerCase(), locations.destinationLocationName?.toLowerCase()]);
    },
  };
}

// Reuse the delegated read audience: the owner's proposal-only review exception
// does not grant private planning access. A pending edit cannot fork the original.
async function eventTarget(client: PoolClient, actor: TripActor, change: z.infer<typeof edit>) {
  const { rows: [target] } = await client.query<{ patch: ItineraryPatch; revision: number; pending: boolean }>(
    `${visibleEvents}
     SELECT e.patch,e.revision,EXISTS (SELECT 1 FROM change_requests cr WHERE cr.trip_id=$1
         AND cr.entity_id=e.id AND cr.entity_type='itinerary_item'
         AND cr.status='pending' AND cr.invalidated_at IS NULL) AS pending
       FROM events e WHERE e.id=$3 AND CASE WHEN $4 THEN e.operation IN ('create','update')
                                               ELSE e.operation IS NULL END`,
    [actor.tripId, actor.memberId, change.entityId, change.action === "update_pending"]);
  if (!target) throw new AppNotFoundError("Event unavailable.");
  if (target.revision !== change.baseRevision || target.pending) {
    throw new AppConflictError("Refresh events and edit the current pending proposal if any.");
  }
  if ((change.action === "restore" && target.patch.status !== "cancelled")
    || (change.action === "cancel" && target.patch.status === "cancelled")) {
    throw new AppConflictError("Check this event's current status.");
  }
  return target.patch;
}

function rejectSecrets(value: unknown): void {
  if (typeof value === "string" && (value.includes("\0") || containsReservationSecret(value))) {
    throw new AppInvalidInputError("Remove booking secrets and private confirmation links.");
  }
  if (value && typeof value === "object") Object.values(value).forEach(rejectSecrets);
}

/** Only called in the authorized grant's transaction, including its idempotency receipt. */
export async function callChange(client: PoolClient, actor: ConnectorActor, name: string, args: Record<string, unknown>) {
  if (actor.role === "viewer") throw new AppForbiddenError("Only editors and owners can propose changes.");
  const input = name === createName ? creates.parse(args) : name === editName ? edit.parse(args) : null;
  if (!input) throw new AppInvalidInputError("Unknown change tool.");
  rejectSecrets(input);
  const origin = { mcpGrantId: actor.grantId, mcpRequestId: input.requestId };
  await lockCurrentTripActor(client, actor);
  const check = await tripContext(client, actor);

  if ("items" in input) {
    const changes = input.items.map(({ event, expense, reason }): ChangeRequestInput => {
      if (event) {
        check.event(event);
        if (event.linkedExpense) check.expense(event.linkedExpense, event);
        return { entityType: "itinerary_item", operation: "create", reason, patch: event, source: "ai" };
      }
      check.expense(expense!);
      return { entityType: "expense", operation: "create", reason, patch: expense!, source: "ai" };
    });
    const proposals = await createAiCreateRequestsWithClient(client, actor, actor.tripId, changes, origin);
    return { status: "pending", proposals: proposals.map(row => ({ ...row, proposalRevision: 1 })) };
  }

  const patch = input.patch ?? {};
  check.event(patch, await eventTarget(client, actor, input));
  if (input.action === "update_pending") {
    const updated = await updatePendingItineraryRequestWithClient(client, actor, actor.tripId, input.entityId,
      { proposalRevision: input.baseRevision, patch, reason: input.reason }, origin);
    return { status: "pending", proposals: [{ id: updated.requestId, status: "pending", proposalRevision: updated.proposalRevision }] };
  }
  const proposal = await createChangeRequestWithClient(client, actor, actor.tripId, {
    entityType: "itinerary_item", entityId: input.entityId, operation: input.action,
    baseRevision: input.baseRevision, reason: input.reason, patch, source: "ai",
  }, randomUUID(), origin);
  return { status: "pending", proposals: [{ ...proposal, proposalRevision: 1 }] };
}
