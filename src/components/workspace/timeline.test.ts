import { createElement } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getMessages, locales } from "@/lib/i18n";
import type { WorkspaceEvent } from "@/lib/workspace/types";
import { CalendarStrip, PlannerNext, Schedule } from "./schedule";
import { plannerPoints, upcomingPoint } from "./timeline";

const date = "2031-06-14";
const event: WorkspaceEvent = {
  id:"one", source:"personal", role:"owner", status:"planned", revision:1, title:"Jazz",
  date, lastDate:date, startsAt:date+"T15:00:00Z", endsAt:null, timeZone:"Asia/Hong_Kong", endTimeZone:"Asia/Hong_Kong",
  locationName:"City Hall", itemType:"activity", allDay:false, shared:false, notes:"private notes",
};
const flight: WorkspaceEvent = {
  ...event, id:"route", source:"trip", role:"viewer", tripId:"trip", tripName:"Weekend", itemType:"transport",
  title:"Flight", isFlight:true, locationName:"Dallas → Salt Lake City", timeZone:"America/Chicago", endTimeZone:"America/Denver",
  startsAt:date+"T14:00:00Z", endsAt:date+"T16:00:00Z", departureLocationName:"Dallas", destinationLocationName:"Salt Lake City",
  departureMapUrl:"https://www.google.com/maps/search/?api=1&query=DFW",
};
const noop = () => undefined;
const props = { date,today:date,locale:"en",busy:false,select:noop,open:noop,events:[event],view:"day"} as const;
const now = Date.parse(date + "T14:35:00Z");
afterEach(()=>{vi.useRealTimers();});

describe("personal planner with trip layout", () => {
  it.each(locales)("uses the actual trip selection strip, date cards and countdown in %s", locale=>{
    vi.useFakeTimers({now});
    const day = {...props,events:[event],locale};
    const html = render(createElement(CalendarStrip,{...day, compact:true}));
    expect(html.match(/data-day-chip="/g)).toHaveLength(7);
    expect(html).toContain('class="overview-day-header"');
    expect(html).not.toContain("wp-nav");
    const next = render(createElement(PlannerNext,day));
    expect(next).toContain(getMessages(locale).nextUp);
    expect(next).toContain(getMessages(locale).plannedFor);
    expect(next).toContain("25");
    expect(next).toContain("City%20Hall");
    expect(next).not.toContain("private notes");
  });

  it("skips pending, cancelled, all-day, elapsed and other dates for the next card",()=>{
    const events = [{...event, status:"cancelled"},{...event, status:"pending"},{...event,allDay:true,startsAt:null},
      {...event,date:"2031-06-15",lastDate:"2031-06-15"},{...event,startsAt:date+"T14:35:00Z"}];
    expect(upcomingPoint(events,date,now)).toBeUndefined();
    expect(upcomingPoint([...events,event],date,now)?.event).toBe(event);
  });

  it("expands flight endpoints in time order with separate clocks and preserves exact links",()=>{
    expect(plannerPoints([event,flight],date).map(point=>point.kind)).toEqual(["departure","event","arrival"]);
    expect(upcomingPoint([flight],date,now)?.kind).toBe("arrival");
    const html = render(createElement(Schedule,{...props,events:[flight],edit:noop}));
    expect(html).toContain('data-event-icon="flight-departure"');
    expect(html).toContain('data-event-icon="flight-arrival"');
    expect(html).toContain("09:00");
    expect(html).toContain("10:00");
    expect(html).toContain("query=DFW");
    expect(html).toContain("Salt%20Lake%20City");
    expect(html).not.toContain('data-feedback-action="event_edit"');
    const overnight = {...flight,lastDate:"2031-06-15"};
    expect(plannerPoints([overnight],date).map(point=>point.kind)).toEqual(["departure"]);
    expect(plannerPoints([overnight],overnight.lastDate).map(point=>point.kind)).toEqual(["arrival"]);
    expect(plannerPoints([{...event,itemType:"transport"}],date)[0].at).toBe(event.startsAt);
  });

  it("only owners can share; editors may edit and viewers have neither control",()=>{
    for(const role of ["owner","editor","viewer"] as const) {
      const html=render(createElement(Schedule,{...props,events:[{...event,role}],edit:noop}));
      expect(html.includes('data-feedback-action="event_edit"')).toBe(role!=="viewer");
      expect(html.includes('data-feedback-action="dialog_open"')).toBe(role==="owner");
      expect(html).not.toContain("private notes");
    }
  });

  it("keeps week date jumps, the selected month grid, and the two week agenda",()=>{
    const week = render(createElement(Schedule,{...props,view:"week",events:[event]}));
    expect(week).toContain('data-variant="jump"');
    expect(week.match(/data-day-date="/g)).toHaveLength(7);
    expect(week.match(/<details[^>]* open=""/g)).toHaveLength(1);
    const month = render(createElement(CalendarStrip,{...props,view:"month",events:[event],compact:true}));
    expect(month).toContain("wp-month");
    expect(month).toContain("wp-marks");
    const later = {...event,id:"later",date:"2031-06-27",lastDate:"2031-06-27"};
    const agenda = render(createElement(Schedule,{...props,view:"agenda",events:[event,later]}));
    expect(agenda).toContain('data-day-date="2031-06-27"');
    expect(agenda.match(/data-day-date="/g)).toHaveLength(2);
  });
});
