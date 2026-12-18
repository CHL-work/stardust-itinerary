import { useLayoutEffect, useRef } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { DayAccordion } from "@/components/current-day-groups";
import { DayStripView, OverviewDayStrip, revealItineraryDay } from "@/components/new-ui/trip-overview-bar";
import { PlannerTimeline, eventCount } from "./timeline";
import { countLabel, getMessages, type Locale } from "@/lib/i18n";
import type { WorkspaceData, WorkspaceEvent } from "@/lib/workspace/types";
import {
  dayEvents, dayList, plannerDate, shiftDay, shiftMonth, sourceKey, tripPriority, validDay, views, weekStart, type PlannerView,
} from "@/lib/workspace/ui-calendar";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";

export { PlannerNext } from "./timeline";

type PageProps = {
  date: string; today: string; view: PlannerView; locale: Locale;
  events: WorkspaceEvent[]; select: (date: string, view?: PlannerView) => void;
};

export function navigateDate(date: string, view: PlannerView, by: 1 | -1) {
  return view === "month" ? shiftMonth(date, by) : shiftDay(date, by * (view === "day" ? 1 : view === "week" ? 7 : 14));
}

export function CalendarStrip({ date, today, view, locale, events, select, compact = false }: PageProps & {compact?: boolean}) {
  const text = getMessages(locale);
  const copy = workspaceMessages(locale);
  const month = view === "month";
  const start = weekStart(month ? date.slice(0,8) + "01" : date);
  const days = dayList(start, month ? 42 : 7);
  const fullMonth = month && days[35]?.slice(0,7) !== date.slice(0,7) ? days.slice(0,35) : days;
  const heading = <div className="overview-day-header" aria-live="polite">
    <div>
      {date === today && <p className="eyebrow">{text.currentDay}</p>}
      <h2>{plannerDate(date,locale,{dateStyle:"full"})}</h2>
      <small>{eventCount(dayEvents(events,date),locale)}</small>
    </div>
  </div>;
  if (compact && view === "day") return <>
    <OverviewDayStrip days={days.map(date=>({date}))} selectedDate={date} todayDate={today} locale={locale} select={select}/>
    {heading}
  </>;
  if (compact && !month) return null;
  return <><section className="wp-calendar">
    {!compact && <div className="wp-nav">
      <div className="wp-date-nav">
        <button type="button" aria-label={copy.previous} onClick={() => select(navigateDate(date, view, -1))}><ChevronLeft size={20}/></button>
        <label className="wp-date-pick">
          {plannerDate(date, locale, { month: "long", year: "numeric" })}
          <CalendarDays size={17}/>
          <input type="date" aria-label={copy.jump} value={date} onClick={e => e.currentTarget.showPicker?.()}
            onChange={e => { if (validDay(e.target.value)) select(e.target.value); }} />
        </label>
        <button type="button" aria-label={copy.next} onClick={() => select(navigateDate(date, view, 1))}><ChevronRight size={20}/></button>
        <button type="button" className="wp-today" onClick={() => select(today)}>{text.today}</button>
      </div>
      <div className="wp-views">
        {views.map(option => <button key={option} type="button" aria-pressed={option === view}
          onClick={() => select(date, option)}>{copy[option]}</button>)}
      </div>
    </div>}
    {(month || view === "day") && <div className={"wp-grid" + (month ? " wp-month" : "")}>
      {month && days.slice(0,7).map(day => <span aria-hidden="true" key={day}>
        {plannerDate(day, locale, { weekday: "short" })}</span>)}
      {fullMonth.map(day => {
        const items = dayEvents(events, day);
        const count = countLabel(items.length, text.eventCountOne, text.eventCountMany);
        return <button key={day} type="button"
          aria-label={plannerDate(day, locale, {dateStyle:"full"}) + " · " + count}
          aria-pressed={date === day} aria-current={today === day ? "date" : undefined}
          className={month && date.slice(0,7) !== day.slice(0,7) ? "wp-outside" : ""}
          onClick={() => select(day, month ? "month" : "day")}>
          {!month && <span className="wp-week-name">{plannerDate(day, locale, { weekday: "short" })}</span>}
          <strong>{Number(day.slice(-2))}</strong>
          <span className="wp-marks" aria-hidden="true">
            {items.slice(0,3).map(e => <i className={e.source === "trip" ? "wp-trip-dot" : e.shared ? "wp-shared-dot" : ""} key={sourceKey(e)} />)}
          </span>
        </button>;
      })}
    </div>}
  </section>
  {(month || view === "day") && heading}
  </>;
}

type ScheduleProps = PageProps & {
  busy: boolean;
  open: (event: WorkspaceEvent, share?: boolean) => void;
  add?: (date: string) => void;
  edit?: (event: WorkspaceEvent) => void;
};

function DateGroups({ date, view, today, locale, select, busy, open, add, edit, groups }: ScheduleProps & {
  groups: { day: string; items: WorkspaceEvent[] }[];
}) {
  const text = getMessages(locale);
  const week = view === "week";
  const root = useRef<HTMLDivElement>(null);
  // Unlike a trip, the planner can open an arbitrary week. Reveal its cursor,
  // not an unrelated current day. Never scroll on a background data refresh.
  useLayoutEffect(() => {
    if (!week) return;
    const selected = root.current?.querySelector<HTMLDetailsElement>(`details[data-day-date="${date}"]`);
    if (!selected) return;
    selected.open = true;
    selected.scrollIntoView({behavior:"instant",block:"start"});
  }, [date,week]);

  return <>
    {week && <DayStripView days={groups.map(g => ({date:g.day}))} variant="jump"
      selectedDate={date} todayDate={today} locale={locale} select={day=>{
        revealItineraryDay(document, day);
        // Keep Add, Calendar import and the assistant on the chosen day.
        select(day);
      }}/>}
    <div className="itinerary-days wp-date-groups" ref={root}>
      {groups.map(({day,items}) => {
        const label = eventCount(items,locale);
        const heading = <summary>
          <span className="expense-day-toggle"><ChevronRight size={18}/><span>
            <strong>{plannerDate(day,locale,{weekday:"long"})}</strong>
            <small>{plannerDate(day,locale,{dateStyle:"full"})}{day === today ? " · " + text.today : ""} · {label}</small>
          </span></span>
          <strong className="expense-day-total" data-zero={!items.length}>{items.length ? label : text.noEvents}</strong>
        </summary>;
        const body = <div className="expense-day-body">
          <PlannerTimeline items={items} day={day} locale={locale} busy={busy} open={open} edit={edit}/>
          <div className="wp-group-actions">
            <button type="button" className="mini-button" data-feedback-action="navigate" onClick={() => select(day,"day")}>
              <CalendarDays size={16}/>{workspaceMessages(locale).day}
            </button>
            {add && <button type="button" className="mini-button" data-feedback-action="event_open" disabled={busy}
              aria-label={text.addPlanItem + " · " + plannerDate(day,locale,{dateStyle:"full"})} onClick={() => add(day)}>
              <Plus size={16}/>{text.addPlanItem}
            </button>}
          </div>
        </div>;
        return week ? <DayAccordion key={day} className="itinerary-day" date={day} today={today}>
          {heading}{body}
        </DayAccordion> : <details key={day} open data-day-date={day}
          className={"expense-day itinerary-day" + (day===today ? " is-current-day" : "")}>
          {heading}{body}
        </details>;
      })}
      {groups.length === 0 && <p className="empty-state">{workspaceMessages(locale).free}</p>}
    </div>
  </>;
}

export function Schedule(props: ScheduleProps) {
  const { date, view, locale, events, select, busy, open, add, edit } = props;
  const text = getMessages(locale);
  const days = view === "week" ? dayList(weekStart(date), 7) : view === "agenda" ? dayList(date, 14) : [date];
  const grouped = view === "week" || view === "agenda";
  const groups = days.map(day => ({day, items:dayEvents(events,day)})).filter(group => view !== "agenda" || group.items.length);
  const items = events.filter(e => e.date <= days[days.length - 1] && e.lastDate >= days[0]);
  return <>
    <div className="section-heading day-section-heading">
      <div>
        <p className="eyebrow">{eventCount(items,locale)}</p>
        <h2>{view === "agenda" ? workspaceMessages(locale).agenda : text.itinerary}</h2>
      </div>
      {add && <button type="button" data-feedback-action="event_open" className="primary-button fit-button"
        disabled={busy} onClick={() => add(date)}><Plus size={16}/> {text.addPlanItem}</button>}
    </div>
    {view === "agenda" && <p className="wp-agenda-range">
      {plannerDate(date,locale,{dateStyle:"medium"})} – {plannerDate(days.at(-1)!,locale,{dateStyle:"medium"})}
    </p>}
    {grouped ? <DateGroups key={view + ":" + days[0]} {...props} groups={groups}/>
      : <PlannerTimeline day={date} items={groups[0].items} locale={locale} busy={busy} open={open} edit={edit}/>}
    <button data-feedback-action="navigate" type="button" className="full-day-button standalone-day-button"
      onClick={() => {
        if (grouped) window.scrollTo(0,0);
        select(grouped ? props.today : date,grouped ? "day" : "week");
      }}>
      {grouped ? text.today : text.allPlans} <ChevronRight size={17}/>
    </button>
  </>;
}

export function Trips({ locale, today, trips, busy, onTrip }: {
  locale: Locale; today: string; trips: WorkspaceData["trips"]; busy: boolean; onTrip: (tripId: string) => void;
}) {
  const copy = workspaceMessages(locale);
  const sorted = [...trips].sort((a,b) => tripPriority(a,today) - tripPriority(b,today)
    || (a.endsOn < today ? b.endsOn.localeCompare(a.endsOn) : a.startsOn.localeCompare(b.startsOn)));
  return <aside className="wp-trips">
    <h2>{copy.trips}</h2>
    <div className="wp-trip-list">
      {sorted.map(trip => <button key={trip.id} type="button" disabled={busy} onClick={() => onTrip(trip.id)}>
        <span><strong>{trip.name}</strong>
          <small>{plannerDate(trip.startsOn, locale, { month: "short", day: "numeric", year:"numeric" })}
            {trip.startsOn !== trip.endsOn && " – " + plannerDate(trip.endsOn, locale, { month:"short", day:"numeric",
              ...(trip.startsOn.slice(0,4) !== trip.endsOn.slice(0,4) ? {year:"numeric"} : {}) })}</small>
        </span>
        <ChevronRight size={17}/>
      </button>)}
    </div>
    <a className="ghost-button" href={"/trips/new?locale="+encodeURIComponent(locale)}><Plus size={17}/>{copy.createTrip}</a>
  </aside>;
}
