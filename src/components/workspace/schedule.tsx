import { CalendarDays, ChevronLeft, ChevronRight, LockKeyhole, MapPin, Plus, UsersRound } from "lucide-react";
import { EventTypeIcon } from "@/components/event-type-icon";
import { calendarImportMessages } from "@/lib/calendar/import-i18n";
import { countLabel, getMessages, type Locale } from "@/lib/i18n";
import type { WorkspaceData, WorkspaceEvent } from "@/lib/workspace/types";
import {
  dayEvents, dayList, eventClock, plannerDate, shiftDay, shiftMonth, sourceKey, tripPriority, validDay, views, weekStart, type PlannerView,
} from "@/lib/workspace/ui-calendar";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";

type PageProps = {
  date: string; today: string; view: PlannerView; locale: Locale;
  events: WorkspaceEvent[]; select: (date: string, view?: PlannerView) => void;
};

export function navigateDate(date: string, view: PlannerView, by: 1 | -1) {
  return view === "month" ? shiftMonth(date, by) : shiftDay(date, by * (view === "day" ? 1 : view === "week" ? 7 : 14));
}

export function CalendarStrip({ date, today, view, locale, events, select }: PageProps) {
  const text = getMessages(locale);
  const copy = workspaceMessages(locale);
  const month = view === "month";
  const start = weekStart(month ? date.slice(0,8) + "01" : date);
  const days = dayList(start, month ? 42 : 7);
  const fullMonth = month && days[35]?.slice(0,7) !== date.slice(0,7) ? days.slice(0,35) : days;
  return <section className="wp-calendar">
    <div className="wp-nav">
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
    </div>
    {view !== "agenda" && <div className={"wp-grid" + (month ? " wp-month" : "")}>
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
  </section>;
}

function Row({ event, day, locale, onOpen, busy }: {
  event: WorkspaceEvent; day: string; locale: Locale; onOpen: () => void; busy: boolean;
}) {
  const clock = eventClock(event, locale, day);
  const text = getMessages(locale);
  const trip = event.source === "trip";
  return <button className="wp-event-row" onClick={onOpen} type="button" disabled={busy} data-source={event.source}
    data-cancelled={event.status === "cancelled"}>
    <span className="wp-clock">
      <strong>{clock ? clock.start : calendarImportMessages(locale).allDay}</strong>
      {clock?.end && <small>{clock.end}</small>}
    </span>
    <span className="wp-type"><EventTypeIcon size={19} itemType={event.itemType}/></span>
    <span className="wp-description">
      <strong>{event.title}</strong>
      {event.locationName && <small><MapPin size={14}/>{event.locationName}</small>}
      <span className="wp-labels">
        {trip && <small className="wp-trip-tag">
          {event.private && <LockKeyhole size={13} aria-label={text.privateEvent}/>}{event.tripName}
        </small>}
        {!trip && event.shared && <small className="wp-sent"><UsersRound size={14}/>{workspaceMessages(locale).shared}</small>}
        {event.status === "cancelled" && <small className="wp-cancelled">{text.eventStatusCancelled}</small>}
        {event.status === "pending" && <small className="wp-pending">{text.requestStatusPending}</small>}
      </span>
    </span>
    <ChevronRight size={18} className="wp-open"/>
  </button>;
}

export function Schedule({ date, today, view, locale, events, select, busy, open, add }: PageProps & {
  busy: boolean;
  open: (event: WorkspaceEvent) => void;
  add?: (date: string) => void;
}) {
  const copy = workspaceMessages(locale);
  const text = getMessages(locale);
  const days = view === "week" ? dayList(weekStart(date), 7) : view === "agenda" ? dayList(date, 14) : [date];
  const show = days.map(day => ({ day, items: dayEvents(events, day) })).filter(group => view !== "agenda" || group.items.length);
  return <div className="wp-schedule">
    {view === "agenda" && <h2>{plannerDate(date, locale, {dateStyle:"medium"})} – {plannerDate(days.at(-1)!, locale, {dateStyle:"medium"})}</h2>}
    {show.length === 0 && <div className="wp-empty"><CalendarDays size={31}/><strong>{copy.free}</strong></div>}
    {show.map(({day, items}) => <section key={day}>
      <div className="wp-day-heading">
        <h2>{days.length === 1
          ? plannerDate(day, locale, { weekday: "long", month: "long", day: "numeric" })
          : <button type="button" onClick={() => select(day, "day")}>{plannerDate(day, locale, { weekday: "short", month: "short", day: "numeric" })}</button>}
        </h2>
        {day === today && <small>{text.today}</small>}
        {add && days.length > 1 && <button type="button" aria-label={text.addPlanItem + " · " + plannerDate(day, locale, {dateStyle:"full"})}
          className="icon-button" onClick={() => add(day)}><Plus size={18}/></button>}
      </div>
      {!!items.length ? <div className="wp-rows">
        {items.map(event => <Row key={sourceKey(event)} day={day} event={event} locale={locale} busy={busy} onOpen={() => open(event)} />)}
      </div> : days.length === 1
        ? <div className="wp-empty">
          <span><CalendarDays size={30}/></span>
          <strong>{copy.free}</strong>
          {add && <button className="ghost-button" type="button" onClick={() => add(day)}><Plus size={17}/>{text.addPlanItem}</button>}
        </div>
        : <p>{text.noEvents}</p>}
    </section>)}
  </div>;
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
