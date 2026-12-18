"use client";

import { Sparkles, type LucideIcon } from "lucide-react";
import Image from "next/image";
import type { ReactNode } from "react";

import { uiRefreshMessages, type UiRefreshCopy } from "@/lib/app/ui-refresh-i18n";
import { formatMessage, type Locale } from "@/lib/i18n";

type NavItem<T extends string> = { id: T; label: string; icon: LucideIcon };

/** Same identity, selector and navigation geometry in both workspaces. */
export function WorkspaceSidebar<T extends string>({ name, items, section, navigate, locale, picker, footer }: {
  name: string; items: Array<NavItem<T>>; section: string; navigate: (id: T) => void;
  locale: Locale; picker: ReactNode; footer?: ReactNode;
}) {
  return <aside className="sidebar">
    <div className="brand-lockup">
      <div className="stand-mark"><Image src="/stardust-mark.png" alt="" width={42} height={42} priority /></div>
      <div><p className="brand-name">{name}</p><p className="brand-subtitle">STARDUST ITINERARY</p></div>
    </div>
    {picker}
    <nav className="side-nav" aria-label={uiRefreshMessages(locale).navLabel}>
      {items.map(({id,label,icon:Icon}) => {
        const active = section === id || (section === "activity" && id === "settings");
        return <button type="button" data-feedback-action="navigate" key={id} aria-current={active ? "page" : undefined}
          className={active ? "nav-item is-active" : "nav-item"} onClick={() => navigate(id)}>
          <Icon size={19} /><span>{label}</span>
        </button>;
      })}
    </nav>
    {footer}
  </aside>;
}

function shortLabel(id: string, fallback: string, copy: UiRefreshCopy): string {
  switch (id) {
    case "today": return copy.navToday;
    case "itinerary": return copy.navItinerary;
    case "expenses": return copy.navExpenses;
    case "ai": return copy.navAi;
    case "requests": return copy.navRequests;
    case "settings": return copy.navSettings;
    default: return fallback;
  }
}

/** Phone-only bottom bar for the new layout: short labels, no horizontal scrolling, approvals as a badge. */
export function NewBottomNavView<T extends string>({ items, section, navigate, pendingCount, locale }: {
  items: Array<NavItem<T>>; section: string; navigate: (id: T) => void; pendingCount: number; locale: Locale;
}) {
  const copy = uiRefreshMessages(locale);
  return <nav className="new-bottom-nav" aria-label={copy.navLabel} data-count={items.length}>
    {items.map(({ id, label, icon: Icon }) => {
      const active = section === id || (section === "activity" && id === "settings");
      const waiting = id === "requests" && pendingCount > 0;
      return <button type="button" data-feedback-action="navigate" key={id}
        className={active ? "new-bottom-item is-active" : "new-bottom-item"} aria-current={active ? "page" : undefined}
        aria-label={waiting ? formatMessage(copy.navRequestsWaiting, { count: pendingCount }) : undefined}
        onClick={() => navigate(id)}>
        <span className="new-bottom-icon">
          <Icon size={22} aria-hidden="true" />
          {waiting ? <span className="new-bottom-badge" aria-hidden="true">{pendingCount > 99 ? "99+" : pendingCount}</span> : null}
        </span>
        <span className="new-bottom-label">{shortLabel(id, label, copy)}</span>
      </button>;
    })}
  </nav>;
}

export function NewBottomNav<T extends string>(props: Parameters<typeof NewBottomNavView<T>>[0]) {
  return <NewBottomNavView {...props} />;
}

export function QuickAiButtonView({ label, open }: { label: string; open: () => void }) {
  return <button type="button" className="new-quick-add" data-quick-add="ai" aria-haspopup="dialog"
    data-feedback-action="dialog_open" onClick={open}>
    <Sparkles size={20} aria-hidden="true" />
    <span>{label}</span>
  </button>;
}

/** Phone shortcut to the quick AI composer (D-082). Absent when the trip's owners turned AI off. */
export function QuickAiButton({ section, available, label, open }: {
  section: string; available: boolean; label: string; open: () => void;
}) {
  if (!available || !["today", "itinerary", "expenses"].includes(section)) return null;
  return <QuickAiButtonView label={label} open={open} />;
}
