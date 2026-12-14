import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAiPolicy, updateAiSettings } from "@/lib/app/repository";
import type { AuthenticatedSession } from "@/lib/auth/repository";
import { GUEST_FREE_MODEL } from "@/lib/app/types";

beforeEach(() => {
  vi.stubEnv("FREE_AI_ENABLED", "false");
  vi.stubEnv("GUEST_FREE_AI_ENABLED", "false");
});
afterEach(() => vi.unstubAllEnvs());

const memberSession: AuthenticatedSession = {
  sessionId: "session-member",
  tripId: "10000000-0000-4000-8000-000000000001",
  memberId: "20000000-0000-4000-8000-000000000002",
  userId: "00000000-0000-4000-8000-000000000002",
  role: "editor",
  expiresAt: new Date("2030-04-04T00:00:00.000Z"),
  absoluteExpiresAt: new Date("2030-04-06T00:00:00.000Z"),
  displayName: "Member",
  issuer: "test",
  subject: "member-subject",
  generation: 1,
};

function policyClient(usedToday: number, ownerDefaultModel = "claude-haiku-5-5",
  options: { ownProviders?: readonly string[]; sponsored?: boolean; enabled?: boolean; sharedProviders?: readonly string[];
    freeUsage?: { mine: number; hour: number; day: number } } = {}) {
  return {
    query: vi.fn(async (...args: [sql: unknown, params?: readonly unknown[]]) => {
      const [sql] = args;
      const statement = String(sql);
      if (statement.includes("pg_advisory_xact_lock")) return { rows: [{}] };
      if (statement.includes("to_regclass('public.workspace_calendar_reviews')")) return { rows: [{ready: true}] };
      if (statement.includes("to_regclass('public.user_ai_credentials')")) return { rows: [{ present: true }] };
      if (statement.includes("to_regclass('public.trip_ai_key_grants')")) return { rows: [{ present: true }] };
      // A usable grant joins the sponsor's keys, so a grant whose sponsor holds none returns no row.
      if (statement.includes("FROM trip_ai_key_grants")) {
        return { rows: options.sharedProviders?.length ? [{ sponsor_member_id: "20000000-0000-4000-8000-000000000001",
          sponsor_user_id: "00000000-0000-4000-8000-000000000001", sponsor_name: "Synthetic owner", providers: options.sharedProviders }] : [] };
      }
      if (statement.includes("FROM user_ai_credentials")) return { rows: (options.ownProviders ?? []).map((provider) => ({ provider })) };
      if (statement.includes("FROM trip_ai_settings")) {
        return {
          rows: [{
            enabled: options.enabled ?? true,
            owner_default_model: ownerDefaultModel,
            member_model: "gpt-6.2-sol",
            member_daily_limit: 20,
            sponsored: options.sponsored ?? true,
            migrated: options.sponsored === false,
          }],
        };
      }
      if (statement.includes("FROM ai_requests")) {
        if (statement.includes("AS mine")) return { rows: [options.freeUsage ?? { mine: 0, hour: 0, day: 0 }] };
        return { rows: [{ count: String(usedToday) }] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    }),
  };
}

describe("AI policy quota serialization", () => {
  it.each([
    ["gpt-6.1-sol", "gpt-6.2-sol"],
    ["gpt-6-astra", "gpt-6.3-astra"],
    ["gpt-6.1-terra", "gpt-6.2-sol"],
    ["gpt-6-luna", "gpt-6.2-sol"],
    ["unregistered-model", "gpt-6.2-sol"],
    ["guest-free", "gpt-6.2-sol"],
  ])("normalizes stored %s without changing funding or member quotas", async (stored, expected) => {
    const ownerSession = { ...memberSession, role: "owner" as const };
    await expect(getAiPolicy(policyClient(4, stored) as unknown as Pool, ownerSession))
      .resolves.toMatchObject({ model: expected, limit: null });
    await expect(getAiPolicy(policyClient(4, stored) as unknown as Pool, memberSession))
      .resolves.toMatchObject({ model: "gpt-6.2-sol", limit: 20 });
    await expect(getAiPolicy(policyClient(4, stored, { sponsored: false, ownProviders: ["openai"] }) as unknown as Pool, ownerSession))
      .resolves.toMatchObject({ model: expected, credentialSource: "own" });
    await expect(getAiPolicy(policyClient(4, stored, { sponsored: false, sharedProviders: ["openai"] }) as unknown as Pool, memberSession))
      .resolves.toMatchObject({ model: expected, credentialSource: "shared", limit: 20 });
  });

  it("takes the transaction-scoped member lock before reading quota usage", async () => {
    const client = policyClient(19);

    const policy = await getAiPolicy(
      client as unknown as Pool,
      memberSession,
      undefined,
      { serializeMemberQuota: true },
    );

    const statements = client.query.mock.calls.map(([sql]) => String(sql));
    expect(statements.findIndex((sql) => sql.includes("pg_advisory_xact_lock")))
      .toBeLessThan(statements.findIndex((sql) => sql.includes("FROM ai_requests")));
    expect(client.query.mock.calls.find(([sql]) => String(sql).includes("pg_advisory_xact_lock"))?.[1]).toEqual([
      JSON.stringify([memberSession.tripId, memberSession.memberId, "ai-daily-quota"]),
    ]);
    expect(policy).toMatchObject({ model: "gpt-6.2-sol", usedToday: 19, limit: 20 });
  });

  it("keeps owners unlimited without taking the member quota lock", async () => {
    const client = policyClient(50);
    const ownerSession = { ...memberSession, role: "owner" as const };

    const policy = await getAiPolicy(
      client as unknown as Pool,
      ownerSession,
      "claude-haiku-5-5",
      { serializeMemberQuota: true },
    );

    expect(client.query.mock.calls.some(([sql]) => String(sql).includes("pg_advisory_xact_lock")))
      .toBe(false);
    expect(policy).toMatchObject({ model: "claude-haiku-5-5", usedToday: 50, limit: null });
  });

  it("allows an owner to request Astra but rejects an unfunded member's explicit Astra choice", async () => {
    const ownerClient = policyClient(50);
    const ownerSession = { ...memberSession, role: "owner" as const };

    const ownerPolicy = await getAiPolicy(
      ownerClient as unknown as Pool,
      ownerSession,
      "gpt-6.3-astra",
    );
    await expect(getAiPolicy(
      policyClient(3) as unknown as Pool,
      memberSession,
      "gpt-6.3-astra",
    )).rejects.toMatchObject({ reasonCode: "ai_key_required", model: "gpt-6.3-astra" });

    expect(ownerPolicy).toMatchObject({ model: "gpt-6.3-astra", limit: null });
  });

  it("uses a persisted Astra owner default without changing the member model", async () => {
    const ownerSession = { ...memberSession, role: "owner" as const };
    const ownerPolicy = await getAiPolicy(
      policyClient(4, "gpt-6.3-astra") as unknown as Pool,
      ownerSession,
    );
    const memberPolicy = await getAiPolicy(
      policyClient(4, "gpt-6.3-astra") as unknown as Pool,
      memberSession,
    );

    expect(ownerPolicy).toMatchObject({ model: "gpt-6.3-astra", usedToday: 4, limit: null });
    expect(memberPolicy).toMatchObject({ model: "gpt-6.2-sol", usedToday: 4, limit: 20 });
  });

  it("rejects a member attempt to persist Astra before any database write", async () => {
    const client = { query: vi.fn() };

    await expect(updateAiSettings(
      client as unknown as Pool,
      memberSession,
      memberSession.tripId,
      { ownerDefaultModel: "gpt-6.3-astra" },
    )).rejects.toThrow("Only the owner can change AI settings.");

    expect(client.query).not.toHaveBeenCalled();
  });

  it("rejects the free slot as a trip default even from an internal untyped caller", async () => {
    const client = { query: vi.fn() };
    await expect(updateAiSettings(client as unknown as Pool, { ...memberSession, role: "owner" }, memberSession.tripId,
      { ownerDefaultModel: GUEST_FREE_MODEL } as unknown as Parameters<typeof updateAiSettings>[3]))
      .rejects.toThrow("Free AI is a per-request choice");
    expect(client.query).not.toHaveBeenCalled();
  });

  it("returns a typed denial when a serialized member check reaches the hard limit", async () => {
    const client = policyClient(20);

    await expect(getAiPolicy(
      client as unknown as Pool,
      memberSession,
      undefined,
      { serializeMemberQuota: true },
    )).rejects.toMatchObject({
      reasonCode: "daily_limit_reached",
      model: "gpt-6.2-sol",
    });
  });
});

describe("AI policy with the requester's own keys", () => {
  it("keeps a sponsored trip free when the member makes no explicit model choice", async () => {
    const policy = await getAiPolicy(policyClient(3, "claude-haiku-5-5", { ownProviders: ["anthropic"] }) as unknown as Pool, memberSession);
    expect(policy).toMatchObject({ model: "gpt-6.2-sol", limit: 20, credentialSource: "operator" });
  });

  it("uses the member's own key, without the trip cap, for an explicitly chosen model of that provider", async () => {
    const policy = await getAiPolicy(policyClient(30, "claude-haiku-5-5", { ownProviders: ["anthropic"] }) as unknown as Pool,
      memberSession, "claude-sonnet-5-5", { serializeMemberQuota: true });
    expect(policy).toMatchObject({ model: "claude-sonnet-5-5", usedToday: 30, limit: null, credentialSource: "own" });
  });

  it("rejects an explicit model whose provider the member holds no key for instead of substituting one", async () => {
    await expect(getAiPolicy(policyClient(3, "claude-haiku-5-5", { ownProviders: ["anthropic"] }) as unknown as Pool,
      memberSession, "gpt-6.3-astra")).rejects.toMatchObject({ reasonCode: "ai_key_required", model: "gpt-6.3-astra" });
  });

  it("lets a key holder plan in an unsponsored trip and asks everyone else for a key", async () => {
    const own = await getAiPolicy(policyClient(0, "gpt-6.2-sol", { ownProviders: ["google"], sponsored: false }) as unknown as Pool, memberSession);
    expect(own).toMatchObject({ model: "gemini-4-hydrogen", limit: null, credentialSource: "own" });
    const sameProviderDefault = await getAiPolicy(policyClient(0, "gemini-4-carbon", { ownProviders: ["google"], sponsored: false }) as unknown as Pool, memberSession);
    expect(sameProviderDefault).toMatchObject({ model: "gemini-4-carbon", credentialSource: "own" });
    await expect(getAiPolicy(policyClient(0, "gpt-6.2-sol", { sponsored: false }) as unknown as Pool, memberSession))
      .rejects.toMatchObject({ reasonCode: "ai_key_required" });
  });

  it("still honors an owner's decision to turn AI off for the trip", async () => {
    await expect(getAiPolicy(policyClient(0, "gpt-6.2-sol", { ownProviders: ["openai"], enabled: false }) as unknown as Pool,
      memberSession, "gpt-6.2-sol")).rejects.toMatchObject({ reasonCode: "ai_disabled" });
  });
});

describe("AI policy with a trip owner's shared keys (JOB-063)", () => {
  it("runs the trip's one model on the sponsor's key, within the trip's daily limit", async () => {
    const policy = await getAiPolicy(policyClient(3, "claude-sonnet-5-5", { sharedProviders: ["anthropic"], sponsored: false }) as unknown as Pool,
      memberSession);
    expect(policy).toMatchObject({ model: "claude-sonnet-5-5", credentialSource: "shared", usedToday: 3, limit: 20,
      sponsor: { memberId: "20000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000001" } });
  });

  it("falls back to the sponsor's provider default when the trip model's provider has no shared key", async () => {
    const policy = await getAiPolicy(policyClient(0, "gpt-6.2-sol", { sharedProviders: ["google"], sponsored: false }) as unknown as Pool, memberSession);
    expect(policy).toMatchObject({ model: "gemini-4-hydrogen", credentialSource: "shared" });
  });

  it("prefers the member's own key, and is used before operator sponsorship", async () => {
    const own = await getAiPolicy(policyClient(0, "gpt-6.2-sol", { ownProviders: ["openai"], sharedProviders: ["anthropic"], sponsored: false }) as unknown as Pool, memberSession);
    expect(own.credentialSource).toBe("own");
    const shared = await getAiPolicy(policyClient(0, "gpt-6.2-sol", { sharedProviders: ["anthropic"], sponsored: true }) as unknown as Pool, memberSession);
    expect(shared).toMatchObject({ credentialSource: "shared", model: "claude-sonnet-5-5" });
  });

  it("stops at the daily limit and respects AI being off", async () => {
    await expect(getAiPolicy(policyClient(20, "gpt-6.2-sol", { sharedProviders: ["openai"], sponsored: false }) as unknown as Pool, memberSession))
      .rejects.toMatchObject({ reasonCode: "daily_limit_reached" });
    await expect(getAiPolicy(policyClient(0, "gpt-6.2-sol", { sharedProviders: ["openai"], sponsored: false, enabled: false }) as unknown as Pool, memberSession))
      .rejects.toMatchObject({ reasonCode: "ai_disabled" });
  });

  it("serializes the shared quota check like the member quota", async () => {
    const client = policyClient(0, "gpt-6.2-sol", { sharedProviders: ["openai"], sponsored: false });
    await getAiPolicy(client as unknown as Pool, memberSession, undefined, { serializeMemberQuota: true });
    const statements = client.query.mock.calls.map(([sql]) => String(sql));
    const lock = statements.findIndex((sql) => sql.includes("pg_advisory_xact_lock"));
    const usage = statements.findIndex((sql) => sql.includes("FROM ai_requests"));
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(usage);
  });
});

describe("free AI funding for every account (JOB-086)", () => {
  const enableFree = () => {
    vi.stubEnv("FREE_AI_ENABLED", "true");
    vi.stubEnv("FREE_AI_PER_USER_DAILY", "10");
    vi.stubEnv("FREE_AI_HOURLY", "60");
    vi.stubEnv("FREE_AI_DAILY", "500");
  };

  it.each(["owner", "editor", "viewer"] as const)("lets a signed-in %s explicitly choose free even with paid keys", async (role) => {
    enableFree();
    const client = policyClient(25, "gpt-6.3-astra", { ownProviders: ["openai"], sharedProviders: ["anthropic"], sponsored: true });
    const result = await getAiPolicy(client as unknown as Pool, { ...memberSession, role }, GUEST_FREE_MODEL,
      { serializeMemberQuota: true });
    expect(result).toEqual({ enabled: true, model: GUEST_FREE_MODEL, credentialSource: "free", usedToday: 0, limit: 10 });
    const queries = client.query.mock.calls.map(([sql]) => String(sql));
    expect(queries.some((sql) => /FROM user_ai_credentials|FROM trip_ai_key_grants|FROM oidc_identities/.test(sql))).toBe(false);
    expect(queries.findIndex((sql) => sql.includes("pg_advisory_xact_lock")))
      .toBeLessThan(queries.findIndex((sql) => sql.includes("FROM ai_requests")));
  });

  it.each(["https://accounts.google.com", "urn:stardust:guest"])("defaults an unfunded %s account to free", async (issuer) => {
    enableFree();
    const result = await getAiPolicy(policyClient(0, "gpt-6.2-sol", { sponsored: false }) as unknown as Pool,
      { ...memberSession, issuer });
    expect(result).toMatchObject({ model: GUEST_FREE_MODEL, credentialSource: "free", limit: 10 });
  });

  it("keeps default own/shared/operator funding and never spends a paid key after a free limit", async () => {
    enableFree();
    for (const [source, options] of [
      ["own", { ownProviders: ["openai"], sponsored: false }],
      ["shared", { sharedProviders: ["openai"], sponsored: false }],
      ["operator", { sponsored: true }],
    ] as const) {
      const client = policyClient(0, "gpt-6.2-sol", { ...options, freeUsage: { mine: 10, hour: 10, day: 10 } });
      expect((await getAiPolicy(client as unknown as Pool, memberSession)).credentialSource).toBe(source);
      await expect(getAiPolicy(client as unknown as Pool, memberSession, GUEST_FREE_MODEL))
        .rejects.toMatchObject({ reasonCode: "daily_limit_reached", model: GUEST_FREE_MODEL });
    }
  });

  it("never changes an explicit unsupported paid choice into free or another paid provider", async () => {
    enableFree();
    for (const options of [{ sponsored: false }, { sponsored: false, sharedProviders: ["openai"] }, { sponsored: true }]) {
      await expect(getAiPolicy(policyClient(0, "gpt-6.2-sol", options) as unknown as Pool,
        memberSession, "claude-opus-5-5")).rejects.toMatchObject({ reasonCode: "ai_key_required", model: "claude-opus-5-5" });
    }
  });

  it("rejects explicit free while disabled even if operator funding and own keys exist", async () => {
    await expect(getAiPolicy(policyClient(0, "gpt-6.2-sol", { sponsored: true, ownProviders: ["openai"] }) as unknown as Pool,
      { ...memberSession, role: "owner" }, GUEST_FREE_MODEL)).rejects.toMatchObject({ reasonCode: "ai_key_required", model: GUEST_FREE_MODEL });
    enableFree();
    await expect(getAiPolicy(policyClient(0, "gpt-6.2-sol", { enabled: false, sponsored: true }) as unknown as Pool,
      memberSession, GUEST_FREE_MODEL)).rejects.toMatchObject({ reasonCode: "ai_disabled", model: GUEST_FREE_MODEL });
    await expect(getAiPolicy(policyClient(0, "gpt-6.2-sol", { enabled: false, sponsored: false }) as unknown as Pool,
      memberSession)).rejects.toMatchObject({ reasonCode: "ai_disabled" });
  });

  it.each([{ mine: 10, hour: 10, day: 10 }, { mine: 0, hour: 60, day: 60 }, { mine: 0, hour: 0, day: 500 }])(
    "enforces free account and instance caps: %o", async (freeUsage) => {
      enableFree();
      await expect(getAiPolicy(policyClient(0, "gpt-6.2-sol", { freeUsage }) as unknown as Pool,
        memberSession, GUEST_FREE_MODEL)).rejects.toMatchObject({ reasonCode: "daily_limit_reached", model: GUEST_FREE_MODEL });
    },
  );

  it("counts free requests across trips but excludes them from the trip's paid allowance", async () => {
    enableFree();
    const client = policyClient(0);
    await getAiPolicy(client as unknown as Pool, memberSession, GUEST_FREE_MODEL);
    const freeCount = client.query.mock.calls.find(([sql]) => String(sql).includes("AS mine"));
    expect(freeCount?.[1]).toEqual([memberSession.userId]);
    expect(String(freeCount?.[0])).not.toContain("trip_id =");
    await getAiPolicy(client as unknown as Pool, memberSession);
    const paidCount = client.query.mock.calls.find(([sql]) => String(sql).includes("count(*)::text"));
    expect(String(paidCount?.[0])).toContain("NOT IN ('own', 'free')");
  });
});
