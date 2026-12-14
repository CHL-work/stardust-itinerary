import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getMemberPermissions, inTransaction } from "@/lib/app/repository";
import { validTripDate } from "@/lib/app/trip-date-range";
import type { AuthConfig } from "@/lib/auth/config";
import type { AuthenticatedSession } from "@/lib/auth/repository";
import { hashOpaqueToken } from "@/lib/auth/tokens";
import { secureCookie } from "@/lib/auth/web";
import { completeCalendarAuthorization, createCalendarAuthorizationTransaction, googleCalendarScope } from "@/lib/calendar/google-auth";
import { getCalendarAccessToken } from "@/lib/calendar/repository";
import { decryptCalendarToken, encryptCalendarToken } from "@/lib/calendar/tokens";
import { getPool } from "@/lib/db/pool";
import { requireWorkspaceActor } from "./auth";
import { checkActor } from "./events";
import type { WorkspaceActor } from "./types";

export class CalendarUnavailable extends Error {
  constructor(readonly generation?:string){super("Calendar authorization required.");}
}
export class CalendarChanged extends Error {}

const loginCookie = "stardust.workspace-google";
const prefix = "workspace.";
const stateFor = (config:AuthConfig,actor:WorkspaceActor,verifier:string) => prefix+
  hashOpaqueToken(config.authSecret, "workspace-google-oauth",
    JSON.stringify([actor.userId,actor.issuer,actor.subject,verifier])).toString("base64url");

export function startWorkspaceCalendar(config:AuthConfig,actor:WorkspaceActor,day:string|null=null) {
  const {authorizationUrl,codeVerifier}=createCalendarAuthorizationTransaction(config);
  const transaction=day && validTripDate(day) ? codeVerifier+"."+day : codeVerifier;
  authorizationUrl.searchParams.set("state",stateFor(config,actor,transaction));
  const response=NextResponse.redirect(authorizationUrl);
  response.cookies.set(loginCookie,transaction,{httpOnly:true,secure:secureCookie(config),sameSite:"lax",path:"/",maxAge:600});
  response.headers.set("Cache-Control","private, no-store");
  return response;
}

export async function assertCalendarPilot(client:PoolClient,actor:WorkspaceActor) {
  if(!actor.pilot) throw new CalendarUnavailable();
  await checkActor(client,actor,true);
}

export async function finishWorkspaceCalendar(request:NextRequest,config:AuthConfig) {
  let connected=false;
  const target=new URL("/workspace",config.appBaseUrl);
  try {
    const actor=await requireWorkspaceActor(request);
    const transaction=request.cookies.get(loginCookie)?.value;
    if(!transaction || !actor.pilot) throw new CalendarUnavailable();
    const [verifier,day]=transaction.split(".");
    if(day && validTripDate(day)) target.searchParams.set("date",day);
    const tokens=await completeCalendarAuthorization(config,new URL(request.url),stateFor(config,actor,transaction),verifier);
    const sub=tokens.verified_account_subject;
    if (!sub || !tokens.scope?.split(/\s+/).includes(googleCalendarScope) || !tokens.refresh_token) throw new CalendarUnavailable();
    const refresh=encryptCalendarToken(config.authSecret,tokens.refresh_token);
    await inTransaction(getPool(config),async db=>{
      await assertCalendarPilot(db,actor);
      await db.query(`INSERT INTO workspace_google_connections
          (user_id,issuer,subject,account_subject,generation,access_encrypted,refresh_encrypted,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (user_id) DO UPDATE SET issuer=excluded.issuer,subject=excluded.subject,
          account_subject=excluded.account_subject,generation=excluded.generation,access_encrypted=excluded.access_encrypted,
          refresh_encrypted=excluded.refresh_encrypted,expires_at=excluded.expires_at,connected_at=now()`,
        [actor.userId,actor.issuer,actor.subject,sub,randomUUID(),encryptCalendarToken(config.authSecret,tokens.access_token),
          refresh,new Date(Date.now()+1000*(tokens.expires_in ?? 3600))]);
    });
    connected=true;
  } catch { /* No provider errors, OAuth payloads or credentials in redirects. */ }
  target.searchParams.set("google",connected?"connected":"error");
  const response=NextResponse.redirect(target);
  response.headers.set("Cache-Control","private, no-store");
  response.cookies.delete(loginCookie);
  return response;
}

export type CalendarConnection = {kind:"account"|"trip";accountSubject:string;generation:string};
export type CalendarContext = {
  actor:WorkspaceActor; pool:Pool; config:AuthConfig; session:AuthenticatedSession|null;
};

/** Forget only this planner's credentials. A Google-wide revocation could
 * also break a trip's independent grant. Never disconnect a newer login. */
export async function disconnectWorkspaceCalendar(context:CalendarContext,generation:string) {
  const {actor,pool}=context;
  return inTransaction(pool,async db=>{
    await assertCalendarPilot(db,actor);
    const removed=await db.query(`DELETE FROM workspace_google_connections
      WHERE user_id=$1 AND issuer=$2 AND subject=$3 AND generation=$4`,
      [actor.userId,actor.issuer,actor.subject,generation]);
    if(!removed.rowCount) throw new CalendarChanged();
    return {disconnected:true};
  });
}

export async function connectionFor(client:PoolClient,context:CalendarContext):Promise<CalendarConnection> {
  const {actor,session}=context;
  await assertCalendarPilot(client,actor);
  const current=await client.query<{account_subject:string;generation:string}>(`SELECT account_subject,generation
    FROM workspace_google_connections WHERE user_id=$1 AND issuer=$2 AND subject=$3 FOR SHARE`,
    [actor.userId,actor.issuer,actor.subject]);
  const account=current.rows[0];
  if(account) return {kind:"account",accountSubject:account.account_subject,generation:account.generation};
  // No silent cross-trip search for a connection. Only reuse the current
  // active membership's verified Calendar, under its original permissions.
  if(session && session.userId===actor.userId && session.issuer===actor.issuer && session.subject===actor.subject){
    const trip=await client.query<{account_subject:string;generation:string}>(`SELECT c.account_subject,c.connection_generation AS generation
      FROM calendar_connections c JOIN trip_members m ON m.trip_id=c.trip_id AND m.id=c.member_id
      JOIN trips t ON t.id=m.trip_id AND t.deleted_at IS NULL
      WHERE c.trip_id=$1 AND c.member_id=$2 AND c.provider='google_calendar' AND m.user_id=$3 AND m.status='active'
        AND c.account_subject IS NOT NULL AND c.connection_generation IS NOT NULL FOR SHARE OF c,m,t`,
      [session.tripId,session.memberId,actor.userId]);
    const linked=trip.rows[0];
    if(linked && (await getMemberPermissions(client,session.tripId,session.memberId)).canSyncCalendar)
      return {kind:"trip",accountSubject:linked.account_subject,generation:linked.generation};
  }
  throw new CalendarUnavailable();
}

export async function bearer(context:CalendarContext,connection:CalendarConnection) {
  const {pool,config,actor,session}=context;
  if(connection.kind==="trip") {
    if(!session) throw new CalendarUnavailable();
    try {return await getCalendarAccessToken(pool,config,session,connection);}
    catch {throw new CalendarUnavailable();}
  }
  const {rows}=await pool.query<{access_encrypted:string;refresh_encrypted:string;expires_at:Date}>(`
    SELECT access_encrypted,refresh_encrypted,expires_at FROM workspace_google_connections
    WHERE user_id=$1 AND generation=$2`,[actor.userId,connection.generation]);
  const row=rows[0];
  if(!row) throw new CalendarUnavailable();
  const unlock=(encrypted:string)=>{
    try {return decryptCalendarToken(config.authSecret,encrypted);}
    catch {throw new CalendarUnavailable(connection.generation);}
  };
  if(row.expires_at.getTime()>Date.now()+60_000) return unlock(row.access_encrypted);
  const response=await fetch("https://oauth2.googleapis.com/token",{
    method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},signal:AbortSignal.timeout(12_000),
    body:new URLSearchParams({client_id:config.googleClientId,client_secret:config.googleClientSecret,
      refresh_token:unlock(row.refresh_encrypted),grant_type:"refresh_token"}),
  });
  if(!response.ok) throw new CalendarUnavailable(connection.generation);
  const result=z.object({access_token:z.string().min(1),expires_in:z.number().int().positive().default(3600)})
    .safeParse(await response.json().catch(()=>null));
  if(!result.success) throw new CalendarUnavailable(connection.generation);
  const tokens=result.data;
  const updated=await pool.query(`UPDATE workspace_google_connections SET access_encrypted=$3,expires_at=$4
    WHERE user_id=$1 AND generation=$2`,[actor.userId,connection.generation,encryptCalendarToken(config.authSecret,tokens.access_token),
    new Date(Date.now()+tokens.expires_in*1000)]);
  if(!updated.rowCount) throw new CalendarChanged();
  return tokens.access_token;
}
