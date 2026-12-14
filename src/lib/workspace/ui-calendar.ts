import { isoToWallTime, wallTimeToIso } from "@/lib/app/zoned-event-time";
import type { Locale } from "@/lib/i18n";
import type { PersonalDraft, WorkspaceData, WorkspaceEvent, WorkspaceInvitation } from "./types";

export const views = ["day", "week", "month", "agenda"] as const;
export type PlannerView = (typeof views)[number];
export const uiLocale = (locale: Locale) => locale === "zh-HK-lihkg" ? "zh-HK" : locale;

// Use UTC only for date math. An all-day item is a literal calendar date, not a
// midnight instant; the server projects timed items into the query zone.
const calendarDate = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
export const validDay = (value: string | null): value is string =>
  !!value && /^[0-9]{4}-\d\d-\d\d$/u.test(value) && value >= "0001-01-01"
  && Number.isFinite(calendarDate(value).valueOf()) && calendarDate(value).toISOString().slice(0, 10) === value;

const dayString = (date: Date) => date.getUTCFullYear() < 1 ? "0001-01-01"
  : date.getUTCFullYear() > 9999 ? "9999-12-31" : date.toISOString().slice(0, 10);

export function shiftDay(ymd: string, by: number) {
  const date = calendarDate(ymd);
  date.setUTCDate(date.getUTCDate() + by);
  return dayString(date);
}

export function shiftMonth(ymd: string, by: number) {
  const end = calendarDate(ymd);
  const day = end.getUTCDate();
  end.setUTCMonth(end.getUTCMonth() + by + 1, 0);
  end.setUTCDate(Math.min(day, end.getUTCDate()));
  return dayString(end);
}

export function weekStart(date: string) {
  return shiftDay(date, -(calendarDate(date).getUTCDay() + 6) % 7);
}

export function dayList(first: string, count: number) {
  return [...new Set(Array.from({ length: count }, (_, i) => shiftDay(first, i)))];
}

export function plannerRange(day: string, view: PlannerView) {
  // Fetch one calendar grid. Moving within the grid never needs another request.
  const monthStart = weekStart(day.slice(0, 8) + "01");
  const from = view === "agenda" && day > shiftDay(monthStart, 28) ? weekStart(day) : monthStart;
  return { from, to: shiftDay(from, 41) };
}

export function plannerDate(ymd: string, locale: Locale, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(uiLocale(locale), { ...options, timeZone: "UTC" }).format(calendarDate(ymd));
}

export function dayEvents(events: WorkspaceEvent[], day: string) {
  return events.filter(e => e.date <= day && day <= e.lastDate).sort((a, b) =>
    Number(b.allDay) - Number(a.allDay) || (a.startsAt ?? "").localeCompare(b.startsAt ?? "") || a.title.localeCompare(b.title));
}

export function sourceKey(event: WorkspaceEvent) {
  return [event.source, event.tripId, event.id].join(":");
}

export function tripPriority(trip: WorkspaceData["trips"][number], today: string) {
  // Ongoing first, then upcoming, then most recently completed.
  return trip.endsOn < today ? 2 : trip.startsOn > today ? 1 : 0;
}

export function eventClock(event: WorkspaceEvent | WorkspaceInvitation, locale: Locale, displayedDay?: string) {
  if (event.allDay || !event.startsAt) return null;
  const startZone = event.timeZone;
  const endZone = "endTimeZone" in event ? event.endTimeZone : startZone;
  const clock = (iso: string, timeZone: string) => {
    const ymd = isoToWallTime(iso, timeZone).slice(0, 10);
    return new Intl.DateTimeFormat(uiLocale(locale), {
      timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      ...((displayedDay ?? event.date) === ymd ? {} : { month: "short", day: "numeric" }),
    }).format(new Date(iso));
  };
  return { start: clock(event.startsAt, startZone), end: event.endsAt ? clock(event.endsAt, endZone) : null };
}

export function personalTiming(values: { date: string; endDate: string; start: string; end: string; zone: string; allDay: boolean },
  original?: WorkspaceEvent): Pick<PersonalDraft, "date" | "lastDate" | "startsAt" | "endsAt"> {
  const { date, endDate, start, end, zone, allDay } = values;
  if (allDay) {
    if (!validDay(date) || !validDay(endDate) || endDate < date) throw new RangeError();
    return { date, lastDate: endDate };
  }
  const startsAt = wallTimeToIso(`${date}T${start}`, zone, original?.startsAt);
  const endsAt = end ? wallTimeToIso(`${endDate}T${end}`, zone, original?.endsAt) : null;
  if (endsAt && endsAt <= startsAt) throw new RangeError();
  return { startsAt, endsAt };
}
