import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";

import { callRead, readTools } from "@/lib/mcp/reads";

const id = (digit: number) => `40000000-0000-4000-8000-00000000000${digit}`;
const actor = { tripId: id(1), userId: id(2), memberId: id(3), role: "editor" as const };
const trip = {
  id: actor.tripId, name: "Synthetic trip", timeZone: "America/Chicago", destinationName: "Dallas",
  startsOn: "2026-06-09", endsOn: "2026-06-10", defaultCurrency: "USD", now: new Date("2026-06-10T05:30:00Z"),
};
const destinations = [
  { name: "Dallas", time_zone: trip.timeZone, starts_on: "2026-06-09", ends_on: "2026-06-09" },
  { name: "Salt Lake City", time_zone: "America/Denver", starts_on: "2026-06-10", ends_on: "2026-06-10" },
];

function fake(...results: unknown[][]) {
  const query = vi.fn();
  for (const rows of results) query.mockResolvedValueOnce({ rows });
  return { query, client: { query } as unknown as PoolClient };
}

function available(...results: unknown[][]) {
  return fake([trip], [{ present: true }], destinations, ...results);
}

describe("delegated trip reads", () => {
  it("advertises closed, read-only tools and rejects overrides or malformed paging before DB work", async () => {
    const { client, query } = fake();
    for (const tool of readTools) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      await expect(callRead(client, actor, tool.name, { tripId: id(9) })).rejects.toThrow();
    }
    for (const args of [{ from: "2026-02-29" }, { from: "2026-03-02", to: "2026-03-01" },
      { offset: -1 }, { offset: 0.2 }, { limit: 0 }, { limit: 21 }, { includeNotes: "true" }]) {
      await expect(callRead(client, actor, "stardust_list_events", args)).rejects.toThrow();
    }
    expect(query).not.toHaveBeenCalled();
  });

  it("requires the live account, member, trip, role and AI switch even for reads", async () => {
    const { client, query } = fake([]);
    await expect(callRead(client, actor, "stardust_get_trip", {})).rejects.toThrow("Trip unavailable");
    expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("s.enabled"),
      [actor.tripId, actor.memberId, actor.userId, actor.role]);
  });

  it("gives each day its destination clock and only trip member IDs", async () => {
    const { client } = available(
      [{ id: id(4), date: "2026-06-09" }, { id: id(5), date: "2026-06-10" }],
      [{ role: "editor", can_edit_expenses: false }], [{ id: id(3), displayName: "Traveler", role: "editor", status: "active" }]);
    const result = await callRead(client, actor, "stardust_get_trip", {});
    expect(result).toMatchObject({
      memberId: actor.memberId, canEditExpenses: false, canEditItinerary: true,
      days: [{ timeZone: "America/Chicago" }, { timeZone: "America/Denver" }],
    });
    expect(JSON.stringify(result)).not.toContain(actor.userId);
  });

  it("distinguishes proposal revisions, resolves flight endpoint times, and never returns a raw patch", async () => {
    const patch = { title: "AA123", tripDayId: id(4), itemType: "transport",
      departureLocationName: "DFW", destinationLocationName: "SLC", flight: { flightNumber: "AA123" },
      startsAt: "2026-06-09T17:00:00Z", endsAt: "2026-06-09T20:00:00Z",
      notes: "Hotel PIN: 4821; guest@example.test", hiddenField: "must not escape" };
    const row = { id: id(5), date: "2026-06-09", creator: id(3), revision: 2, operation: null, patch };
    const { client, query } = available([row, { ...row, id: id(6), target: row.id, operation: "update", revision: 3 }, row]);
    const result = await callRead(client, actor, "stardust_list_events", { from: "2026-06-09", includeNotes: true, limit: 2 });
    expect(result).toMatchObject({ events: [
      { id: id(5), revision: 2, localStart: "2026-06-09T12:00", localEnd: "2026-06-09T14:00" },
      { requestId: id(6), targetItemId: id(5), proposalRevision: 3, status: "pending" },
    ], nextOffset: 2 });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("app_member_can_view_change_request"),
      [trip.id, actor.memberId, "2026-06-09", undefined, 3, 0]);
    expect(JSON.stringify(result)).not.toMatch(/4821|@example|must not escape/);
    const noNotes = await callRead(available([row]).client, actor, "stardust_list_events", {});
    expect(JSON.stringify(noNotes)).not.toContain("notes");
  });

  it("dates each bill on its trip day clock and preserves linked pending shares exactly", async () => {
    const bill = { description: "Museum", currency: "USD", amountMinor: 101, payerMemberId: id(3),
      splitMemberIds: [id(3),id(4)], splitAmounts: [{ memberId: id(3), amountMinor: 33 }, { memberId: id(4), amountMinor: 68 }],
      occurredAt: "2026-06-10T06:30:00Z" };
    const proposal = { id: id(5), revision: 2, proposal: bill, nested: true, occurredAt: new Date(bill.occurredAt) };
    const { client } = available([proposal, { ...proposal, occurredAt: new Date("2026-06-08T10:00:00Z") }]);
    const result = await callRead(client, actor, "stardust_list_expenses", { from: "2026-06-10" });
    expect(result).toMatchObject({ expenses: [{
      eventRequestId: id(5), amountMinor: 101, status: "pending", date: "2026-06-10", timeZone: "America/Denver",
      splits: [{ memberId: id(3), shareMinor: 33 }, { memberId: id(4), shareMinor: 68 }],
    }], nextOffset: null });
  });

  it("continues a long notes page without skipping events or inspecting hidden bill data", async () => {
    const notes = "東京".repeat(1900);
    const rows = Array.from({ length: 20 }, (_, index) => ({
      id: String(index), date: "2026-06-09", creator: id(3), revision: 1, operation: "create",
      patch: { tripDayId: id(4), title: "Long note", notes, linkedExpense: { hidden: "not an event field" } },
    }));
    const page = await callRead(available(rows).client, actor, "stardust_list_events",
      { includeNotes: true, offset: 10, limit: 20 }) as {events: unknown[]; nextOffset: number};
    expect(page.events.length).toBeGreaterThan(0);
    expect(page.events.length).toBeLessThan(20);
    expect(page.nextOffset).toBe(10 + page.events.length);
    expect(JSON.stringify(page)).not.toContain("hidden");
  });

  it("keeps events with legacy map URLs and counts malformed snapshots as scanned, not delivered", async () => {
    const event = { id: id(5), date: "2026-06-09", creator: id(3), revision: 1, operation: null,
      patch: { tripDayId: id(4), title: "Museum", mapUrl: "https://old.example.test/location" } };
    const invalid = { ...event, patch: { ...event.patch, startsAt: "not a timestamp" } };
    const first = await callRead(available([invalid, event, event]).client, actor, "stardust_list_events", { offset: 4, limit: 2 });
    expect(first).toMatchObject({ events: [{ id: event.id, title: "Museum" }], nextOffset: 6 });
    expect(JSON.stringify(first)).not.toContain("old.example.test");
    const skipped = await callRead(available([invalid, event]).client, actor, "stardust_list_events", { offset: 4, limit: 1 });
    expect(skipped).toEqual({ events: [], nextOffset: 5 });
  });

  it("skips missing dates, missing currencies and unreconciled manual bills without losing later pages", async () => {
    const bill = { description: "Lunch", payerMemberId: actor.memberId, splitMemberIds: [actor.memberId],
      amountMinor: 200, currency: "USD", occurredAt: "2026-06-10T10:00:00Z" };
    const proposal = { id: id(5), revision: 2, proposal: bill, nested: false, occurredAt: new Date(bill.occurredAt) };
    const { client } = available([
      { ...proposal, occurredAt: null, proposal: { ...bill, occurredAt: undefined } },
      { ...proposal, proposal: { ...bill, currency: undefined } },
      { ...proposal, proposal: { ...bill, splitAmounts: [{ memberId: actor.memberId, amountMinor: 199 }] } },
      proposal, proposal,
    ]);
    const result = await callRead(client, actor, "stardust_list_expenses", { offset: 1, limit: 4 });
    expect(result).toMatchObject({ expenses: [{ requestId: proposal.id, amountMinor: 200 }], nextOffset: 5 });
  });

  it("uses posted allocations and bookkeeping repayment legs, without owner totals or payment notes for an editor", async () => {
    const payment = { status: "posted", amount_minor: 25, currency: "USD", accounting_from_member_id: id(4),
      accounting_to_member_id: actor.memberId, note: "private memo", created_at: trip.now, occurred_at: trip.now };
    const { client } = available(
      [{ id: id(5), status: "posted", amountMinor: "100", currency: "USD", payerMemberId: actor.memberId,
        splits: [{ memberId: id(4), shareMinor: 68 }, { memberId: actor.memberId, shareMinor: 32 }] }],
      [payment, { ...payment, status: "pending" }], []);
    const result = await callRead(client, actor, "stardust_get_balances", {});
    expect(result).toMatchObject({ personal: [{ paidMinor: 100, shareMinor: 32, netMinor: 43 }],
      personalRepayments: [{ receivedMinor: 25 }], personalSettlements: [{ amountMinor: 43 }],
      visibleTripTotals: null, ownerSettlements: null });
    expect(JSON.stringify(result)).not.toContain("private memo");
  });
});
