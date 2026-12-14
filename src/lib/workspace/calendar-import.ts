import { timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { getMemberPermissions, inTransaction } from "@/lib/app/repository";
import { resolveEventTimeZones } from "@/lib/app/event-time-zones";
import { isTripTimeZone } from "@/lib/app/trip-time-zone";
import { hashOpaqueToken } from "@/lib/auth/tokens";
import type { CalendarSource } from "@/lib/calendar/import-contracts";
import { calendarDateMidnight, calendarSourceDigest, normalizeCalendarImportSource,
  verifyCalendarImportToken } from "@/lib/calendar/import-source";
import type { GoogleEvent } from "@/lib/calendar/repository";
import { createEvent, eventDraft } from "./events";
import { checkCalendarDuplicates } from "./calendar-ai";
import { bearer, CalendarChanged, CalendarUnavailable, connectionFor, type CalendarConnection, type CalendarContext } from "./calendar-connection";
import type { CalendarListing, ReviewedImport } from "./calendar-types";

const eventId=z.string().min(5).max(1024).regex(/^[a-zA-Z0-9_-]+$/);
const preview=z.strictObject({
  userId:z.uuid(),generation:z.uuid(),eventId,zone:z.string().max(80).refine(isTripTimeZone),
  digest:z.string().regex(/^[a-f0-9]{64}$/),stage:z.enum(["select","commit"]),expires:z.number(),
});
type Preview=z.infer<typeof preview>;
const seal=(secret:string,fields:Preview)=>{
  const raw=Buffer.from(JSON.stringify(fields)).toString("base64url");
  return raw+"."+hashOpaqueToken(secret,"personal-calendar-v1",raw).toString("base64url");
};
function open(context:CalendarContext,token:string,stage:Preview["stage"]){
  const [raw,sig,extra]=token.split(".");
  if(!raw||!sig||extra!==undefined) throw new CalendarChanged();
  const supplied=Buffer.from(sig,"base64url");
  const expected=hashOpaqueToken(context.config.authSecret,"personal-calendar-v1",raw);
  if(supplied.length!==expected.length || !timingSafeEqual(supplied,expected)) throw new CalendarChanged();
  const data=preview.parse(JSON.parse(Buffer.from(raw,"base64url").toString()));
  if(data.userId!==context.actor.userId || data.expires<=Date.now() || data.stage!==stage) throw new CalendarChanged();
  return data;
}

function shift(date:string,days:number) {
  return new Date(Date.parse(date)+days*86_400_000).toISOString().slice(0,10);
}
export function workspaceDraft(source:CalendarSource,zone:string) {
  const timeZone=resolveEventTimeZones({itemType:"activity",locationName:source.location,timeZones:source.timeZones},zone).departureTimeZone;
  return eventDraft.parse({
    itemType:"activity",title:source.title,locationName:source.location??"",allDay:source.allDay,
    ...(source.allDay ? {timeZone:zone,date:source.startDate,lastDate:shift(source.endDateExclusive!,-1)} :
      {timeZone,startsAt:source.startsAt,endsAt:source.endsAt}),
  });
}

const endpoint="https://www.googleapis.com/calendar/v3/calendars/primary/events";
const fields="id,summary,location,start,end,status,etag";
async function google(token:string,path:string,connection:CalendarConnection) {
  const res=await fetch(endpoint+path,{method:"GET",headers:{authorization:"Bearer "+token},
    redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15_000)});
  if(res.status===401 || res.status===403) throw new CalendarUnavailable(
    connection.kind==="account"?connection.generation:undefined);
  if(res.status===404 || res.status===410) throw new CalendarChanged();
  if(!res.ok) throw new Error("Calendar source unreachable.");
  return res.json();
}

async function linked(db:PoolClient, userId:string, account:string, ids:string[]){
  if(!ids.length) return new Set<string>();
  const result=await db.query<{provider_event_id:string}>(`
    SELECT provider_event_id FROM workspace_calendar_imports
      WHERE user_id=$1 AND account_subject=$2 AND provider_event_id=ANY($3::text[])
    UNION SELECT r.provider_event_id FROM calendar_import_receipts r
      JOIN trip_members m ON m.id=r.member_id AND m.trip_id=r.trip_id AND m.user_id=r.app_user_id AND m.status='active'
      WHERE r.app_user_id=$1 AND r.account_subject=$2 AND r.calendar_id='primary' AND r.provider_event_id=ANY($3::text[])
    UNION SELECT l.provider_event_id FROM calendar_event_links l
      JOIN trip_members m ON m.id=l.member_id AND m.trip_id=l.trip_id AND m.status='active'
      WHERE m.user_id=$1 AND l.account_subject=$2 AND l.calendar_id='primary' AND l.provider='google_calendar'
        AND l.provider_event_id=ANY($3::text[])`,[userId,account,ids]);
  return new Set(result.rows.map(row=>row.provider_event_id));
}

async function validate(db:PoolClient,context:CalendarContext,connection:CalendarConnection) {
  const current=await connectionFor(db,context);
  if(current.generation!==connection.generation || current.accountSubject!==connection.accountSubject ||
      current.kind!==connection.kind) throw new CalendarChanged();
}

export async function listCalendarChoices(context:CalendarContext,date:string,zone:string):Promise<CalendarListing>{
  const {pool,actor,config}=context;
  const connection=await inTransaction(pool,db=>connectionFor(db,context));
  const token=await bearer(context,connection);
  // The two UTC boundaries already encode the requested day. Request native
  // Google event zones consistently for both list and recheck.
  const params=new URLSearchParams({singleEvents:"true",orderBy:"startTime",maxResults:"250",
    timeMin:calendarDateMidnight(date,zone),timeMax:calendarDateMidnight(shift(date,1),zone),
    fields:"nextPageToken,items("+fields+")"});
  const response=await google(token,"?"+params,connection) as {items?:GoogleEvent[];nextPageToken?:string};
  const rows=response.items??[];
  const existing=await inTransaction(pool,async db=>{
    await validate(db,context,connection);
    return linked(db,actor.userId,connection.accountSubject,rows.map(r=>r.id));
  });
  let unsupported=0;
  const choices=rows.flatMap(row=>{
    if(row.status==="cancelled" || existing.has(row.id)) return [];
    try {
      const source=normalizeCalendarImportSource(row,eventId.parse(row.id),zone);
      if(source.allDay && (date<source.startDate! || date>=source.endDateExclusive!)) return [];
      workspaceDraft(source,zone);
      return [{source,token:seal(config.authSecret,{userId:actor.userId,generation:connection.generation,
        eventId:row.id,zone,digest:calendarSourceDigest(source,row.etag??null),stage:"select",expires:Date.now()+600_000})}];
    }catch{unsupported++;return [];}
  });
  return {choices,more:!!response.nextPageToken,unsupported,connection:connection.kind,
    ...(connection.kind==="account"?{generation:connection.generation}:{})};
}

async function recheck(context:CalendarContext,fields:Preview) {
  const connection=await inTransaction(context.pool,db=>connectionFor(db,context));
  if(connection.generation!==fields.generation) throw new CalendarChanged();
  const token=await bearer(context,connection);
  const row=await google(token,"/"+encodeURIComponent(fields.eventId)+"?fields=id,summary,location,status,etag,start,end",connection) as GoogleEvent;
  let source:CalendarSource;
  try {source=normalizeCalendarImportSource(row,fields.eventId,fields.zone);}
  catch {throw new CalendarChanged();}
  if(calendarSourceDigest(source,row.etag??null)!==fields.digest) throw new CalendarChanged();
  return {connection,source};
}

export async function reviewCalendarChoice(context:CalendarContext,token:string):Promise<ReviewedImport>{
  const {pool,config,actor}=context;
  const data=open(context,token,"select");
  const {connection,source}=await recheck(context,data);
  const advice=await checkCalendarDuplicates(pool,actor,source,data.zone);
  await inTransaction(pool,db=>validate(db,context,connection));
  return {source,advice,token:seal(config.authSecret,{...data,stage:"commit",expires:Date.now()+600_000})};
}

export async function commitCalendarChoice(context:CalendarContext,token:string) {
  const {actor,pool}=context;
  const data=open(context,token,"commit");
  const {connection,source}=await recheck(context,data);
  return inTransaction(pool,async db=>{
    await validate(db,context,connection);
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      [JSON.stringify(["workspace-google",actor.userId,connection.accountSubject,data.eventId])]);
    if((await linked(db,actor.userId,connection.accountSubject,[data.eventId])).size) throw new CalendarChanged();
    const event=await createEvent(db,actor,workspaceDraft(source,data.zone));
    await db.query(`INSERT INTO workspace_calendar_imports
        (user_id,account_subject,provider_event_id,event_id,source_digest) VALUES ($1,$2,$3,$4,$5)`,
      [actor.userId,connection.accountSubject,data.eventId,event.id,data.digest]);
    return event;
  });
}

/** Existing trip preview is already a signed read of a single Google item.
 * No permission to widen that trip's audience, link or change an event here. */
export async function reviewTripCalendarPreview(context:CalendarContext,token:string){
  const {actor,pool,session,config}=context;
  if(!session || session.userId!==actor.userId || session.subject!==actor.subject || session.issuer!==actor.issuer) throw new CalendarUnavailable();
  const data=verifyCalendarImportToken(config.authSecret,session,token);
  const permissions=await getMemberPermissions(pool,session.tripId,session.memberId);
  if(!permissions.canSyncCalendar || !permissions.canEditItinerary) throw new CalendarUnavailable();
  const {rowCount}=await pool.query(`SELECT 1 FROM calendar_connections c
    JOIN trip_ai_settings s ON s.trip_id=c.trip_id AND s.enabled
    WHERE c.trip_id=$1 AND c.member_id=$2 AND c.provider='google_calendar' AND c.account_subject=$3 AND c.connection_generation=$4`,
    [session.tripId,session.memberId,data.accountSubject,data.generation]);
  if(!rowCount) throw new CalendarChanged();
  return checkCalendarDuplicates(pool,actor,data.source,data.timeZone);
}
