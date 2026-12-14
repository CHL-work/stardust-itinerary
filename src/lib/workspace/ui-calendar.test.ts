import { describe, expect, it } from "vitest";
import { dayList, eventClock, personalTiming, plannerRange, shiftDay, shiftMonth, validDay, views, weekStart } from "./ui-calendar";
import type { WorkspaceInvitation } from "./types";

describe("personal date navigation", () => {
  it("does not normalize invalid dates or cross a day when DST changes", () => {
    expect(validDay("2027-02-29")).toBe(false);
    expect(validDay("0000-01-01")).toBe(false);
    expect(validDay("2028-02-29")).toBe(true);
    expect(shiftDay("2026-03-08",1)).toBe("2026-03-09");
    expect(shiftMonth("2028-01-31",1)).toBe("2028-02-29");
    expect(shiftMonth("2026-03-31",-1)).toBe("2026-02-28");
    expect(weekStart("2027-01-03")).toBe("2026-12-28");
    expect(dayList("2027-12-30",3)).toEqual(["2027-12-30","2027-12-31","2028-01-01"]);
  });

  it.each(views)("bounds %s reads to one 42-day window and keeps the selected day in it", view => {
    for (let n = 0; n < 366; n++) {
      const date = shiftDay("2028-01-01",n);
      const range = plannerRange(date, view);
      expect(range.to).toBe(shiftDay(range.from,41));
      expect(range.from <= date && range.to >= date).toBe(true);
      if (view === "agenda") expect(range.to >= shiftDay(date,13)).toBe(true);
      if (view === "week") expect(range.to >= shiftDay(weekStart(date),6)).toBe(true);
    }
  });

  it("respects literal dates, optional ends and rejects nonexistent local times", () => {
    const timing = { zone:"America/Chicago", date:"2026-03-08", endDate:"2026-03-08", start:"02:30", end:"", allDay:true };
    expect(personalTiming(timing)).toEqual({date:"2026-03-08",lastDate:"2026-03-08"});
    expect(() => personalTiming({...timing,allDay:false})).toThrow();
    expect(() => personalTiming({...timing,allDay:false,start:"12:20",end:"12:15"})).toThrow();
    expect(personalTiming({...timing,allDay:false,start:"12:20"})).toEqual({startsAt:"2026-03-08T17:20:00.000Z",endsAt:null});
  });

  it("prints the event's own clock and gives its date when the viewer is a day behind", () => {
    const invitation: WorkspaceInvitation = { id:"1",eventId:"2",title:"Walk",date:"2026-12-31",lastDate:"2026-12-31",
      timeZone:"Asia/Tokyo",allDay:false,role:"viewer",organizer:"Example",matched:false,endsAt:null,startsAt:"2026-12-31T18:30:00Z" };
    expect(eventClock(invitation,"en")?.start).toMatch(/Jan 1.*03:30/);
    expect(eventClock(invitation,"zh-HK-lihkg","2027-01-01")).toEqual({start:"03:30",end:null});
  });
});
