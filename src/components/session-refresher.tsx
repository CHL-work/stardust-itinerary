"use client";

import { useEffect } from "react";

import { refreshSessionForActivity } from "@/lib/auth/client-session";

const ACTIVITY_REFRESH_GAP_MS = 15 * 60 * 1_000;

export function SessionRefresher() {
  useEffect(() => {
    // A pointerdown must not rotate the cookie under a native consent POST.
    if (window.location.pathname === "/oauth/consent") return;
    let refreshing = false;
    let lastRefreshAt = 0;

    async function refresh(force = false) {
      const now = Date.now();
      if (document.visibilityState !== "visible" || refreshing || (!force && now - lastRefreshAt < ACTIVITY_REFRESH_GAP_MS)) return;
      refreshing = true;
      lastRefreshAt = now;
      try {
        await refreshSessionForActivity();
      } finally {
        refreshing = false;
      }
    }

    const refreshForActivity = () => void refresh();
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const firstRefresh = window.setTimeout(() => void refresh(true), 1_000);
    // No polling timer: leaving a background tab open is not user activity.
    window.addEventListener("focus", refreshForActivity);
    window.addEventListener("pointerdown", refreshForActivity, { passive: true });
    window.addEventListener("keydown", refreshForActivity);
    window.addEventListener("scroll", refreshForActivity, { passive: true });
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearTimeout(firstRefresh);
      window.removeEventListener("focus", refreshForActivity);
      window.removeEventListener("pointerdown", refreshForActivity);
      window.removeEventListener("keydown", refreshForActivity);
      window.removeEventListener("scroll", refreshForActivity);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, []);

  return null;
}
