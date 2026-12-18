import type { PoolClient } from "pg";
import { z } from "zod";

import { resolveEventTimeZones } from "@/lib/app/event-time-zones";
import { AppInvalidInputError } from "@/lib/app/repository";
import { validTripDate } from "@/lib/app/trip-date-range";
import { destinationOnDate, type TripDestination } from "@/lib/app/trip-destinations";
import { isTripTimeZone } from "@/lib/app/trip-time-zone";
import { itineraryPatchSchema } from "@/lib/app/validation";
import { isOpaqueToken } from "@/lib/auth/tokens";
import { visibleAgendaEvents } from "@/lib/mcp/reads";
import { checkActor, invitationHash } from "./events";
import type { WorkspaceActor, WorkspaceData, WorkspaceEvent, WorkspaceInvitation, WorkspaceParticipant } from "./types";

const day = z.iso.date().refine(validTripDate);
export const agendaQuery = z.strictObject({
  from: day,
  to: day,
  zone: z.string().max(80).refine(isTripTimeZone),
  invite: z.string().refine(isOpaqueToken).optional(),
}).refine(q => q.to >= q.from && Date.parse(q.to) - Date.parse(q.from) <= 61 * 86_400_000);
type Query = z.infer<typeof agendaQuery>;

// Use literal dates for all-day events. Timed ranges are [start,end): a
// midnight finish must not silently add a visit to the following day.
export function agendaClock(zone: string) {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone: zone, month: "2-digit", day: "2-digit", year: "numeric" });
  function local(ms: number) {
    const parts = format.formatToParts(ms);
    const value = (name: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === name)!.value;
    return value("year").padStart(4,"0") + "-" + value("month") + "-" + value("day");
  }
  return (start: string | null, end: string | null, first: string, last = first) => {
    if (!start) return { allDay: true, date: first, lastDate: last };
    const date = local(Date.parse(start));
    return { allDay: false, date, lastDate: end ? local(Date.parse(end) - 1) : date };
  };
}

type PersonalRow = {
  id: string;
  title: string;
  itemType: WorkspaceEvent["itemType"];
  locationName: string;
  notes: string;
  revision: number;
  timeZone: string;
  startsAt: Date | null;
  endsAt: Date | null;
  date: string;
  lastDate: string;
  invitationId: string | null;
  role: WorkspaceEvent["role"];
  hidden: boolean;
  shared: boolean;
  participants: WorkspaceParticipant[] | null;
};

const maximum = 1500;
function checkSize(size: number) {
  if (size > maximum) throw new AppInvalidInputError("Too many events. Select a shorter date range.");
}

async function personal(db: PoolClient, actor: WorkspaceActor, q: Query, clock: ReturnType<typeof agendaClock>, result: WorkspaceData) {
  const { rows } = await db.query<PersonalRow>(`
    SELECT e.id,e.title,e.item_type AS "itemType",e.location_name AS "locationName",e.notes,e.revision,
           e.time_zone AS "timeZone",e.starts_at AS "startsAt",e.ends_at AS "endsAt",
           e.starts_on::text AS date,e.ends_on::text AS "lastDate",
           mine.id AS "invitationId",mine.hidden,coalesce(mine.role,'owner') AS role,
           EXISTS(SELECT 1 FROM personal_event_invitations a WHERE a.event_id=e.id AND
             (a.status='accepted' OR (a.status='pending' AND a.expires_at>now()))) AS shared,
           CASE WHEN e.owner_user_id=$1 AND $2 THEN (
             SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id',a.id,'email',a.email,'role',a.role,
               'status',CASE WHEN a.status='pending' AND a.expires_at<=now() THEN 'expired' ELSE a.status END
             ) ORDER BY a.created_at,a.id),'[]'::jsonb)
             FROM personal_event_invitations a WHERE a.event_id=e.id AND a.status<>'revoked'
           ) END AS participants
    FROM personal_events e
    JOIN workspace_pilots p ON p.user_id=e.owner_user_id AND p.enabled
    JOIN app_users owner_account ON owner_account.id=p.user_id AND owner_account.suspended_at IS NULL
    JOIN oidc_identities authorized ON authorized.issuer=p.issuer AND authorized.subject=p.subject AND authorized.user_id=p.user_id
    LEFT JOIN personal_event_invitations mine
      ON mine.event_id=e.id AND mine.user_id=$1 AND mine.status='accepted'
    WHERE e.deleted_at IS NULL AND ((e.owner_user_id=$1 AND $2) OR mine.id IS NOT NULL)
      AND ((e.starts_on<=$4::date AND e.ends_on>=$3::date)
        OR (e.starts_at < (($4::date + 1)::timestamp AT TIME ZONE $5)
          AND coalesce(e.ends_at,e.starts_at + interval '1 millisecond') > ($3::date::timestamp AT TIME ZONE $5)))
    LIMIT $6`, [actor.userId, actor.pilot, q.from, q.to, q.zone, maximum+1]);
  checkSize(rows.length);
  for (const { hidden, participants, invitationId, ...row } of rows) {
    const startsAt = row.startsAt?.toISOString() ?? null;
    const endsAt = row.endsAt?.toISOString() ?? null;
    (hidden ? result.hidden : result.events).push({
      ...row, startsAt, endsAt, ...clock(startsAt, endsAt, row.date, row.lastDate),
      endTimeZone: row.timeZone, source: "personal", status: "planned",
      ...(participants ? { participants } : {}),
      ...(invitationId ? { invitationId } : {}),
    });
  }
}

async function inbox(db: PoolClient, actor: WorkspaceActor, q: Query, clock: ReturnType<typeof agendaClock>) {
  // Inbox previews contain no notes, address, other participants or account ids.
  const result = await db.query<{
    id: string; eventId: string; matched: boolean; role: WorkspaceInvitation["role"];
    organizer: string; title: string; timeZone: string; startsAt: Date | null; endsAt: Date | null;
    date: string; lastDate: string;
  }>(`
    SELECT a.id,a.event_id AS "eventId",a.role,u.display_name AS organizer,e.title,e.time_zone AS "timeZone",
      e.starts_at AS "startsAt",e.ends_at AS "endsAt",e.starts_on::text AS date,e.ends_on::text AS "lastDate",
      coalesce(a.token_hash=$2,false) AS matched
    FROM personal_event_invitations a JOIN personal_events e ON e.id=a.event_id
    JOIN app_users u ON u.id=e.owner_user_id AND u.suspended_at IS NULL
    JOIN workspace_pilots p ON p.user_id=e.owner_user_id AND p.enabled
    JOIN oidc_identities authorized ON authorized.issuer=p.issuer AND authorized.subject=p.subject AND authorized.user_id=p.user_id
    WHERE a.status='pending' AND a.expires_at>now() AND a.email=$1 AND e.deleted_at IS NULL
    ORDER BY matched DESC,a.created_at DESC LIMIT 100`, [actor.email.trim().toLowerCase(), q.invite ? invitationHash(q.invite) : null]);
  return result.rows.map(row => {
    const startsAt = row.startsAt?.toISOString() ?? null;
    const endsAt = row.endsAt?.toISOString() ?? null;
    return { ...row, startsAt, endsAt, ...clock(startsAt, endsAt, row.date, row.lastDate) };
  });
}

type Trip = WorkspaceData["trips"][number] & {
  memberId: string;
  timeZone: string;
  destinations: TripDestination[];
};

// Reuse the itinerary projection's canonical and pending audience checks, not
// the separate owner-only approval exception. Re-check membership in the same
// statement. AI enablement and the current trip selection do not gate reads.
const tripRows = `${visibleAgendaEvents}
  SELECT e.id,e.revision,e.operation,
         e.patch - ARRAY['linkedExpense','viewerMemberIds'] AS patch,d.day_date::text AS date
  FROM events e
  JOIN trip_days d ON d.trip_id=$1 AND d.id::text=e.patch->>'tripDayId'
  JOIN trips t ON t.id=d.trip_id AND t.deleted_at IS NULL AND t.guest_expires_at IS NULL
  JOIN trip_members m ON m.trip_id=t.id AND m.id=$2 AND m.user_id=$3 AND m.status='active'
  WHERE d.day_date <= $5::date+2 AND
    (d.day_date >= $4::date-2 OR left(e.patch->>'endsAt',10) >= ($4::date-2)::text)
  LIMIT $6`;

// An old map URL may no longer be accepted. Ignore it as location evidence,
// rather than hiding an otherwise readable event from the calendar.
const maps = {mapUrl:true,departureMapUrl:true,destinationMapUrl:true} as const;
const tripMap = itineraryPatchSchema.pick(maps);
const tripEvent = itineraryPatchSchema.omit({...maps,linkedExpense:true, viewerMemberIds:true}).required({title:true});
async function overlays(db: PoolClient, actor: WorkspaceActor, q: Query, clock: ReturnType<typeof agendaClock>, result: WorkspaceData) {
  const trips = await db.query<Trip>(`
    SELECT t.id,t.name,m.id AS "memberId",t.starts_on::text AS "startsOn",t.ends_on::text AS "endsOn",
           t.time_zone AS "timeZone", (SELECT jsonb_agg(jsonb_build_object('name',d.name,'timeZone',d.time_zone,
             'startsOn',d.starts_on,'endsOn',d.ends_on) ORDER BY d.position)
             FROM trip_destinations d WHERE d.trip_id=t.id) AS destinations
    FROM trip_members m JOIN trips t ON t.id=m.trip_id
    WHERE m.user_id=$1 AND m.status='active' AND t.deleted_at IS NULL AND t.guest_expires_at IS NULL
    ORDER BY t.starts_on DESC,t.id`, [actor.userId]);
  const after = Date.parse(q.to) + 2 * 86_400_000, before = Date.parse(q.from) - 2 * 86_400_000;
  for (const trip of trips.rows) {
    result.trips.push({id:trip.id, name:trip.name, startsOn:trip.startsOn, endsOn:trip.endsOn});
    if (Date.parse(trip.startsOn) > after || Date.parse(trip.endsOn) < before) continue;
    const { rows } = await db.query<{
      id:string; revision:number; operation:string | null; patch:unknown; date:string;
    }>({name:"workspace-trip-events-v1",text:tripRows,values:[trip.id, trip.memberId, actor.userId, q.from, q.to, maximum+1]});
    checkSize(rows.length);
    for (const row of rows) {
      const parsed = tripEvent.safeParse(row.patch);
      if (!parsed.success) continue;
      const item = parsed.data, startsAt = item.startsAt ?? null, endsAt = item.endsAt ?? null;
      const dates = clock(startsAt, endsAt, row.date);
      if (dates.lastDate < q.from || dates.date > q.to) continue;
      const itemType = item.itemType ?? "activity";
      const evidence = tripMap.safeParse(row.patch);
      const zones = resolveEventTimeZones({ ...item, itemType, ...evidence.data }, trip.timeZone, destinationOnDate(trip.destinations,row.date)?.timeZone);
      const route = [item.departureLocationName, item.destinationLocationName].filter(Boolean).join(" → ");
      result.events.push({
        id: row.id, title: item.title, revision: row.revision, source: "trip", role: "viewer",
        tripId: trip.id, tripDate: row.date, tripName: trip.name, itemType,
        status: row.operation ? "pending" : item.status ?? "planned", ...dates, startsAt, endsAt,
        timeZone: zones.departureTimeZone, endTimeZone: zones.arrivalTimeZone,
        ...evidence.data, isFlight: zones.isFlight,
        departureLocationName: item.departureLocationName, destinationLocationName: item.destinationLocationName,
        locationName: route || item.locationName || "", notes: item.notes ?? "",
        shared: item.visibility !== "private", private: item.visibility === "private",
      });
      checkSize(result.events.length);
    }
  }
}

export async function readAgenda(db: PoolClient, actor: WorkspaceActor, query: Query): Promise<WorkspaceData> {
  const q = agendaQuery.parse(query);
  await checkActor(db, actor);
  const clock = agendaClock(q.zone);
  const result: WorkspaceData = {
    pilot: actor.pilot, invitations: await inbox(db, actor, q, clock), events: [], hidden: [], trips: [],
  };
  await personal(db, actor, q, clock, result);
  if (actor.pilot) await overlays(db, actor, q, clock, result);
  result.events.sort((a,b) => a.date.localeCompare(b.date) || (a.startsAt ?? "").localeCompare(b.startsAt ?? "")
    || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return result;
}
