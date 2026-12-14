import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { getMessages, locales } from "@/lib/i18n";
import type { WorkspaceEvent } from "@/lib/workspace/types";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";
import { CalendarStrip, Schedule, Trips } from "./schedule";
import { PersonalDetail } from "./panel";
import { PersonalEditor } from "./editor";
import { InviteInbox } from "./sharing";

const date = "2026-12-14";
const noop = () => undefined;
const base: WorkspaceEvent = {
  id:"1",title:"Morning walk",timeZone:"Asia/Tokyo",endTimeZone:"Asia/Tokyo",itemType:"activity",
  locationName:"Central Station",notes:"Example note",revision:1,date,lastDate:date,role:"owner",source:"personal",
  startsAt:"2026-12-14T00:00:00Z",endsAt:null,allDay:false,shared:false,status:"planned",
};
const detail = (event: WorkspaceEvent) => createElement(PersonalDetail, {
  event, locale:"en",busy:false,edit:noop,remove:noop,decline:noop,hide:noop,change:async()=>null,focusShare:true,
});
const page = { date,today:date,events:[base],locale:"en",select:noop,view:"day" } as const;

describe("workspace UI", () => {
  it.each(locales)("provides readable date navigation and save controls in %s", locale => {
    const html = renderToStaticMarkup(createElement(CalendarStrip, {...page,locale,events:[base]}));
    expect(html).toContain(workspaceMessages(locale).agenda);
    expect(html).toContain('aria-current="date"');
    expect(html).toContain('aria-pressed="true"');
    const form = renderToStaticMarkup(createElement(PersonalEditor, {locale, day:date,zone:"Asia/Tokyo",busy:false,onSave:async()=>{}}));
    expect(form).toContain('value="2026-12-14"');
    expect(form).toContain(getMessages(locale).eventTitleField);
    expect(form).toContain(workspaceMessages(locale).save);
  });

  it("shows trip badges and private trip markers but no personal locks or trip RSVP", () => {
    const events: WorkspaceEvent[] = [base, {...base,source:"trip",tripId:"2",tripName:"New Year",private:true}];
    const html = renderToStaticMarkup(createElement(Schedule, {...page, events, busy:false,open:noop}));
    expect(html).toContain("New Year");
    expect(html.match(/aria-label="Private"/g)).toHaveLength(1);
    expect(html).not.toContain("Not attending");
    expect(html).not.toContain("Hide from my calendar");
    expect(html).not.toContain("Shared");
  });

  it("reserves invitations, revocation and removal for the organizer, even when editors may edit", () => {
    const member = {...base, invitationId:"123",shared:true};
    const viewer = renderToStaticMarkup(detail({...member,role:"viewer"}));
    const editor = renderToStaticMarkup(detail({...member,role:"editor"}));
    const owner = renderToStaticMarkup(detail(base));
    for (const html of [viewer, editor]) {
      expect(html).toContain("Not attending");
      expect(html).toContain("Hide from my calendar");
      expect(html).not.toContain("Delete event");
      expect(html).not.toContain('type="email"');
    }
    expect(viewer).not.toContain(">Edit<");
    expect(editor).toContain(">Edit<");
    expect(owner).toContain("Delete event");
    expect(owner).toContain('type="email"');
    expect(owner).not.toContain("Not attending");
  });

  it("previews just the pending invitation, with explicit accept and decline actions", () => {
    const html = renderToStaticMarkup(createElement(InviteInbox,{locale:"en",busy:false,respond:noop,
      invitations:[{...base,role:"viewer",eventId:"1",id:"2",matched:true,organizer:"Robin <script>"}]}));
    expect(html).toContain("Morning walk");
    expect(html).toContain("View only");
    expect(html).not.toContain("Example note");
    expect(html).not.toContain("Central Station");
    expect(html).not.toContain("<script>");
    expect(html).toContain("Accept");
    expect(html).toContain("Decline");
  });

  it("sorts ongoing trips ahead of future and past trips", () => {
    const html = renderToStaticMarkup(createElement(Trips,{locale:"en",today:date,busy:false,onTrip:noop,
      trips:[{id:"3",name:"Past",startsOn:"2026-01-01",endsOn:"2026-02-01"},
        {id:"1",name:"Now",startsOn:date,endsOn:date},{id:"2",name:"Future",startsOn:"2027-01-01",endsOn:"2027-01-07"}]}));
    expect(html.indexOf("Now")).toBeLessThan(html.indexOf("Future"));
    expect(html.indexOf("Future")).toBeLessThan(html.indexOf("Past"));
  });
});
