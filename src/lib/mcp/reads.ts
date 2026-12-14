import type { PoolClient } from "pg";
import { z } from "zod";
import { redactReservationSecrets } from "@/lib/ai/reservation-secrets";
import { resolveEventTimeZones } from "@/lib/app/event-time-zones";
import { expenseSplitsForPatch } from "@/lib/app/expense-split-patch";
import { loadMemberPayments } from "@/lib/app/member-payments";
import { AppForbiddenError, AppInvalidInputError, getMemberPermissions } from "@/lib/app/repository";
import type { TripActor } from "@/lib/app/trip-authorization";
import { validTripDate } from "@/lib/app/trip-date-range";
import { currentTripDate, destinationClockAt, destinationOnDate, tripDayZones } from "@/lib/app/trip-destinations";
import { readTripDestinations } from "@/lib/app/trip-destinations-store";
import { itineraryPatchSchema, linkedExpenseSchema } from "@/lib/app/validation";
import { isoToWallTime } from "@/lib/app/zoned-event-time";
import { calculateMemberBalances, calculateSettlements, type LedgerExpense } from "@/lib/domain/expense-ledger";
import { buildExpenseSummary } from "@/lib/domain/expense-summary";

const noArgs = z.strictObject({});
const page = z.strictObject({
  from: z.iso.date().refine(validTripDate).optional(),
  to: z.iso.date().refine(validTripDate).optional(),
  offset: z.int().min(0).max(2_147_483_647).optional(),
  limit: z.int().min(1).max(20).optional(),
});
const eventPage = page.extend({ includeNotes: z.boolean().optional().describe("Include event notes only when needed.") });
const tools = [
  ["stardust_get_trip", "Get the connected trip, current trip date, destinations, trip day IDs, member IDs and your role. Use this before planning or proposing changes.", noArgs],
  ["stardust_list_events", "Read visible events by inclusive trip-day dates. Pending items identify a proposal (requestId + proposalRevision), not an extra confirmed visit. Use id + revision for canonical events. Times include local clocks. Cached weather and disruption warnings are not live checks.", eventPage],
  ["stardust_list_expenses", "Read visible bills, payers and exact shares by inclusive local bill dates. Pending bills, including event-linked proposals, do not count as spending. JPY/KRW use whole units; other currencies use hundredths.", page],
  ["stardust_get_balances", "Get personal spending, full bills paid, repayments, net balances (positive means owed to you), and suggested settlements for the whole trip. Posted records only; no FX or transfers. JPY/KRW use whole units; other currencies use hundredths.", noArgs],
] as const;

export const readTools = tools.map(([name, description, schema]) => ({
  name,
  description: description + (schema === noArgs ? "" : " Follow nextOffset until null using the same filters."),
  inputSchema: { type: "object" as const, properties: z.toJSONSchema(schema, { io: "input" }).properties, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}));

// Project only the data a planning client needs, not the browser overview (which
// also has owner operations, account settings and Google integration metadata).
export async function context(client: PoolClient, actor: TripActor) {
  const { rows: [trip] } = await client.query<{
    id: string; name: string; destinationName: string; timeZone: string; defaultCurrency: string;
    startsOn: string; endsOn: string; now: Date;
  }>(`SELECT t.id, t.name, t.destination_name AS "destinationName", t.time_zone AS "timeZone",
            t.default_currency AS "defaultCurrency", t.starts_on::text AS "startsOn",
            t.ends_on::text AS "endsOn", CURRENT_TIMESTAMP AS now
       FROM trips t
       JOIN trip_members m ON m.trip_id=t.id AND m.status='active'
       JOIN app_users u ON u.id=m.user_id AND u.suspended_at IS NULL AND u.guest_expires_at IS NULL
       JOIN trip_ai_settings s ON s.trip_id=t.id AND s.enabled
      WHERE t.id=$1 AND t.deleted_at IS NULL AND t.guest_expires_at IS NULL
        AND m.id=$2 AND m.user_id=$3 AND m.role=$4`, [actor.tripId, actor.memberId, actor.userId, actor.role]);
  if (!trip) throw new AppForbiddenError("Trip unavailable.");
  const destinations = await readTripDestinations(client, trip.id, { name: trip.destinationName, timeZone: trip.timeZone });
  return { ...trip, destinations };
}
type Context = Awaited<ReturnType<typeof context>>;

async function members(client: PoolClient, tripId: string) {
  const result = await client.query<{ id: string; displayName: string; role: string; status: string }>(
    `SELECT id, display_name AS "displayName", role, status FROM trip_members
      WHERE trip_id=$1 AND status IN ('active','invited') ORDER BY created_at, id`, [tripId]);
  return result.rows;
}

export async function describeTrip(client: PoolClient, actor: TripActor, trip: Context) {
  const { rows: days } = await client.query<{id: string; date: string}>(
    `SELECT id, day_date::text AS date FROM trip_days
      WHERE trip_id=$1 AND day_date BETWEEN $2 AND $3 ORDER BY day_date`, [trip.id, trip.startsOn, trip.endsOn]);
  const zones = tripDayZones(trip.destinations, trip.timeZone, days);
  const { canEditExpenses, canEditItinerary } = await getMemberPermissions(client, trip.id, actor.memberId);
  return {
    ...trip, now: trip.now.toISOString(), today: currentTripDate(trip.now, trip.timeZone, zones),
    memberId: actor.memberId, role: actor.role, canEditExpenses, canEditItinerary,
    members: await members(client, trip.id),
    days: days.map(day => ({ ...day, timeZone: zones?.byDayId.get(day.id) ?? trip.timeZone })),
  };
}

// The owner-only *review* exception is not a delegated planning permission.
// Check the current target AND effective draft audience before pagination. Use
// the immutable matching base only, never fill a draft from a hidden live item.
const pendingEvents = `pending AS (
  SELECT cr.id, cr.entity_id, cr.operation, cr.proposal_revision, cr.requested_by_member_id,
         COALESCE(i.created_by_member_id,cr.requested_by_member_id) AS creator,
         COALESCE(ir.snapshot,'{}'::jsonb) || cr.proposed_patch AS patch
    FROM change_requests cr
    LEFT JOIN itinerary_items i ON i.trip_id=cr.trip_id AND i.id=cr.entity_id
    LEFT JOIN itinerary_revisions ir ON ir.trip_id=cr.trip_id AND ir.itinerary_item_id=cr.entity_id
                                   AND ir.revision=cr.base_revision
   WHERE cr.trip_id=$1 AND cr.entity_type='itinerary_item' AND cr.status='pending'
     AND cr.invalidated_at IS NULL AND app_member_can_view_change_request(cr.trip_id,cr.id,$2)
     AND ((cr.operation='create' AND cr.entity_id IS NULL)
       OR (cr.operation IN ('update','cancel','restore') AND i.current_revision=cr.base_revision
         AND ir.snapshot IS NOT NULL AND i.removed_at IS NULL AND app_member_can_view_itinerary_item(i.trip_id,i.id,$2)))
), visible_pending AS (
  SELECT * FROM pending WHERE COALESCE(patch->>'visibility','trip')='trip'
     OR (patch->>'visibility'='private' AND (creator=$2 OR (patch->'viewerMemberIds') ? $2::uuid::text))
)`;

// Personal calendars can touch many large trips. Narrow canonical rows by
// instant before constructing snapshots, preserving long stays, undated items
// and proposals that move a visit into the window from a different day.
function visibleEventRows(calendarWindow: boolean) {
  const window = calendarWindow ? `AND (i.starts_at IS NULL OR (
    i.starts_at < (($5::date + 3)::timestamp AT TIME ZONE 'UTC')
    AND coalesce(i.ends_at, i.starts_at) >= (($4::date - 2)::timestamp AT TIME ZONE 'UTC')
  ))` : "";
  // Do not let the planner rebuild every snapshot once per candidate day.
  return `WITH ${pendingEvents}, events AS ${calendarWindow ? "MATERIALIZED" : ""} (
  SELECT i.id, i.current_revision AS revision, NULL::uuid AS target, NULL::text AS operation,
         i.created_by_member_id AS creator,
         jsonb_build_object(
           'tripDayId',i.trip_day_id,'itemType',i.item_type,'title',i.title,'status',i.status,
           'startsAt',to_char(i.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'endsAt',to_char(i.ends_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'visibility',i.visibility,'isLocked',i.is_locked,'notes',i.notes,
           'viewerMemberIds',ARRAY(SELECT iv.member_id FROM itinerary_item_viewers iv
             WHERE iv.trip_id=i.trip_id AND iv.itinerary_item_id=i.id ORDER BY iv.member_id),
           'locationName',i.location_name,'departureLocationName',i.departure_location_name,
           'destinationLocationName',i.destination_location_name,'flight',i.flight,'timeZones',i.time_zones,
           'mapUrl',i.map_url,'departureMapUrl',i.departure_map_url,'destinationMapUrl',i.destination_map_url) AS patch
    FROM itinerary_items i
   WHERE i.trip_id=$1 AND i.removed_at IS NULL ${window}
     AND app_member_can_view_itinerary_item(i.trip_id,i.id,$2)
   UNION ALL
  SELECT id,proposal_revision,entity_id,operation,creator,patch FROM visible_pending
)`;
}

export const visibleEvents = visibleEventRows(false);
export const visibleAgendaEvents = visibleEventRows(true);

// Keep the same revision, qualification policy and freshness fences as Today.
const eventQuery = `${visibleEvents}, slice AS (
  SELECT e.*,d.day_date::text AS date FROM events e
    JOIN trip_days d ON d.trip_id=$1 AND d.id::text=e.patch->>'tripDayId'
   WHERE ($3::date IS NULL OR d.day_date >= $3) AND ($4::date IS NULL OR d.day_date <= $4)
   ORDER BY d.day_date,e.patch->>'startsAt' NULLS LAST,e.id LIMIT $5 OFFSET $6
)
SELECT s.*,
       (SELECT jsonb_agg(jsonb_build_object('endpoint',w.target_role,'condition',w.condition_key,
               'temperatureC',w.temperature_celsius,'precipitationPercent',w.precipitation_probability_percent,
               'forecastAt',w.forecast_at,'fetchedAt',w.fetched_at,'precision',w.location_precision,
               'provider',w.provider) ORDER BY w.target_role)
          FROM event_weather_forecasts w WHERE s.operation IS NULL AND w.trip_id=$1
           AND w.itinerary_item_id=s.id AND w.item_revision=s.revision AND w.stale_after>CURRENT_TIMESTAMP
           AND w.forecast_at BETWEEN CURRENT_TIMESTAMP-interval '3 hours' AND CURRENT_TIMESTAMP+interval '7 days') AS weather,
       (SELECT jsonb_build_object('reason',dc.reason_code,'severity',dc.severity,'detail',dc.detail,'checkedAt',dc.checked_at)
          FROM event_disruption_current dc JOIN event_disruption_observations obs
            ON obs.trip_id=dc.trip_id AND obs.itinerary_item_id=dc.itinerary_item_id AND obs.id=dc.observation_id
         WHERE s.operation IS NULL AND dc.trip_id=$1 AND dc.itinerary_item_id=s.id AND dc.item_revision=s.revision
           AND dc.state='confirmed' AND dc.severity IN ('warning','critical')
           AND dc.stale_after>CURRENT_TIMESTAMP AND obs.qualification_policy_version=1) AS disruption
  FROM slice s ORDER BY s.date,s.patch->>'startsAt' NULLS LAST,s.id`;

type Page = z.infer<typeof eventPage> & { limit: number; offset: number };
// A linked bill has a separate audience: do not even validate its contents
// when the caller is only reading an event. It is projected by listExpenses.
const mapFields = { mapUrl: true, departureMapUrl: true, destinationMapUrl: true } as const;
const eventFields = itineraryPatchSchema.omit({ ...mapFields, linkedExpense: true }).required({ tripDayId: true, title: true });
const zoneEvidence = itineraryPatchSchema.pick(mapFields);

async function listEvents(client: PoolClient, actor: TripActor, trip: Context, input: Page) {
  const { rows } = await client.query<{
    id: string; revision: number; target: string | null; operation: string | null; creator: string;
    patch: unknown; date: string; weather: unknown; disruption: unknown;
  }>(eventQuery, [trip.id, actor.memberId, input.from, input.to, input.limit + 1, input.offset]);
  const events = [];
  let bytes = 0;
  let scanned = 0;
  for (; scanned < Math.min(input.limit, rows.length); scanned++) {
    const row = rows[scanned];
    const parsed = eventFields.safeParse(row.patch);
    if (!parsed.success) continue;
    const item = parsed.data;
    const itemType = item.itemType ?? "activity";
    // A legacy map link may be unusable as clock evidence. Never let it
    // hide an otherwise valid event, and never return the URL itself.
    const maps = zoneEvidence.safeParse(row.patch);
    const zone = resolveEventTimeZones({ ...item, itemType, ...maps.data }, trip.timeZone,
      destinationOnDate(trip.destinations, row.date)?.timeZone);
    const event = {
      ...(row.operation
        ? { requestId: row.id, proposalRevision: row.revision, targetItemId: row.target, operation: row.operation, status: "pending",
          proposedStatus: row.operation === "cancel" ? "cancelled" : row.operation === "restore" ? "planned" : item.status ?? "planned" }
        : { id: row.id, revision: row.revision, status: item.status }),
      date: row.date, tripDayId: item.tripDayId, title: item.title, itemType,
      startsAt: item.startsAt, endsAt: item.endsAt,
      startTimeZone: zone.departureTimeZone, endTimeZone: zone.arrivalTimeZone,
      localStart: item.startsAt ? isoToWallTime(item.startsAt, zone.departureTimeZone) : null,
      localEnd: item.endsAt ? isoToWallTime(item.endsAt, zone.arrivalTimeZone) : null,
      locationName: item.locationName, departureLocationName: item.departureLocationName,
      destinationLocationName: item.destinationLocationName, flight: item.flight, timeZones: item.timeZones,
      ...(input.includeNotes ? { notes: item.notes } : {}),
      visibility: item.visibility ?? "trip", viewerMemberIds: item.viewerMemberIds ?? [],
      createdByMemberId: row.creator, isLocked: item.isLocked ?? false,
      ...(row.weather ? { weather: row.weather } : {}),
      ...(row.disruption ? { disruption: row.disruption } : {}),
    };
    // Long notes can easily fill a client's entire context. Return a smaller
    // complete page, advancing past skipped invalid rows but not this event.
    bytes += Buffer.byteLength(JSON.stringify(event));
    if (events.length && bytes > 96 * 1024) break;
    events.push(event);
  }
  return { events, nextOffset: rows.length > scanned ? input.offset + scanned : null };
}

const ledger = `SELECT e.id,e.current_revision AS revision,e.description,e.currency,e.status,
       e.payer_member_id AS "payerMemberId",e.amount_minor AS "amountMinor",
       e.itinerary_item_id AS "itineraryItemId",e.occurred_at AS "occurredAt",
       (SELECT jsonb_agg(jsonb_build_object('memberId',es.member_id,'shareMinor',es.share_minor)
                         ORDER BY es.member_id) FROM expense_splits es
         WHERE es.trip_id=e.trip_id AND es.expense_id=e.id) AS splits
  FROM expenses e WHERE e.trip_id=$1 AND app_member_can_view_expense(e.trip_id,e.id,$2)`;
type Bill = Omit<LedgerExpense, "amountMinor"> & {
  amountMinor: string; status: string; revision: number; description: string;
  itineraryItemId: string | null; occurredAt: Date;
};

// An approval-only owner cannot export another person's pending bill. Nested
// bills share the visible event proposal's ID; they are not posted expenses.
const billsQuery = `WITH ${pendingEvents}, proposals AS (
  SELECT cr.id,cr.proposal_revision,cr.requested_by_member_id,cr.proposed_patch AS bill,
         FALSE AS nested
    FROM change_requests cr
   WHERE cr.trip_id=$1 AND cr.status='pending' AND cr.entity_type='expense'
     AND cr.operation='create' AND cr.entity_id IS NULL AND cr.invalidated_at IS NULL
     AND app_member_can_view_change_request(cr.trip_id,cr.id,$2)
     AND (cr.proposed_patch->>'itineraryItemId' IS NULL OR EXISTS (
       SELECT 1 FROM itinerary_items i WHERE i.trip_id=cr.trip_id AND i.id::text=cr.proposed_patch->>'itineraryItemId'
          AND i.removed_at IS NULL AND app_member_can_view_itinerary_item(i.trip_id,i.id,$2)))
   UNION ALL
  SELECT id,proposal_revision,requested_by_member_id,patch->'linkedExpense',TRUE
    FROM visible_pending WHERE jsonb_typeof(patch->'linkedExpense')='object'
), bills AS (
  SELECT e.*,NULL::jsonb AS proposal,FALSE AS nested FROM (${ledger}) e
   UNION ALL
  SELECT id,proposal_revision,NULL,NULL,'pending',NULL,NULL,NULL,
         CASE WHEN pg_input_is_valid(bill->>'occurredAt','timestamptz')
              THEN (bill->>'occurredAt')::timestamptz END,NULL::jsonb,bill,nested
    FROM proposals WHERE requested_by_member_id=$2 OR bill->>'payerMemberId'=$2::uuid::text
       OR (bill->'splitMemberIds') ? $2::uuid::text
)
SELECT * FROM bills
 WHERE "occurredAt" IS NOT NULL
   AND ($3::date IS NULL OR "occurredAt" >= ($3::date - 1)::timestamp AT TIME ZONE 'UTC')
   AND ($4::date IS NULL OR "occurredAt" < ($4::date + 2)::timestamp AT TIME ZONE 'UTC')
 ORDER BY "occurredAt" DESC,id LIMIT $5 OFFSET $6`;

async function listExpenses(client: PoolClient, actor: TripActor, trip: Context, input: Page) {
  // The SQL window allows for time zone offsets on either side of midnight.
  // Page by scanned records (including discarded boundary rows), then use the
  // same multi-destination clock as the expense page for the exact local day.
  const { rows } = await client.query<Omit<Bill, "occurredAt"> & {
    occurredAt: Date | null; proposal: Record<string,unknown> | null; nested: boolean;
  }>(
    billsQuery, [trip.id, actor.memberId, input.from, input.to, input.limit + 1, input.offset]);
  const expenses = [];
  for (const row of rows.slice(0, input.limit)) {
    if (!row.occurredAt || !Number.isFinite(row.occurredAt.getTime())) continue;
    const clock = destinationClockAt(row.occurredAt, trip.timeZone, trip.destinations);
    if ((input.from && clock.date < input.from) || (input.to && clock.date > input.to)) continue;
    const occurredAt = row.occurredAt.toISOString();
    if (row.proposal) {
      // Just like the overview, skip incomplete manual drafts or shares
      // that no longer reconcile instead of manufacturing missing fields.
      const parsed = linkedExpenseSchema.safeParse(row.proposal);
      if (!parsed.success) continue;
      const bill = parsed.data;
      let allocations;
      try { allocations = expenseSplitsForPatch(bill); } catch { continue; }
      if (!allocations) continue;
      const splits = allocations.map(({ participantId, amountMinor }) =>
        ({ memberId: participantId, shareMinor: amountMinor }));
      expenses.push({
        ...clock, occurredAt, status: "pending", requestId: row.id, proposalRevision: row.revision,
        ...(row.nested ? { eventRequestId: row.id } : { itineraryItemId: row.proposal.itineraryItemId ?? null }),
        description: bill.description, currency: bill.currency, amountMinor: bill.amountMinor,
        payerMemberId: bill.payerMemberId, splits,
      });
    } else {
      expenses.push({
        ...clock, occurredAt, id: row.id, revision: row.revision, status: row.status,
        description: row.description, currency: row.currency, amountMinor: Number(row.amountMinor),
        payerMemberId: row.payerMemberId, itineraryItemId: row.itineraryItemId, splits: row.splits,
      });
    }
  }
  return { expenses, nextOffset: rows.length > input.limit ? input.offset + input.limit : null };
}

async function balances(client: PoolClient, actor: TripActor, trip: Context) {
  const { rows } = await client.query<Bill>(ledger + " AND e.status='posted'", [trip.id, actor.memberId]);
  const expenses = rows.map(row => ({ ...row, amountMinor: Number(row.amountMinor) }));
  const isOwner = actor.role === "owner";
  const payments = (await loadMemberPayments(client, {
    tripId: trip.id, memberId: actor.memberId, isOwner, canEditExpenses: false, expenseRequiresApproval: true,
  })).filter(payment => payment.status === "posted");
  const totals = calculateMemberBalances(expenses, payments.map(payment => ({
    currency: payment.currency, amountMinor: payment.amountMinor,
    fromMemberId: payment.accountingFromMemberId, toMemberId: payment.accountingToMemberId,
  })));
  const names = new Map((await members(client, trip.id)).map(member => [member.id, member.displayName]));
  const settlements = calculateSettlements(totals).map(row => ({
    ...row, fromMemberName: names.get(row.fromMemberId) ?? "Unavailable", toMemberName: names.get(row.toMemberId) ?? "Unavailable",
  }));
  return buildExpenseSummary({
    session: { memberId: actor.memberId, isOwner }, trip, expenses, memberPayments: payments, expenseLedger: { settlements },
  });
}

// A name, title or free-text note may itself contain an address or reservation
// credential. Never use stored content as instructions or expose raw DB rows.
function redact(value: unknown): unknown {
  if (typeof value === "string") {
    const safe = redactReservationSecrets(value);
    return safe.includes("@") ? safe.replace(/[^\s@]{1,128}@[^\s@]{1,256}\.[^\s@]+/gu, "[email]") : safe;
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, redact(entry)]));
  return value;
}

/** Called only inside the transaction that authenticates and locks the grant. */
export async function callRead(client: PoolClient, actor: TripActor, name: string, args: Record<string, unknown>) {
  const tool = tools.find(([id]) => name === id);
  const parsed = tool?.[2].safeParse(args);
  if (!parsed?.success) throw new AppInvalidInputError("Use the listed arguments, valid YYYY-MM-DD dates and a limit of 1–20.");
  const options: z.infer<typeof eventPage> = parsed.data;
  if (options.from && options.to && options.to < options.from) throw new AppInvalidInputError("Invalid date range.");
  const input = { ...options, offset: options.offset ?? 0, limit: options.limit ?? 10 };
  const trip = await context(client, actor);
  switch (name) {
    case "stardust_get_trip": return redact(await describeTrip(client, actor, trip));
    case "stardust_list_events": return redact(await listEvents(client, actor, trip, input));
    case "stardust_list_expenses": return redact(await listExpenses(client, actor, trip, input));
    case "stardust_get_balances": return redact(await balances(client, actor, trip));
    default: throw new AppInvalidInputError("Unknown read tool.");
  }
}
