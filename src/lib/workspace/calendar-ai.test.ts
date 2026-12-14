import type { Pool } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { activeAiCredential } from "@/lib/ai/credential-context";
import type { CalendarSource } from "@/lib/calendar/import-contracts";
import { checkCalendarDuplicates, duplicatePrompt, duplicateTier, parseAdvice, rankCandidates } from "./calendar-ai";
import type { WorkspaceEvent } from "./types";

const calls=vi.hoisted(()=>({
  free:vi.fn(),codex:vi.fn(),claude:vi.fn(),gemini:vi.fn(),key:vi.fn(),agenda:vi.fn(),
}));
vi.mock("@/lib/ai/free-model",()=>({generateWithFreeModel:calls.free,freeAiSettings:()=>({
  enabled:true,hourly:200,daily:300,perUserDaily:10,
})}));
vi.mock("@/lib/ai/credentials",()=>({readAiCredentialSecret:calls.key}));
vi.mock("@/lib/ai/trip-destination-provider",()=>({toolFreeCodex:calls.codex}));
vi.mock("@/lib/ai/trip-destination-models",()=>({toolFreeClaude:calls.claude}));
vi.mock("@/lib/ai/gemini",()=>({generateWithGemini:calls.gemini}));
vi.mock("./agenda",()=>({readAgenda:calls.agenda}));
vi.mock("@/lib/app/repository",()=>({
  inTransaction:(pool:Pool,work:(db:Pool)=>unknown)=>work(pool),
}));

const actor={userId:"example-user",issuer:"example-issuer",subject:"example-sub",email:"nobody@example.test",pilot:true};
const source:CalendarSource={
  eventId:"original-source",title:"Museum",location:"東京",startsAt:"2031-01-02T18:00:00Z",endsAt:"2031-01-02T19:00:00Z",
  allDay:false,startDate:null,endDateExclusive:null,
};
const event:WorkspaceEvent={
  title:"museum",itemType:"activity",locationName:"東京",notes:"private notes",timeZone:"Asia/Tokyo",allDay:false,
  date:"2031-01-03",lastDate:"2031-01-03",startsAt:source.startsAt,endsAt:source.endsAt,id:"workspace-id",revision:2,
  role:"owner",source:"personal",status:"planned",shared:false,endTimeZone:"Asia/Tokyo",
};
const response={text:JSON.stringify({matches:[{index:0,reason:"changed"}]}),usage:{inputTokens:12,outputTokens:3,cachedInputTokens:0}};

function fakePool(...providers:string[]){
  return {query:vi.fn(async(sql:string)=>{
    if(sql.includes("SELECT provider FROM user_ai_credentials")) return {rows:providers.map(provider=>({provider}))};
    if(sql.includes("workspace_pilots")) return {rowCount:1};
    return {rows:[]};
  })} as unknown as Pool;
}
const check=(pool:Pool)=>checkCalendarDuplicates(pool,actor,source,"Asia/Tokyo");

describe("personal Google Calendar duplicate reviews",()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    calls.key.mockResolvedValue({apiKey:"synthetic",vertex:null});
    calls.agenda.mockResolvedValue({events:[event]});
  });

  it.each([
    ["openai",/-sol$/],
    ["anthropic",/^claude-sonnet-/],
    ["google",/-neon$/],
  ] as const)("uses the current %s tier with the requester's own credentials", async(provider,tier)=>{
    const pool=fakePool(provider);
    const {model}=duplicateTier([provider]);
    expect(model).toMatch(tier);
    const adapter={openai:calls.codex,anthropic:calls.claude,google:calls.gemini}[provider];
    adapter.mockImplementation(async()=>{
      expect(activeAiCredential()).toMatchObject({source:"own",provider});
      return {...response,effectiveModel:model};
    });
    const advice=await check(pool);
    expect(calls.key).toHaveBeenCalledWith(pool,actor.userId,provider);
    expect(adapter).toHaveBeenCalledOnce();
    if(provider==="openai") expect(calls.codex).toHaveBeenCalledWith(expect.objectContaining({effort:"medium",model}));
    if(provider==="anthropic") expect(calls.claude.mock.calls[0][0]).toBe(model);
    if(provider==="google") expect(calls.gemini.mock.calls[0][0].model).toBe(model);
    expect(calls.free).not.toHaveBeenCalled();
    expect(advice).toMatchObject({status:"checked",model,matches:[{title:event.title,date:event.date,
      startsAt:event.startsAt,timeZone:"Asia/Tokyo",locationName:event.locationName,reason:"changed"}]});
    expect(activeAiCredential()).toBeUndefined();
  });

  it("doesn't fall back to another key or free provider on encrypted-key failure", async()=>{
    calls.key.mockRejectedValue(new Error("key unavailable"));
    expect(await check(fakePool("google","anthropic","openai"))).toMatchObject({status:"unavailable",model:null,
      matches:[{title:event.title,date:event.date,reason:"same"}]});
    expect(calls.key).toHaveBeenCalledOnce();
    expect(calls.key.mock.calls[0][2]).toBe("openai");
    for(const client of [calls.free,calls.claude,calls.gemini,calls.codex]) expect(client).not.toHaveBeenCalled();
  });

  it("uses only time offsets and similarity on the free route; hides matches after visibility changes",async()=>{
    calls.agenda.mockResolvedValueOnce({events:[event]}).mockResolvedValueOnce({events:[]});
    calls.free.mockImplementation(async({prompt})=>{
      expect(activeAiCredential()).toEqual({source:"free"});
      expect(prompt).not.toMatch(/museum|東京|2031|original-source|example-|private notes|workspace-id/i);
      expect(prompt).toContain('"place":100');
      return {text:response.text,model:"synthetic"};
    });
    expect(await check(fakePool())).toEqual({status:"checked",matches:[],model:"synthetic"});
    expect(calls.key).not.toHaveBeenCalled();
    expect(calls.free).toHaveBeenCalledOnce();
    expect(calls.agenda.mock.calls[0][2]).toMatchObject({from:"2031-01-02",to:"2031-01-04"});
  });

  it("skips providers for disabled trips and cancelled events, and denies non-pilots",async()=>{
    calls.agenda.mockResolvedValue({events:[{...event,source:"trip",tripId:"disabled"},{...event,status:"cancelled"}]});
    expect(await check(fakePool("openai"))).toEqual({status:"none",matches:[],model:null});
    await expect(checkCalendarDuplicates(fakePool(),{...actor,pilot:false},source,"Asia/Tokyo")).rejects.toThrow();
    expect(calls.key).not.toHaveBeenCalled();
    expect(calls.free).not.toHaveBeenCalled();
  });

  it("bounds comparisons, strips secrets, and refuses output outside the evidence",()=>{
    const rows=rankCandidates(source,[...Array.from({length:17},()=>({...event,title:"different"})),event]);
    expect(rows).toHaveLength(16);
    expect(rows[0].event).toBe(event);
    const prompt=duplicatePrompt({...source,title:"Museum 123456789 me@example.test https://foo.example/x"},rows,false);
    expect(prompt).toContain("Museum");
    expect(prompt).not.toMatch(/123456789|example|workspace-id|private notes/);
    const same={index:0,reason:"same"};
    for(const matches of [[same,same],[{...same,index:16}],[{...same,index:-1}],[{...same,edit:true}],[{...same,reason:"delete"}]]) {
      expect(()=>parseAdvice(JSON.stringify({matches}),rows)).toThrow();
    }
  });
});
