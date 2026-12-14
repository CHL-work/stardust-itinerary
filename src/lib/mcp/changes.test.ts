import type { PoolClient } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAiCreateRequestsWithClient, createChangeRequestWithClient, updatePendingItineraryRequestWithClient,
} from "@/lib/app/repository";
import { callChange, changeTools } from "./changes";

const id = (n: number) => "20000000-0000-4000-8000-" + String(n).padStart(12, "0");
const actor = { tripId: id(1), userId: id(2), memberId: id(3), grantId: id(4), role: "owner" as const };
const requester = actor.memberId, other = id(5), day = id(6), requestId = id(7), entityId = id(8);
const query = vi.fn();
const client = { query } as unknown as PoolClient;
vi.mock("@/lib/app/trip-authorization", () => ({ lockCurrentTripActor: vi.fn() }));
vi.mock("@/lib/app/repository", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/app/repository")>(),
  createAiCreateRequestsWithClient: vi.fn(),
  createChangeRequestWithClient: vi.fn(),
  updatePendingItineraryRequestWithClient: vi.fn(),
}));
vi.mock("./reads", () => ({
  visibleEvents: "WITH events AS (SELECT 1)",
  context: vi.fn(),
  describeTrip: () => ({
    canEditExpenses: true, canEditItinerary: true,
    days: [{ id: day, date: "2030-04-01", timeZone: "Asia/Tokyo" },
      { id: id(9), date: "2030-04-02", timeZone: "Asia/Tokyo" }],
    timeZone: "Asia/Tokyo", destinations: [], members: [{ id: requester }, { id: other }],
  }),
}));

const reason = "Requested by traveler";
const event = {
  title: "Museum", itemType: "activity", tripDayId: day, visibility: "trip", viewerMemberIds: [],
  startsAt: "2030-04-01T08:30:00+09:00",
};
const bill = {
  description: "Two tickets", amountMinor: 950, currency: "JPY", payerMemberId: requester,
  splitMemberIds: [requester, other], occurredAt: event.startsAt,
  splitAmounts: [{ memberId: requester, amountMinor: 600 }, { memberId: other, amountMinor: 350 }],
};
const create = "stardust_propose_creates", edit = "stardust_propose_event_change";
const submit = (items: unknown[]) => callChange(client, actor, create, { requestId, items });
const update = { requestId, entityId, baseRevision: 3, action: "update", patch: { title: "Art museum" }, reason };
const revise = (change: object) => callChange(client, actor, edit, { ...update, ...change });
const origin = { mcpGrantId: actor.grantId, mcpRequestId: requestId };

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue({ rows: [{ revision: 3, pending: false, patch: event }] });
});

describe("MCP proposal boundary", () => {
  it("advertises only idempotent, closed-world proposal tools with the same strict input as the parser", () => {
    expect(changeTools.map(t => t.name)).toEqual([create, edit]);
    for (const tool of changeTools) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: true, openWorldHint: false });
      expect(tool.inputSchema.required).toContain("requestId");
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(JSON.stringify(tool.inputSchema)).not.toMatch(/applyNow|isLocked|mcpGrantId|aiRequestId|approve|\$ref/);
    }
  });

  it("converts local dates and submits a private linked bill and a separate bill without an owner fast path", async () => {
    vi.mocked(createAiCreateRequestsWithClient).mockResolvedValueOnce([
      { id: id(10), status: "pending" }, { id: id(11), status: "pending" },
    ]);
    const expense = { ...bill, description: "Lunch", itineraryItemId: entityId, splitAmounts: undefined };
    const visit = { ...event, visibility: "private", viewerMemberIds: [other], linkedExpense: bill };
    const result = await submit([{ reason, event: visit }, { reason, expense }]);
    expect(result).toEqual({ status: "pending", proposals: [
      { id: id(10), status: "pending", proposalRevision: 1 },
      { id: id(11), status: "pending", proposalRevision: 1 },
    ] });
    const utc = "2030-03-31T23:30:00.000Z";
    expect(createAiCreateRequestsWithClient).toHaveBeenCalledWith(client, actor, actor.tripId, [
      { entityType: "itinerary_item", source: "ai", operation: "create", reason,
        patch: { ...visit, startsAt: utc, linkedExpense: { ...bill, occurredAt: utc } } },
      { entityType: "expense", source: "ai", operation: "create", reason, patch: { ...expense, occurredAt: utc } },
    ], origin);
  });

  it("accepts transport and a date-specific flight identifier without manufacturing an end time", async () => {
    vi.mocked(createAiCreateRequestsWithClient).mockResolvedValueOnce([{ id: entityId, status: "pending" }]);
    const flight = { ...event, itemType: "transport", departureLocationName: "HND", flight: { flightNumber: "JL123" } };
    await submit([{ event: flight, reason }]);
    const patch = vi.mocked(createAiCreateRequestsWithClient).mock.calls[0][3][0].patch;
    expect(patch).toMatchObject({ flight: flight.flight, departureLocationName: "HND" });
    expect(patch).not.toHaveProperty("endsAt");
  });

  it.each([
    ["no items", []],
    ["too many", Array.from({ length: 21 }, (_, n) => ({ reason, event: { ...event, title: String(n) } }))],
    ["neither item", [{ reason }]],
    ["both items", [{ reason, event, expense: bill }]],
    ["repeated event", [{ reason, event }, { reason, event: { ...event, title: "MUSEUM" } }]],
    ["repeated linked bill", [{ reason, event: { ...event, linkedExpense: bill } }, { reason, expense: bill }]],
    ["authorization fields", [{ reason, event, applyNow: true }]],
    ["owner lock", [{ reason, event: { ...event, isLocked: true } }]],
    ["missing audience", [{ reason, event: { ...event, visibility: undefined } }]],
    ["private viewers on public event", [{ reason, event: { ...event, viewerMemberIds: [other] } }]],
    ["wrong time", [{ reason, event: { ...event, endsAt: "2030-03-31T23:00:00Z" } }]],
    ["timezone omitted", [{ reason, event: { ...event, startsAt: "2030-04-01T12:00:00" } }]],
    ["wrong day", [{ reason, event: { ...event, tripDayId: id(9) } }]],
    ["off-trip bill", [{ reason, expense: { ...bill, occurredAt: "2030-03-20T23:00:00Z" } }]],
    ["endpoint missing", [{ reason, event: { ...event, itemType: "transport" } }]],
    ["flight without transport", [{ reason, event: { ...event, flight: { flightNumber: "JL123" } } }]],
    ["unsafe map", [{ reason, event: { ...event, mapUrl: "https://not-maps.example" } }]],
    ["map with credentials", [{ reason, event: { ...event, mapUrl: "https://traveler@www.google.com/maps" } }]],
    ["map without endpoint", [{ reason, event: { ...event, itemType: "transport", departureLocationName: "Museum", destinationMapUrl: "https://www.google.com/maps" } }]],
    ["credential in receipt", [{ reason, event: { ...event, notes: "Booking PIN: 1234" } }]],
    ["unknown member", [{ reason, expense: { ...bill, payerMemberId: id(12) } }]],
    ["void", [{ reason, expense: { ...bill, status: "void" } }]],
    ["invalid currency", [{ reason, expense: { ...bill, currency: "USA" } }]],
    ["private bill outsider", [{ reason, event: { ...event, visibility: "private", linkedExpense: bill } }]],
    ["duplicate member", [{ reason, expense: { ...bill, splitMemberIds: [other, other] } }]],
    ["last bill does not balance", [{ reason, event }, { reason, expense: { ...bill, amountMinor: 951 } }]],
  ])("rejects %s before any proposal writes", async (_label, items) => {
    await expect(submit(items)).rejects.toThrow();
    expect(createAiCreateRequestsWithClient).not.toHaveBeenCalled();
  });

  it("does not accept a user-supplied origin, grant or trip, even for owners", async () => {
    for (const extra of [{ tripId: actor.tripId }, origin, { source: "ai" }, { aiRequestId: id(10) }]) {
      await expect(revise(extra)).rejects.toThrow();
    }
    await expect(callChange(client, { ...actor, role: "viewer" }, edit, update)).rejects.toThrow();
    await expect(callChange(client, actor, "approve", update)).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });

  it("edits the same pending revision, not the event, without returning the stored patch", async () => {
    vi.mocked(updatePendingItineraryRequestWithClient).mockResolvedValueOnce({
      requestId: entityId, proposalRevision: 4, reason: "not for the connector",
    } as Awaited<ReturnType<typeof updatePendingItineraryRequestWithClient>>);
    expect(await revise({ action: "update_pending" })).toEqual({
      status: "pending", proposals: [{ id: entityId, status: "pending", proposalRevision: 4 }],
    });
    expect(query).toHaveBeenCalledWith(expect.any(String), [actor.tripId, actor.memberId, entityId, true]);
    expect(updatePendingItineraryRequestWithClient).toHaveBeenCalledWith(client, actor, actor.tripId, entityId,
      { proposalRevision: 3, patch: update.patch, reason }, origin);
    expect(createChangeRequestWithClient).not.toHaveBeenCalled();
  });

  it.each(["update", "cancel", "restore"])("stages a single canonical %s against its revision", async action => {
    const patch = action === "update" ? update.patch : undefined;
    query.mockResolvedValueOnce({ rows: [{ revision: 3, patch: { ...event, status: action === "restore" ? "cancelled" : "planned" } }] });
    vi.mocked(createChangeRequestWithClient).mockResolvedValueOnce({ id: id(12), status: "pending" });
    await revise({ action, patch });
    expect(createChangeRequestWithClient).toHaveBeenCalledWith(client, actor, actor.tripId,
      { entityType: "itinerary_item", entityId, operation: action, baseRevision: 3, patch: patch ?? {}, reason, source: "ai" },
      expect.any(String), origin);
  });

  it("refuses hidden, stale, duplicated, unauthorized and invalid edits", async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ revision: 3, pending: true }] });
    await expect(revise({ action: "update_pending" })).rejects.toThrow(/unavailable/);
    await expect(revise({})).rejects.toThrow(/Refresh/);
    await expect(revise({ baseRevision: 1 })).rejects.toThrow(/Refresh/);
    for (const patch of [{}, { isLocked: true }, { linkedExpense: null }, { linkedExpense: bill }]) {
      await expect(revise({ action: "update_pending", patch })).rejects.toThrow();
    }
    for (const action of ["cancel", "void", "approve"]) await expect(revise({ action })).rejects.toThrow();
    expect(updatePendingItineraryRequestWithClient).not.toHaveBeenCalled();
    expect(createChangeRequestWithClient).not.toHaveBeenCalled();
  });
});
