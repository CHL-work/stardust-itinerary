import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { googleCalendarScope } from "@/lib/calendar/google-auth";
import { decryptCalendarToken, encryptCalendarToken } from "@/lib/calendar/tokens";
import { bearer, CalendarChanged, CalendarUnavailable, disconnectWorkspaceCalendar,
  finishWorkspaceCalendar, startWorkspaceCalendar } from "./calendar-connection";

const mocked=vi.hoisted(()=>({actor:vi.fn(),check:vi.fn(),query:vi.fn(),http:vi.fn()}));
vi.mock("./auth",()=>({requireWorkspaceActor:mocked.actor}));
vi.mock("./events",()=>({checkActor:mocked.check}));
vi.mock("@/lib/auth/repository",()=>({verifySession:vi.fn()}));
vi.mock("@/lib/db/pool",()=>({getPool:()=>({query:mocked.query})}));
vi.mock("@/lib/calendar/repository",()=>({getCalendarAccessToken:vi.fn()}));
vi.mock("@/lib/app/repository",()=>({
  inTransaction:(client:unknown,work:(db:unknown)=>unknown)=>work(client),
}));

const config={appBaseUrl:new URL("https://stardust.example.test"),authSecret:randomUUID(),
  googleClientId:"test",googleClientSecret:"test",databaseUrl:"",allowedOrigins:new Set<string>(),tripGraceDays:1};
const actor={userId:randomUUID(),issuer:"test",subject:randomUUID(),pilot:true,email:"person@example.test"};

function callback() {
  const start=startWorkspaceCalendar(config,actor,"2031-07-18");
  const auth=new URL(start.headers.get("location")!);
  expect(auth.searchParams.get("scope")).toBe(googleCalendarScope+" openid");
  expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
  const url=new URL(auth.searchParams.get("redirect_uri")!);
  expect(url.pathname).toBe("/api/integrations/google-calendar/callback");
  url.searchParams.set("state",auth.searchParams.get("state")!);
  url.searchParams.set("code","test");
  const request=new NextRequest(url);
  const [cookie]=start.cookies.getAll();
  expect(cookie).toMatchObject({secure:true,httpOnly:true,sameSite:"lax"});
  request.cookies.set(cookie.name,cookie.value);
  return request;
}

describe("personal Calendar connection",()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    vi.stubGlobal("fetch",mocked.http);
    mocked.actor.mockResolvedValue(actor);
  });
  afterEach(()=>{vi.unstubAllGlobals();});

  const context={actor,config,pool:{query:mocked.query} as unknown as Pool,session:null};
  const connection={kind:"account",accountSubject:randomUUID(),generation:randomUUID()} as const;

  it.each(["revoked","invalid","unreadable"])("offers reconnection on %s refresh credentials",async(reason)=>{
    mocked.query.mockResolvedValueOnce({rows:[{
      refresh_encrypted:reason==="unreadable"?"invalid":encryptCalendarToken(config.authSecret,randomUUID()),
      expires_at:new Date(0),
    }]});
    mocked.http.mockResolvedValueOnce(Response.json({error:"invalid_grant"},{status:reason==="revoked"?400:200}));
    await expect(bearer(context,connection)).rejects.toMatchObject({generation:connection.generation});
    expect(mocked.query).toHaveBeenCalledOnce();
    expect(mocked.http).toHaveBeenCalledTimes(reason==="unreadable"?0:1);
  });

  it("disconnects only the active planner generation, without provider revocation or trip edits",async()=>{
    mocked.query.mockResolvedValueOnce({rowCount:1});
    await expect(disconnectWorkspaceCalendar(context,connection.generation)).resolves.toEqual({disconnected:true});
    expect(mocked.check).toHaveBeenCalledWith(context.pool,actor,true);
    expect(mocked.query).toHaveBeenCalledOnce();
    expect(mocked.query).toHaveBeenCalledWith(expect.stringMatching(/^DELETE FROM workspace_google_connections\s+WHERE user_id=\$1 AND issuer=\$2 AND subject=\$3 AND generation=\$4$/u),
      [actor.userId,actor.issuer,actor.subject,connection.generation]);
    expect(mocked.http).not.toHaveBeenCalled();
    mocked.query.mockResolvedValueOnce({rowCount:0});
    await expect(disconnectWorkspaceCalendar(context,connection.generation)).rejects.toBeInstanceOf(CalendarChanged);
    await expect(disconnectWorkspaceCalendar({...context,actor:{...actor,pilot:false}},connection.generation))
      .rejects.toBeInstanceOf(CalendarUnavailable);
    expect(mocked.query).toHaveBeenCalledTimes(2);
  });

  it("keeps the selected date, scopes tokens to the verified account and stores them encrypted",async()=>{
    const access=randomUUID(),refresh=randomUUID();
    mocked.http.mockResolvedValueOnce(Response.json({access_token:access,refresh_token:refresh}))
      .mockResolvedValueOnce(Response.json({sub:"calendar-subject"}));
    const response=await finishWorkspaceCalendar(callback(),config);
    const target=new URL(response.headers.get("location")!);
    expect(target.pathname).toBe("/workspace");
    expect(target.searchParams.get("google")).toBe("connected");
    expect(target.searchParams.get("date")).toBe("2031-07-18");
    expect(mocked.check).toHaveBeenCalledWith(expect.anything(),actor,true);
    const columns=mocked.query.mock.calls[0][1];
    expect(columns.slice(0,4)).toEqual([actor.userId,actor.issuer,actor.subject,"calendar-subject"]);
    expect(decryptCalendarToken(config.authSecret,columns[5])).toBe(access);
    expect(decryptCalendarToken(config.authSecret,columns[6])).toBe(refresh);
    expect(response.cookies.getAll()[0].value).toBe("");
  });

  it.each([{pilot:false},{userId:randomUUID()},{subject:randomUUID()}])("refuses changed principal or access (%o)",async(change)=>{
    mocked.actor.mockResolvedValue({...actor,...change});
    const result=await finishWorkspaceCalendar(callback(),config);
    expect(result.headers.get("location")).toContain("google=error");
    expect(mocked.http).not.toHaveBeenCalled();
    expect(mocked.query).not.toHaveBeenCalled();
  });

  it("refuses a disconnected calendar identity even with tokens",async()=>{
    mocked.http.mockResolvedValueOnce(Response.json({access_token:"test",refresh_token:"test"}))
      .mockResolvedValueOnce(Response.json({}));
    const result=await finishWorkspaceCalendar(callback(),config);
    expect(result.headers.get("location")).toContain("google=error");
    expect(mocked.query).not.toHaveBeenCalled();
  });
});
