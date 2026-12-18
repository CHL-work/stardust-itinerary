import { describe, expect, it } from "vitest";
import { DEFAULT_OWNER_MODEL, FREE_MODEL } from "@/lib/app/types";
import { askSchema, parseAssistant, plannerPrompt, type Ask } from "./assistant-prompt";
import type { WorkspaceEvent } from "./types";

const ask: Ask = {
  action:"ask",model:DEFAULT_OWNER_MODEL,requestId:"00000000-0000-4000-a000-000000000001",
  conversationId:"00000000-0000-4000-a000-000000000002",date:"2031-06-16",zone:"Asia/Tokyo",
  locale:"zh-HK",prompt:"move pottery to 3pm tmr plz",
};
const original:WorkspaceEvent = {
  id:"00000000-0000-4000-a000-000000000003",revision:4,status:"planned",
  title:"Pottery",itemType:"activity",source:"personal",role:"owner",shared:false,notes:"Confidential memo",
  allDay:false,startsAt:"2031-06-16T01:00:00Z",endsAt:null,timeZone:ask.zone,endTimeZone:ask.zone,
  date:ask.date,lastDate:ask.date,locationName:"Ceramic Studio",
};
const draft = {
  action:"create",target:0,title:"Pottery",itemType:"activity",locationName:"Ceramic Studio",
  notes:"",allDay:false,date:"2031-06-17",endDate:"",start:"15:00",end:"",timeZone:"Asia/Tokyo",
};
const edit={...draft,action:"update",target:1};
const response=(...events:unknown[])=>JSON.stringify({answer:"Please confirm",events});

describe("personal planner prompts and proposal boundaries",()=>{
  it("separates the actual local day from a selected date across midnight",()=>{
    const prompt=plannerPrompt(ask,[original],[],"Prefer bikes",new Date("2031-01-01T15:30Z"));
    expect(prompt).toContain('"today":"2031-01-02"');
    expect(prompt).toContain('"tomorrow":"2031-01-03"');
    expect(prompt).toContain('"selectedDate":"2031-06-16"');
    expect(prompt).toContain("Ceramic Studio");
    expect(prompt).toContain("Prefer bikes");
    expect(prompt).not.toContain(original.notes);
    expect(prompt).not.toContain(original.id);
  });
  it("never includes stored events or custom instructions on a free request",()=>{
    const prompt=plannerPrompt({...ask,model:FREE_MODEL},[original],[],"Prefer bikes");
    expect(prompt).not.toMatch(/Ceramic Studio|Confidential memo|Prefer bikes/);
    expect(prompt).toContain(ask.prompt);
  });
  it("permits picture-only paid messages, never free attachments or empty messages",()=>{
    const input={...ask,prompt:"",images:[{mediaType:"image/jpeg",data:"synthetic"}]};
    expect(askSchema.safeParse(input).success).toBe(true);
    expect(askSchema.safeParse({...input,images:[]}).success).toBe(false);
    expect(askSchema.safeParse({...input,images:Array(4).fill(input.images[0])}).success).toBe(false);
    expect(askSchema.safeParse({...input,model:FREE_MODEL,prompt:"Read this"}).success).toBe(false);
    expect(plannerPrompt(askSchema.parse(input),[],[],"")).not.toContain("synthetic");
  });
  it("supports a clarification, one local timed event, and inclusive all-day ranges",()=>{
    expect(parseAssistant(response(),ask,[]).drafts).toEqual([]);
    const {drafts}=parseAssistant(response(draft,{...draft,start:"",allDay:true,endDate:"2031-06-19"}),ask,[]);
    expect(drafts[0].event).toMatchObject({startsAt:"2031-06-17T06:00:00.000Z",endsAt:null});
    expect(drafts[1].event).toMatchObject({date:"2031-06-17",lastDate:"2031-06-19"});
  });
  it("rejects nonexistent, ambiguous and inverted times, unknown payload fields, and excessive batches",()=>{
    for (const malformed of [
      {...draft,date:"2026-03-08",start:"02:35",timeZone:"America/Chicago"},
      {...draft,date:"2026-11-01",start:"01:35",timeZone:"America/Chicago"},
      {...draft,end:"13:00"},{...draft,id:original.id},{...draft,action:"delete"},
      {...draft,date:"2026-02-31"},{...draft,timeZone:"Mars/City"},
    ]) expect(()=>parseAssistant(response(draft,malformed),ask,[])).toThrow();
    expect(()=>parseAssistant(response(...Array(13).fill(draft)),ask,[])).toThrow();
    expect(askSchema.safeParse({...ask,actorId:original.id}).success).toBe(false);
  });
  it("resolves only editable local indices, carries original revision and preserves notes",()=>{
    expect(parseAssistant(response(edit),ask,[original]).drafts[0]).toMatchObject({
      action:"update",id:original.id,revision:4,event:{notes:original.notes},
    });
    for (const patch of [{source:"trip"},{shared:true},{role:"editor"},{role:"viewer"}] as const) {
      expect(()=>parseAssistant(response(edit),ask,[{...original,...patch}])).toThrow();
    }
    expect(()=>parseAssistant(response(edit),{...ask,model:FREE_MODEL},[original])).toThrow();
    expect(()=>parseAssistant(response(edit,edit),ask,[original])).toThrow();
    expect(()=>parseAssistant(response(edit),ask,[])).toThrow();
  });
});
