"use client";

import { useEffect, useRef, useState } from "react";
import { EyeOff, RefreshCw } from "lucide-react";
import { aiInstructionsMessages } from "@/lib/ai/instructions-i18n";
import { assistantMessages } from "@/lib/workspace/assistant-i18n";
import { plannerMessages } from "@/lib/workspace/planner-i18n";
import type { HomeSetting } from "@/lib/workspace/home";
import { PlannerAssistant } from "./assistant";
import { HomeCard, HomeEditor, PlannerBar, PlannerChrome, PlannerSettings, type PlannerProfile, type Section } from "./planner-shell";
import { WorkspaceGoogle } from "@/components/workspace-google";
import { eventEditorFailureMessage, eventEditorMessages } from "@/lib/app/event-editor-i18n";
import { canonicalTripTimeZone } from "@/lib/app/trip-time-zone";
import { isoToWallTime } from "@/lib/app/zoned-event-time";
import { withStableSession } from "@/lib/auth/client-session";
import { getMessages, type Locale } from "@/lib/i18n";
import type { PersonalDraft, WorkspaceData, WorkspaceEvent, WorkspaceInvitation } from "@/lib/workspace/types";
import { plannerDate, plannerRange, sourceKey, validDay, views, type PlannerView } from "@/lib/workspace/ui-calendar";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";
import { PersonalEditor } from "./editor";
import { PlannerDialog, PersonalDetail } from "./panel";
import { CalendarStrip, navigateDate, PlannerNext, Schedule, Trips } from "./schedule";
import { InviteInbox, type SharingCommand } from "./sharing";

type Props = { locale: Locale; pilot: boolean; profile?: PlannerProfile; onTrip: (tripId: string, date?: string) => Promise<void> };
type Cursor = { date: string; view: PlannerView; today: string; zone: string; invite?: string };
type Panel = { kind: "create"; day: string } | { kind: "edit"; event: WorkspaceEvent }
  | { kind: "detail"; id: string; share?: boolean } | { kind: "home"; setting:HomeSetting } | { kind: "assistant" };
type Command = SharingCommand | ({ action:"home" } & HomeSetting) | { action: "create"; event: PersonalDraft }
  | { action: "update"; id: string; revision: number; event: PersonalDraft }
  | { action: "delete"; id: string; revision: number }
  | { action: "respond"; invitationId: string; status: "accepted" | "declined"; token?: string }
  | { action: "hide"; id: string; hidden: boolean };
const empty: WorkspaceData = { pilot: false, events: [], hidden: [], trips: [], invitations: [] };
const endpoint = "/api/workspace";

function initialCursor(): Cursor {
  const url = new URL(window.location.href);
  const zone = canonicalTripTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? "UTC";
  const today = isoToWallTime(new Date().toISOString(), zone).slice(0,10);
  const date = url.searchParams.get("date");
  const view = views.find(v => v === url.searchParams.get("view")) ?? "day";
  const token = url.searchParams.get("invite");
  if (token !== null) {
    url.searchParams.delete("invite");
    history.replaceState(history.state, "", url);
  }
  return { today, zone, date: validDay(date) ? date : today, view,
    invite: token && /^[\w-]{43}$/u.test(token) ? token : undefined };
}

export function Workspace(props: Props) {
  const [first, setFirst] = useState<Cursor | null>(null);
  useEffect(() => {
    // Resolve browser date/zone only after hydration. Capture the email-bound invite once.
    let live = true;
    queueMicrotask(() => { if (live) setFirst(initialCursor()); });
    function leave(event: PageTransitionEvent) {
      if (event.persisted) setFirst(null);
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) setFirst(initialCursor());
    }
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", restore);
    return () => {
      live = false;
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  return first ? <Planner {...props} first={first}/> : <p role="status">{getMessages(props.locale).loadingPendingEvent}</p>;
}

function Planner({ locale, pilot, profile, onTrip, first }: Props & { first: Cursor }) {
  const copy = workspaceMessages(locale);
  const text = getMessages(locale);
  const [cursor, setCursor] = useState(first);
  const { date, zone, today, view, invite } = cursor;
  const [panel, setPanel] = useState<Panel | null>(null);
  const [saving, setBusy] = useState(false);
  const busy = saving || !!profile?.signingOutOrSwitching;
  const [tab, setTab] = useState<"settings" | "ai" | "trips" | null>(null);
  const section:Section = tab ?? (view==="week" || view==="agenda" ? "itinerary" : "today");
  const dirty = useRef(false);
  const leave = () => !dirty.current || window.confirm(aiInstructionsMessages(locale).leaveConfirm);
  const homeCopy = plannerMessages(locale);
  const [error, setError] = useState("");
  const [refreshId, setRefreshId] = useState(0);
  const [accessLost, setAccessLost] = useState(false);
  const [resuming, setResuming] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{ query: string; version: number; data: WorkspaceData & {home?:HomeSetting}; failed: boolean } | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const query = new URLSearchParams({ ...plannerRange(date, view), zone, ...(invite ? { invite } : {}) }).toString();
  const current = result?.query === query ? result : null;
  const agenda = current?.data ?? empty;
  const canCreate = pilot && agenda.pilot;
  const home = current?.data.home;
  const editHome = () => { if (home) {setError(""); setPanel({kind:"home",setting:home});} };
  const detail = panel?.kind === "detail" ? agenda.events.find(e => e.source === "personal" && e.id === panel.id) : undefined;
  const refresh = () => setRefreshId(v => v + 1);
  const close = () => { setPanel(null); setError(""); };

  useEffect(() => {
    const controller = new AbortController();
    void withStableSession(() => fetch(endpoint + "?" + query, {
      signal: controller.signal, cache: "no-store", referrerPolicy: "no-referrer",
    }))
      .then(async response => {
        // After declining the last event an invited non-pilot no longer has access.
        if ([401, 403].includes(response.status)) {
          if (!controller.signal.aborted) {
            setPanel(null);
            setAccessLost(true);
          }
          return empty;
        }
        if (!response.ok) throw new Error();
        return await response.json() as WorkspaceData;
      }).then(data => {
        if (controller.signal.aborted) return;
        if (data.pilot !== pilot) setAccessLost(true);
        // An invitation might be revoked or downgraded while the editor is open.
        setPanel(previous => {
          if (previous?.kind !== "edit") return previous;
          const current = data.events.find(e => e.source === "personal" && e.id === previous.event.id);
          return current && current.role === previous.event.role ? previous : null;
        });
        setResult({ query, version: refreshId, data, failed: false });
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ query, version: refreshId, data: empty, failed: true });
      }).finally(() => { if (!controller.signal.aborted) setResuming(false); });
    return () => controller.abort();
  }, [query, refreshId, pilot]);

  useEffect(() => {
    // Hide prior personal data on resume until a fresh, authenticated response.
    function visibility() {
      if (document.visibilityState === "visible") {
        setResuming(true);
        resume();
      }
    }
    function resume() {
      if (document.visibilityState === "hidden") return;
      const today = isoToWallTime(new Date().toISOString(), zone).slice(0,10);
      setCursor(previous => previous.today === today ? previous : { ...previous, today });
      setRefreshId(v => v + 1);
    }
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", visibility);
    const timer = setInterval(resume, 60_000);
    return () => {
      pending.current?.abort();
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", visibility);
      clearInterval(timer);
    };
  }, [zone]);

  function select(day: string, nextView = view, clearInvite = false) {
    const url = new URL(window.location.href);
    url.searchParams.set("date", day);
    url.searchParams.set("view", nextView);
    history.replaceState(history.state, "", url);
    setCursor(previous => ({ ...previous, date: day, view: nextView, invite: clearInvite ? undefined : previous.invite }));
    setError("");
  }

  async function change(command: Command) {
    if (busy || pending.current) return null;
    const controller = pending.current = new AbortController();
    setBusy(true);
    setError("");
    try {
      const response = await withStableSession(() => fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command), signal: controller.signal,
      }));
      if (!response.ok) throw response;
      const result = await response.json() as { id: string; url?: string };
      if (controller.signal.aborted) return null;
      refresh();
      return result;
    } catch (failure) {
      if (controller.signal.aborted) return null;
      if (failure instanceof Response && [401,403,404].includes(failure.status)) refresh();
      setError(eventEditorFailureMessage(failure, eventEditorMessages(locale)));
      return null;
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function save(event: PersonalDraft, share: boolean) {
    const saved = await change(panel?.kind === "edit"
      ? { action: "update", id: panel.event.id, revision: panel.event.revision, event }
      : { action: "create", event });
    if (!saved) return;
    select(event.date ?? isoToWallTime(event.startsAt, zone).slice(0,10));
    setPanel(share ? { kind: "detail", id: saved.id, share: true } : null);
  }

  async function respond(item: WorkspaceInvitation, status: "accepted" | "declined") {
    if (await change({ action: "respond", invitationId: item.id, status, token: item.matched ? invite : undefined })) {
      select(status === "accepted" ? item.date : date, "day", item.matched);
    }
  }
  async function trip(tripId: string, tripDate?: string) {
    if (busy || !leave()) return;
    setBusy(true);
    setError("");
    try { await onTrip(tripId, tripDate); close(); }
    catch { setError(copy.loadFailed); }
    finally { setBusy(false); }
  }
  async function finish(action: Command) {
    if (await change(action)) close();
  }

  function navigate(id: Section) {
    if (busy || (id!==section && !leave())) return;
    close();
    dirty.current = false;
    if (id==="today" || id==="itinerary") {
      setTab(null);
      select(id==="today" && section==="today" ? today : date,id==="today"?"day":"week");
    } else setTab(id);
    window.scrollTo(0,0);
  }
  const onApplied = (day?:string) => {
    if (day && validDay(day)) {
      close();
      dirty.current=false;
      setTab(null);
      select(day,"day");
      window.scrollTo(0,0);
    }
    refresh();
  };
  const open = (event: WorkspaceEvent, share=false) => {
    if (event.tripId) { void trip(event.tripId, event.tripDate); return; }
    setError(""); setPanel({kind:"detail",id:event.id,share});
  };
  const navigation = { date, view, today, locale, events: agenda.events, select };
  const trips = <Trips locale={locale} today={today} trips={agenda.trips} busy={busy} onTrip={trip}/>;
  const add = (day: string) => { setError(""); setPanel({ kind: "create", day }); };
  const panelTitle = panel?.kind === "home" ? homeCopy.address : panel?.kind === "assistant" ? assistantMessages(locale).ask
    : panel?.kind === "edit" ? text.editEvent
    : panel?.kind === "detail" ? (detail?.title ?? copy.share) : text.addPlanItem;

  if (accessLost) return <div className="wp-root">
    <h1>{pilot ? copy.home : copy.sharedWithMe}</h1>
    <p>{pilot ? eventEditorMessages(locale).signedOut : text.noEvents}</p>
    <button type="button" className="ghost-button" onClick={() => window.location.reload()}>{text.refreshCalendar}</button>
  </div>;
  const assistant = (mode:"quick"|"tab") => profile && <PlannerAssistant locale={locale} mode={mode} dialog={panel?.kind==="assistant"}
    date={date} zone={zone} currentTripId={profile.currentTripId} onApplied={onApplied}
    onHistory={()=>navigate("ai")} instructionsDirtyChanged={value=>{dirty.current=value;}}/>;
  const body = <>
    {!profile && <div className="wp-heading"><h1>{copy.sharedWithMe}</h1></div>}
    {error && !panel && <p className="wp-error" role="alert">{error}</p>}
    {current?.failed && <p className="wp-error" role="alert">{copy.loadFailed}
      <button className="ghost-button" type="button" onClick={refresh}><RefreshCw size={16}/>{text.refreshCalendar}</button>
    </p>}
    {invite && current && !current.failed && !agenda.invitations.some(item => item.matched)
      && <p className="wp-error" role="alert">{copy.expiredLink}</p>}
    {tab==="ai" && assistant("tab")}
    {tab==="settings" && profile && <PlannerSettings locale={locale} profile={profile} busy={busy}
      home={home} trip={trip} edit={editHome}>
      <div className="settings-card">{trips}</div>
    </PlannerSettings>}
    {tab==="trips" && <section className="page-panel"><div className="settings-card">{trips}</div></section>}
    {!tab && <>
    <InviteInbox locale={locale} invitations={agenda.invitations} busy={busy} respond={respond} />
    {profile && <PlannerBar {...navigation}>
      <WorkspaceGoogle locale={locale} date={date} zone={zone} onImported={onApplied}/>
    </PlannerBar>}
    <div className={profile?"dashboard-grid":"wp-board"}>
      <section className={"primary-column wp-primary"+(section==="today"?" overview-swipe-surface":"")} onTouchStart={e => {
        touch.current = e.touches.length === 1 && !(e.target as Element).closest("input,select,dialog,.new-day-strip")
          ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
      }} onTouchEnd={e => {
        const start = touch.current;
        touch.current = null;
        if (!start || busy || e.touches.length) return;
        const delta = start.x - e.changedTouches[0].clientX;
        if (Math.abs(delta) >= 65 && Math.abs(delta) > Math.abs(start.y - e.changedTouches[0].clientY) * 1.7) {
          select(navigateDate(date, view, delta > 0 ? 1 : -1));
        }
      }}>
        <CalendarStrip {...navigation} compact={!!profile}/>
        {!current && <p role="status">{text.loadingPendingEvent}</p>}
        {home && view==="day" && <HomeCard locale={locale} home={home} edit={editHome}/>}
        {profile && view==="day" && current && !current.failed && <PlannerNext {...navigation} busy={busy} open={open}/>}
        {current && !current.failed && <Schedule {...navigation} busy={busy} add={canCreate ? add : undefined}
          open={open} edit={event=>{setError(""); setPanel({kind:"edit",event});}}/>}
        {agenda.hidden.length > 0 && <details className="wp-hidden">
          <summary><EyeOff size={16}/>{copy.hidden} · {agenda.hidden.length}</summary>
          {agenda.hidden.map(event => <div key={sourceKey(event)}>
            <span><strong>{event.title}</strong> · {plannerDate(event.date, locale, {dateStyle:"medium"})}</span>
            <button type="button" disabled={busy} className="ghost-button" onClick={async () => {
              if (await change({action:"hide", id:event.id, hidden:false})) select(event.date);
            }}>{copy.unhide}</button>
          </div>)}
        </details>}
      </section>
      {profile && <aside className="utility-column">
        {panel?.kind!=="assistant" && assistant("quick")}
      </aside>}
    </div>
    </>}
    {panel && <PlannerDialog key={panel.kind} locale={locale} title={panelTitle} busy={busy} close={close} error={error}>
      {panel.kind === "home" && <HomeEditor locale={locale} home={panel.setting} busy={busy}
        save={address=>void finish({action:"home",address,revision:panel.setting.revision})}/>}
      {panel.kind === "assistant" && assistant("quick")}
      {(panel.kind === "create" || panel.kind === "edit") && <PersonalEditor locale={locale}
        event={panel.kind === "edit" ? panel.event : undefined} day={panel.kind === "create" ? panel.day : date}
        zone={zone} busy={busy} onSave={save} />}
      {panel.kind === "detail" && (detail ? <PersonalDetail locale={locale} event={detail} busy={busy} focusShare={!!panel.share}
        change={change} edit={() => setPanel({kind:"edit", event:detail})}
        remove={() => void finish({action:"delete",id:detail.id,revision:detail.revision})}
        hide={() => void finish({action:"hide",id:detail.id,hidden:true})}
        decline={() => detail.invitationId && void finish({action:"respond",invitationId:detail.invitationId,status:"declined"})} />
        : <p role="status">{current?.version === refreshId ? copy.loadFailed : text.loadingPendingEvent}</p>)}
    </PlannerDialog>}
  </>;
  return profile ? <PlannerChrome locale={locale} profile={profile} section={section} trips={agenda.trips}
    invitations={agenda.invitations.length} trip={trip} busy={busy} navigate={navigate} resuming={resuming}
    quick={()=>{setError(""); setPanel({kind:"assistant"});}}>{body}</PlannerChrome>
    : <div className="wp-root" data-resuming={resuming}>{body}</div>;
}
