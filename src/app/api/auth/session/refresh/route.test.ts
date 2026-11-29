import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionUnavailableError } from "@/lib/auth/errors";

const mocks = vi.hoisted(() => ({ rotate: vi.fn(), clear: vi.fn(), set: vi.fn() }));
vi.mock("@/lib/auth/config", () => ({ getAuthConfig: () => ({}), isAuthConfigured: () => true }));
vi.mock("@/lib/auth/repository", () => ({ rotateSession: mocks.rotate }));
vi.mock("@/lib/auth/web", () => ({
  authCookieNames: { session: "synthetic-session" }, requireSameOrigin: () => {},
  clearSessionCookie: mocks.clear, setSessionCookie: mocks.set,
}));
vi.mock("@/lib/db/pool", () => ({ getPool: () => ({}) }));
import { POST } from "@/app/api/auth/session/refresh/route";

const request = () => new NextRequest("https://example.test/api/auth/session/refresh", {
  method: "POST", headers: { cookie: "synthetic-session=synthetic-token" },
});
describe("session renewal HTTP boundary", () => {
  beforeEach(() => vi.clearAllMocks());
  it("keeps the current cookie after a temporary server failure", async () => {
    mocks.rotate.mockRejectedValue(new Error("synthetic database unavailable"));
    const response = await POST(request());
    expect(response.status).toBe(500);
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.set).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain("synthetic database");
  });
  it("clears a credential when expiry, revocation or replay has been confirmed", async () => {
    mocks.rotate.mockRejectedValue(new SessionUnavailableError());
    expect((await POST(request())).status).toBe(401);
    expect(mocks.clear).toHaveBeenCalledOnce();
  });
  it("returns the new expiry and replaces the cookie after a valid renewal", async () => {
    const grant = { expiresAt: new Date("2030-01-15T00:00:00Z") };
    mocks.rotate.mockResolvedValue(grant);
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ authenticated: true, expiresAt: "2030-01-15T00:00:00.000Z" });
    expect(mocks.set).toHaveBeenCalledWith(response, {}, grant);
    expect(mocks.clear).not.toHaveBeenCalled();
  });
});
