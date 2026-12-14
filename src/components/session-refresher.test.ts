import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { effect, refresh } = vi.hoisted(() => ({ effect: vi.fn(), refresh: vi.fn(async () => {}) }));
vi.mock("react", () => ({ useEffect: effect }));
vi.mock("@/lib/auth/client-session", () => ({ refreshSessionForActivity: refresh }));
import { SessionRefresher } from "@/components/session-refresher";

describe("foreground session renewal", () => {
  let page: EventTarget & { visibilityState: string };
  let browser: EventTarget;
  let cleanup: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
    effect.mockClear(); refresh.mockClear();
    page = Object.assign(new EventTarget(), { visibilityState: "visible" });
    browser = Object.assign(new EventTarget(), { setTimeout, clearTimeout, location: { pathname: "/en" } });
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", browser);
  });
  afterEach(() => { cleanup?.(); cleanup = undefined; vi.unstubAllGlobals(); vi.useRealTimers(); });
  function mount() {
    SessionRefresher();
    cleanup = effect.mock.calls[0][0]();
  }

  it("never rotates credentials under a native OAuth consent form", async () => {
    Object.assign(browser, { location: { pathname: "/oauth/consent" } });
    mount();
    browser.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes once on a visible visit, not periodically while idle", async () => {
    mount();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refresh).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3 * 24 * 3_600_000);
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("does not renew hidden tabs, including focus/pointer/key/scroll events", async () => {
    page.visibilityState = "hidden";
    mount();
    await vi.advanceTimersByTimeAsync(1_000);
    for (const type of ["focus", "pointerdown", "keydown", "scroll"]) browser.dispatchEvent(new Event(type));
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(refresh).not.toHaveBeenCalled();
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("renews foreground input after the throttle gap, including mobile scrolling", async () => {
    mount();
    await vi.advanceTimersByTimeAsync(1_000);
    browser.dispatchEvent(new Event("pointerdown"));
    expect(refresh).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    browser.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(2);
    cleanup?.(); cleanup = undefined;
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    browser.dispatchEvent(new Event("keydown"));
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
