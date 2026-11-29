import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionUnavailableError } from "@/lib/auth/errors";
import { AppConflictError } from "@/lib/app/repository";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), origin: vi.fn(), get: vi.fn(), save: vi.fn() }));
const session = { tripId: "synthetic-trip", userId: "synthetic-account", memberId: "synthetic-member" };
vi.mock("@/lib/auth/config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/auth/web", () => ({ requireAuthenticatedSession: mocks.auth, requireSameOrigin: mocks.origin }));
vi.mock("@/lib/db/pool", () => ({ getPool: () => ({}) }));
vi.mock("@/lib/ai/model-preferences", async (original) => ({
  ...await original<typeof import("@/lib/ai/model-preferences")>(), getAiModelPreferences: mocks.get, saveAiModelPreferences: mocks.save,
}));
import { GET, PATCH } from "./route";
const context = { params: Promise.resolve({ tripId: "synthetic-trip" }) };
const request = (body?: unknown) => new NextRequest("https://stardust.test/api/trips/synthetic-trip/ai/model-preferences",
  body ? { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});

describe("account model preferences API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue(session);
    mocks.get.mockResolvedValue({ showFreeModels: false, lastModelChoice: null, usableProviders: [], revision: 0 });
    mocks.save.mockResolvedValue({ showFreeModels: true, lastModelChoice: null, usableProviders: [], revision: 1 });
  });
  it("reads only the authenticated account and disables caching", async () => {
    const response = await GET(request(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.get).toHaveBeenCalledWith({}, session, "synthetic-trip");
  });
  it("requires authentication before reading settings", async () => {
    mocks.auth.mockRejectedValue(new SessionUnavailableError("Sign in again."));
    const response = await GET(request(), context);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it("checks origin and revision on a self-only mutation", async () => {
    const response = await PATCH(request({ expectedRevision: 0, showFreeModels: true }), context);
    expect(response.status).toBe(200);
    expect(mocks.origin).toHaveBeenCalledOnce();
    expect(mocks.save).toHaveBeenCalledWith({}, session, "synthetic-trip", { expectedRevision: 0, showFreeModels: true });
  });
  it("rejects account spoofing and stale saves", async () => {
    expect((await PATCH(request({ expectedRevision: 0, showFreeModels: true, userId: "other" }), context)).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockRejectedValue(new AppConflictError("Reload."));
    const stale = await PATCH(request({ expectedRevision: 0, showFreeModels: true }), context);
    expect(stale.status).toBe(409);
    expect(stale.headers.get("cache-control")).toContain("no-store");
  });
});
