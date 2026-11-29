import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthConfig } from "@/lib/auth/config";
import { SessionUnavailableError } from "@/lib/auth/errors";
import { rotateSession } from "@/lib/auth/repository";

const now = new Date("2030-03-01T12:00:00Z");
const config = { authSecret: "synthetic-renewal-secret-for-tests" } as AuthConfig;
function database(options: { guestDeadline?: Date; unavailable?: boolean; replay?: boolean } = {}) {
  const query = vi.fn(async (sql: string, values?: unknown[]) => {
    void values;
    if (sql.includes("WHERE previous_token_hash")) return { rows: options.replay ? [{ id: "session" }] : [] };
    if (sql.includes("locked_refresh AS MATERIALIZED")) return { rows: options.unavailable ? [] : [{
      id: "session", trip_id: "trip", member_id: "member", user_id: "user", role: "editor",
      absolute_expires_at: new Date(now.getTime() + 60_000), guest_expires_at: options.guestDeadline ?? null,
    }] };
    return { rows: [], rowCount: 1 };
  });
  return { query, pool: { connect: async () => ({ query, release: vi.fn() }) } as unknown as Pool };
}

describe("two-week activity renewal", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
  afterEach(() => vi.useRealTimers());
  it("renews a still-valid legacy deadline for another 14 days without a fixed authentication age", async () => {
    const db = database();
    const grant = await rotateSession(db.pool, config, "synthetic-token");
    const deadline = new Date("2030-03-15T12:00:00Z");
    expect(grant.expiresAt).toEqual(deadline);
    expect(grant.absoluteExpiresAt).toEqual(deadline);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("absolute_expires_at = $4"),
      ["session", expect.any(Buffer), deadline, deadline]);
    const sql = db.query.mock.calls.find(([value]) => value.includes("locked_refresh"))![0];
    expect(sql.indexOf("FOR UPDATE OF s")).toBeLessThan(sql.indexOf("expires_at > clock_timestamp()"));
    expect(sql).toContain("s.revoked_at IS NULL");
    expect(sql).toContain("tm.user_id = s.user_id AND tm.status = 'active'");
    expect(sql).toContain("'suspended_at') IS NULL");
  });
  it("never extends a guest beyond the original account expiry", async () => {
    const guestDeadline = new Date(now.getTime() + 6 * 3_600_000);
    const db = database({ guestDeadline });
    const grant = await rotateSession(db.pool, config, "synthetic-guest-token");
    expect(grant.expiresAt).toEqual(guestDeadline);
    expect(grant.absoluteExpiresAt).toEqual(guestDeadline);
  });
  it.each([{ unavailable: true }, { replay: true }])("does not renew invalid or replayed credentials: %j", async (options) => {
    const db = database(options);
    await expect(rotateSession(db.pool, config, "synthetic-invalid-token")).rejects.toThrow(SessionUnavailableError);
    expect(db.query.mock.calls.some(([sql]) => sql.includes("SET previous_token_hash = token_hash"))).toBe(false);
  });
});
