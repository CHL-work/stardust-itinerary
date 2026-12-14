import { describe, expect, it } from "vitest";
import { agendaClock, agendaQuery } from "./agenda";
import { eventAction, eventDraft, invitationHash } from "./events";

describe("personal agenda windows", () => {
  const query = { from:"2031-03-01", to:"2031-04-11", zone:"America/Chicago" };
  it("handles a full six-week month view without accepting unlimited scans", () => {
    expect(agendaQuery.parse(query)).toEqual(query);
    for (const bad of [{ to:"2031-02-01" }, { from:"2031-02-29" }, { to:"2031-05-02" },
      { zone:"Dallas" }, { userId:"untrusted" }, { invite:"invalid" }]) {
      expect(agendaQuery.safeParse({ ...query, ...bad }).success).toBe(false);
    }
  });

  it("all-day dates never move; a midnight end does not add a day across spring DST", () => {
    const clock = agendaClock("America/Chicago");
    expect(clock(null, null, "2026-03-08", "2026-03-09"))
      .toEqual({ allDay:true, date:"2026-03-08", lastDate:"2026-03-09" });
    expect(clock("2026-03-08T06:00:00Z", "2026-03-09T05:00:00Z", ""))
      .toEqual({ allDay:false, date:"2026-03-08", lastDate:"2026-03-08" });
    expect(clock("2026-03-08T06:00:00Z", "2026-03-09T05:00:00.001Z", "").lastDate).toBe("2026-03-09");
  });

  it("uses the viewer's agenda zone without modifying the original venue instant", () => {
    const start = "2031-03-02T00:00:00+09:00";
    expect(agendaClock("Asia/Tokyo")(start, null, "").date).toBe("2031-03-02");
    expect(agendaClock("America/Chicago")(start, null, "").date).toBe("2031-03-01");
  });
});

describe("personal event input", () => {
  const draft = { title:" Gym ", itemType:"activity", timeZone:"America/Chicago", allDay:false, startsAt:"2031-03-01T16:00:00Z" };
  it("allows open ends but not ambiguous wall times, mixed modes, backwards spans or invented permissions", () => {
    expect(eventDraft.parse(draft).title).toBe("Gym");
    for (const bad of [{ title:" " }, { allDay:true }, { startsAt:"2031-03-01T16:00:00" },
      { endsAt:draft.startsAt }, { ownerId:"not-me" }, { notes:"a\0b" }, { role:"owner" }]) {
      expect(eventDraft.safeParse({ ...draft, ...bad }).success).toBe(false);
    }
    expect(eventDraft.safeParse({ ...draft, allDay:true, date:"2031-03-01", startsAt:null }).success).toBe(true);
  });
  it("defaults to read-only, normalizes the address and never allows an owner role", () => {
    const invite = { action:"invite", id:"00000000-0000-4000-8000-000000000042", email:"  Reader@EXAMPLE.test " };
    expect(eventAction.parse(invite)).toMatchObject({ role:"viewer",email:"reader@example.test" });
    expect(eventAction.safeParse({ ...invite, role:"owner" }).success).toBe(false);
    expect(eventAction.safeParse({ ...invite, email:"not email" }).success).toBe(false);
    expect(eventAction.safeParse({ ...invite, userId:invite.id }).success).toBe(false);
    expect(invitationHash("a")).not.toEqual(invitationHash("b"));
  });
});
