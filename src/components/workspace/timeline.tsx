import { useEffect, useState } from "react";
import { ChevronRight, Clock3, LockKeyhole, MapPin, PencilLine, Share2, UsersRound, X } from "lucide-react";
import { EventTypeIcon } from "@/components/event-type-icon";
import { countdownParts, tripLocalDateKey } from "@/lib/app/day-view";
import { isTrustedGoogleMapsUrl } from "@/lib/app/transport";
import { calendarImportMessages } from "@/lib/calendar/import-i18n";
import { countLabel, formatMessage, getMessages, type Locale } from "@/lib/i18n";
import type { WorkspaceEvent } from "@/lib/workspace/types";
import { dayEvents, plannerDate, sourceKey, uiLocale } from "@/lib/workspace/ui-calendar";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";

type EventActions = {
  busy: boolean;
  open: (event: WorkspaceEvent, share?: boolean) => void;
  edit?: (event: WorkspaceEvent) => void;
};

type Point = {
  event: WorkspaceEvent;
  kind: "departure" | "arrival" | "event";
  at: string | null;
  zone: string;
  location: string;
  map?: string | null;
};

export function eventCount(events: WorkspaceEvent[], locale: Locale) {
  const text = getMessages(locale);
  const pending = events.filter(e => e.status === "pending").length;
  const count = countLabel(events.length - pending, text.eventCountOne, text.eventCountMany);
  return pending ? count + " · " + countLabel(pending, text.pendingEventCountOne, text.pendingEventCountMany) : count;
}

// The account projection already resolved clocks and inclusive calendar dates.
// Expand only the endpoints present on this day. A personal transport can have
// a single free-text place instead, and must not disappear from the timeline.
export function plannerPoints(items: WorkspaceEvent[], day: string): Point[] {
  const rows: Point[] = [];
  for (const event of items) {
    if (event.source === "trip" && event.itemType === "transport" && !event.allDay
      && (event.departureLocationName || event.destinationLocationName)) {
      const departure = event.departureLocationName && day === event.date;
      const arrival = event.destinationLocationName && day === event.lastDate;
      if (departure) rows.push({ event, kind: "departure", at: event.startsAt, zone: event.timeZone,
        location: event.departureLocationName!, map: event.departureMapUrl });
      if (arrival) rows.push({ event, kind: "arrival", at: event.endsAt, zone: event.endTimeZone,
        location: event.destinationLocationName!, map: event.destinationMapUrl });
      if (departure || arrival) continue;
    }
    rows.push({event, kind:"event", at:event.startsAt, zone:event.timeZone, location:event.locationName, map:event.mapUrl});
  }
  return rows.sort((a,b) => Number(b.event.allDay) - Number(a.event.allDay)
    || (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity));
}

function clock(at: string, zone: string, locale: Locale, day?: string) {
  return new Intl.DateTimeFormat(uiLocale(locale), {
    timeZone: zone, hour: "2-digit", minute: "2-digit",
    ...(day && day === tripLocalDateKey(at,zone) ? {} : { month:"short", day:"numeric" }),
  }).format(new Date(at));
}

function mapHref(point: Point) {
  if (point.map && isTrustedGoogleMapsUrl(point.map)) return point.map;
  return point.location ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(point.location) : null;
}

function typeLabel(event: WorkspaceEvent, locale: Locale) {
  const text = getMessages(locale);
  return { activity: text.eventTypeActivity, transport: text.eventTypeTransport, meal: text.eventTypeMeal,
    lodging: text.eventTypeLodging, note: text.eventTypeNote }[event.itemType];
}

function endpoint(point: Point, locale: Locale) {
  const text = getMessages(locale);
  return point.kind === "departure" ? text.departureLabel : point.kind === "arrival" ? text.destinationLabel : null;
}

function icon(point: Point, size: number) {
  return <EventTypeIcon itemType={point.event.itemType} isFlight={point.event.isFlight} endpoint={point.kind} size={size}/>;
}

export function upcomingPoint(events: WorkspaceEvent[], day: string, now: number) {
  return plannerPoints(dayEvents(events,day),day).find(({event, at}) =>
    event.status === "planned" && !event.allDay && at && Date.parse(at) > now);
}

function countdown(at: string, now: number, locale: Locale) {
  const parts = countdownParts(Date.parse(at), now);
  if (!parts) return "";
  const intervals = [[parts.days,"day"],[parts.hours,"hour"],[parts.minutes,"minute"]] as const;
  return intervals.filter(([n])=>n>0).slice(0,2).map(([n,unit])=>
    new Intl.NumberFormat(uiLocale(locale), { style:"unit", unit, unitDisplay:"short" }).format(n)).join(" ");
}

export function PlannerNext({ date, locale, events, busy, open }: EventActions & {
  date: string; locale: Locale; events: WorkspaceEvent[];
}) {
  const text = getMessages(locale);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 15_000);
    window.addEventListener("focus", tick);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", tick); };
  }, []);
  const point = upcomingPoint(events, date, now);
  const href = point && mapHref(point);
  const destination = point && <>
    <span>{endpoint(point,locale) ?? text.eventStatusPlanned}</span>
    <h2>{icon(point,24)} {point.event.title}</h2>
    <p>{point.location || typeLabel(point.event, locale)}</p>
  </>;
  return <article className="departure-card">
    <div className="departure-topline">
      <div className="departure-topline-actions">
        <span className="status-pill"><Clock3 size={14}/> {text.nextUp}</span>
      </div>
    </div>
    {point?.at ? <div className="departure-main">
      <div>
        <p className="departure-time-label">{text.startsIn}</p>
        <p className="departure-time">{countdown(point.at,now,locale)}</p>
        <p className="planned-time-copy"><Clock3 size={16}/> {text.plannedFor} <strong>{clock(point.at,point.zone,locale,date)}</strong></p>
      </div>
      {href ? <a href={href} className="departure-destination event-map-destination" target="_blank" rel="noreferrer">
        {destination}<small><MapPin size={15}/> {text.openGoogleMaps}</small>
      </a> : <div className="departure-destination event-map-destination wp-next-detail">
        {destination}
        <button type="button" disabled={busy} onClick={() => open(point.event)} data-feedback-action="event_open">
          {text.openCalendarEntry}<ChevronRight size={15}/>
        </button>
      </div>}
    </div> : <div className="no-next-event">
      <Clock3 size={26}/><div><h2>{text.noUpcomingEvent}</h2><p>{plannerDate(date,locale,{dateStyle:"full"})}</p></div>
    </div>}
  </article>;
}

function TimelineRow({point,day,locale,busy,open,edit}: EventActions & {
  point: Point; day: string; locale: Locale;
}) {
  const {event, kind, at, zone, location} = point;
  const text = getMessages(locale);
  const copy = workspaceMessages(locale);
  const trip = event.source === "trip";
  const pending = event.status === "pending";
  const cancelled = event.status === "cancelled";
  const place = mapHref(point);
  const label = endpoint(point,locale);
  const allDay = calendarImportMessages(locale).allDay;
  const start = event.allDay ? allDay : at ? clock(at,zone,locale,day) : text.timeNotSet;
  const continues = kind === "event" && event.date !== day && !event.allDay;
  const change = !trip && event.role !== "viewer" && edit;
  const share = !trip && event.role === "owner";

  return <article className={"timeline-row" + (pending ? " pending-timeline-row" : cancelled ? " state-complete" : "")}
    data-source={event.source} data-timeline-point={kind}>
    <div className="timeline-time"><time>{continues ? calendarImportMessages(locale).continues : start}</time></div>
    <div className="timeline-marker"><span title={typeLabel(event, locale)}>{icon(point,16)}</span></div>
    <div className="timeline-content">
      <div className="timeline-event-main">
        <div className="timeline-event-link wp-event-detail">
          {label && <span className="transport-endpoint-label">{label}</span>}
          {cancelled && <span className="cancelled-event-label"><X size={14}/>{text.eventStatusCancelled}</span>}
          <h3><button type="button" disabled={busy} className="wp-event-row"
            data-feedback-action={trip ? "navigate" : "event_open"} onClick={() => open(event)}>
            <bdi>{event.title}</bdi> <ChevronRight size={14}/>
          </button></h3>
          <p>{location ? <><MapPin size={14}/>{location}</> : typeLabel(event, locale)}</p>
          <small>{event.allDay ? allDay : at ? clock(at,zone,locale) : text.timeNotSet}
            {!event.allDay && kind === "event" && event.endsAt && " – " + clock(event.endsAt,event.endTimeZone,locale)}
          </small>
          <div className="wp-labels">
            {trip && <small className="wp-trip-tag">
              {event.private && <LockKeyhole size={13} aria-label={text.privateEvent}/>}<bdi>{event.tripName}</bdi>
            </small>}
            {!trip && event.shared && <small><UsersRound size={14}/>{copy.shared}</small>}
            {pending && <small className="wp-pending">{text.requestStatusPending}</small>}
          </div>
        </div>
      </div>
    </div>
    {(change || share || place) && <div className="row-actions card-actions">
      {change && <button type="button" className="mini-button" disabled={busy} data-feedback-action="event_edit"
        onClick={() => change(event)}><PencilLine size={14}/>{text.editEvent}</button>}
      {share && <button type="button" className="mini-button" disabled={busy} data-feedback-action="dialog_open"
        onClick={() => open(event,true)}><Share2 size={14}/>{copy.share}</button>}
      {place && <a className="mini-button" href={place} target="_blank" rel="noreferrer"
        aria-label={formatMessage(text.openLocationInGoogleMaps,{location:location || event.title})}><MapPin size={14}/>{text.openMap}</a>}
    </div>}
  </article>;
}

export function PlannerTimeline({items,day,locale,...actions}: EventActions & {
  items: WorkspaceEvent[]; day: string; locale: Locale;
}) {
  return <div className="timeline-card trip-timeline">
    {items.length ? plannerPoints(items,day).map(point =>
      <TimelineRow key={sourceKey(point.event)+":"+point.kind} point={point} day={day} locale={locale} {...actions}/>)
      : <p className="empty-state">{getMessages(locale).noEventsForDay}</p>}
  </div>;
}
