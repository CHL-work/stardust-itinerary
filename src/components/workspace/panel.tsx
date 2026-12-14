import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, EyeOff, MapPin, Pencil, Trash2, X } from "lucide-react";
import type { WorkspaceEvent } from "@/lib/workspace/types";
import { eventClock, plannerDate } from "@/lib/workspace/ui-calendar";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";
import { calendarImportMessages } from "@/lib/calendar/import-i18n";
import { getMessages, type Locale } from "@/lib/i18n";
import { SharePanel, type SharingCommand } from "./sharing";

export function PlannerDialog({ title, locale, busy, close, error, children }: {
  title: string; locale: Locale; busy: boolean; close: () => void; error: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog className="wp-dialog" ref={ref} aria-labelledby={id} onCancel={e => {
    e.preventDefault(); if (!busy) close();
  }}>
    <header>
      <h2 id={id}>{title}</h2>
      <button type="button" className="icon-button" aria-label={getMessages(locale).dismiss} disabled={busy} onClick={close}>
        <X size={18}/>
      </button>
    </header>
    {error && <p className="wp-error" role="alert">{error}</p>}
    {children}
  </dialog>;
}

export function PersonalDetail({ locale, event, busy, edit, remove, decline, hide, change, focusShare }: {
  locale: Locale; event: WorkspaceEvent; busy: boolean; edit: () => void;
  remove: () => void; decline: () => void; hide: () => void; focusShare: boolean;
  change: (action: SharingCommand) => Promise<{ id: string; url?: string } | null>;
}) {
  const copy = workspaceMessages(locale);
  const text = getMessages(locale);
  const clock = eventClock(event, locale);
  const [confirm, setConfirm] = useState<"delete" | "decline" | null>(null);
  const [sharing, setSharing] = useState(focusShare);
  return <div className="wp-details">
    <div>
      <strong>{plannerDate(event.date, locale, {dateStyle:"long"})}
        {event.date !== event.lastDate && " – " + plannerDate(event.lastDate, locale, {dateStyle:"long"})}</strong>
      <p>{clock ? [clock.start, clock.end].filter(Boolean).join(" – ") : calendarImportMessages(locale).allDay}
        {event.invitationId && " · " + (event.role === "editor" ? copy.editor : copy.viewer)}</p>
    </div>
    {event.locationName && <a href={"https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(event.locationName)}
      target="_blank" rel="noopener noreferrer"><MapPin size={17}/>{event.locationName}</a>}
    {event.notes && <p className="wp-notes">{event.notes}</p>}
    <div className="wp-actions">
      {event.role !== "viewer" && <button type="button" className="primary-button" disabled={busy} onClick={edit}>
        <Pencil size={16}/>{text.editEvent}
      </button>}
      {event.role === "owner" && <>
        <button type="button" className="ghost-button" disabled={busy} onClick={() => setSharing(!sharing)}
          aria-expanded={sharing}>{copy.share}{!!event.participants?.length && " · " + event.participants.length}</button>
        <button type="button" className="ghost-button danger-button" disabled={busy} onClick={() => setConfirm("delete")}>
          <Trash2 size={16}/>{copy.remove}
        </button>
      </>}
      {event.invitationId && <>
        <button type="button" className="ghost-button" disabled={busy} onClick={hide}><EyeOff size={17}/>{copy.hide}</button>
        <button type="button" className="ghost-button" disabled={busy} onClick={() => setConfirm("decline")}>{copy.declined}</button>
      </>}
    </div>
    {confirm && <div className="wp-confirm">
      <strong>{confirm === "delete" ? copy.confirmDelete : copy.declined}</strong>
      <div className="wp-actions">
        <button type="button" className="ghost-button" disabled={busy} onClick={() => setConfirm(null)}>{text.cancelButton}</button>
        <button type="button" className="ghost-button danger-button" disabled={busy}
          onClick={confirm === "delete" ? remove : decline}><Check size={15}/>{confirm === "delete" ? copy.remove : copy.decline}</button>
      </div>
    </div>}
    {sharing && event.role === "owner" && <SharePanel locale={locale} id={event.id} participants={event.participants ?? []}
      busy={busy} change={change} />}
  </div>;
}
