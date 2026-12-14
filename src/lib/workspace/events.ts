import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";

import { AppConflictError, AppForbiddenError, AppNotFoundError } from "@/lib/app/repository";
import { validTripDate, validTripDateRange } from "@/lib/app/trip-date-range";
import { isTripTimeZone } from "@/lib/app/trip-time-zone";
import { createOpaqueToken, isOpaqueToken } from "@/lib/auth/tokens";
import type { PersonalDraft, WorkspaceActor } from "./types";

const text = (max: number) => z.string().trim().max(max).refine(s => !s.includes("\0"));
const instant = z.iso.datetime({ offset: true }).refine(s => Number.isFinite(Date.parse(s)));
const date = z.iso.date().refine(validTripDate);
export const eventDraft = z.strictObject({
  title: text(240).refine(s => s.length > 0),
  itemType: z.enum(["activity", "meal", "lodging", "transport", "note"]),
  locationName: text(500).default(""),
  notes: text(4000).default(""),
  timeZone: z.string().max(80).refine(isTripTimeZone),
  allDay: z.boolean(),
  startsAt: instant.nullish(),
  endsAt: instant.nullish(),
  date: date.optional(),
  lastDate: date.optional(),
}).refine(draft => {
  if (draft.allDay) return !draft.startsAt && !draft.endsAt && !!draft.date
    && validTripDateRange(draft.date, draft.lastDate ?? draft.date);
  if (!draft.startsAt) return false;
  if (!draft.endsAt) return true;
  const elapsed = Date.parse(draft.endsAt) - Date.parse(draft.startsAt);
  return elapsed > 0 && elapsed <= 366 * 86_400_000;
});

const revision = z.int().positive();
const role = z.enum(["viewer", "editor"]);
const address = z.string().trim().toLowerCase().pipe(z.email().max(254));
const token = z.string().refine(isOpaqueToken);
export const eventAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), event: eventDraft }),
  z.strictObject({ action: z.literal("update"), id: z.uuid(), revision, event: eventDraft }),
  z.strictObject({ action: z.literal("delete"), id: z.uuid(), revision }),
  z.strictObject({ action: z.literal("invite"), id: z.uuid(), email: address, role: role.default("viewer") }),
  z.strictObject({ action: z.literal("revoke"), invitationId: z.uuid() }),
  z.strictObject({ action: z.literal("role"), invitationId: z.uuid(), role }),
  z.strictObject({ action: z.literal("respond"), invitationId: z.uuid(), status: z.enum(["accepted","declined"]), token: token.optional() }),
  z.strictObject({ action: z.literal("hide"), id: z.uuid(), hidden: z.boolean() }),
]);
type Action = z.infer<typeof eventAction>;

export function invitationHash(raw: string): Buffer {
  return createHash("sha256").update("personal-event-invite\0" + raw).digest();
}

function forbidden(): never { throw new AppForbiddenError("Event unavailable."); }
function stale(): never { throw new AppConflictError("The event changed. Refresh and try again."); }

/** Repeat the verified Google binding check in the transaction writing the event.
 * A guest, suspended user or stale identity cannot accept an email-bound invite. */
export async function checkActor(db: PoolClient, actor: WorkspaceActor, lock = false) {
  if (actor.issuer !== "https://accounts.google.com" || !actor.email.trim()) forbidden();
  const { rowCount } = await db.query(`
    SELECT 1 FROM app_users u JOIN oidc_identities i ON i.user_id=u.id
    WHERE u.id=$1 AND u.guest_expires_at IS NULL AND u.suspended_at IS NULL
      AND i.issuer=$2 AND i.subject=$3 AND lower(btrim(i.email_hint))=$4
    ${lock ? "FOR SHARE OF u,i" : ""}`,
    [actor.userId, actor.issuer, actor.subject, actor.email.trim().toLowerCase()]);
  if (!rowCount) forbidden();
  if (actor.pilot) {
    const pilot = await db.query(`SELECT 1 FROM workspace_pilots
      WHERE user_id=$1 AND issuer=$2 AND subject=$3 AND enabled ${lock ? "FOR SHARE" : ""}`,
      [actor.userId, actor.issuer, actor.subject]);
    if (!pilot.rowCount) forbidden();
  }
}

function values(draft: z.infer<typeof eventDraft>) {
  return [draft.title, draft.itemType, draft.locationName, draft.notes, draft.timeZone,
    draft.startsAt ?? null, draft.endsAt ?? null,
    draft.allDay ? draft.date : null, draft.allDay ? draft.lastDate ?? draft.date : null];
}

async function audit(db: PoolClient, actor: WorkspaceActor, id: string, action: Action["action"], invite?: string) {
  await db.query(`
    INSERT INTO personal_event_history (id,event_id,actor_user_id,revision,action,invitation_id,snapshot)
    SELECT $1,e.id,$2,e.revision,$3,$4,
      CASE WHEN i.id IS NULL THEN to_jsonb(e) ELSE to_jsonb(i)-'token_hash' END
    FROM personal_events e LEFT JOIN personal_event_invitations i ON i.id=$4 AND i.event_id=e.id
    WHERE e.id=$5`, [randomUUID(), actor.userId, action, invite, id]);
}

/** Use the caller's transaction so imports and their source receipt commit together. */
export async function createEvent(db: PoolClient, actor: WorkspaceActor, input: PersonalDraft) {
  if (!actor.pilot) forbidden();
  await checkActor(db, actor, true);
  const id = randomUUID();
  await db.query(`
    INSERT INTO personal_events (id,owner_user_id,title,item_type,location_name,notes,time_zone,
      starts_at,ends_at,starts_on,ends_on)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, actor.userId, ...values(eventDraft.parse(input))]);
  await audit(db, actor, id, "create");
  return { id };
}

async function inviteByEmail(db: PoolClient, actor: WorkspaceActor, action: Extract<Action,{action:"invite"}>, origin: URL) {
  if (action.email === actor.email.trim().toLowerCase()) forbidden();
  const { rows } = await db.query<{id:string;email:string;status:string}>(`
    SELECT id,email,status FROM personal_event_invitations
    WHERE event_id=$1 AND status<>'revoked' FOR UPDATE`, [action.id]);
  const prior = rows.find(row => row.email === action.email);
  if (prior?.status === "accepted") stale();
  if (!prior && rows.length >= 50) throw new AppConflictError("Remove an invitation before inviting another person.");
  // Regenerate with a new ID as well as a new token. A stale preview cannot accept a reissued grant.
  if (prior) {
    await db.query("UPDATE personal_event_invitations SET status='revoked',token_hash=NULL WHERE id=$1", [prior.id]);
    await audit(db, actor, action.id, "revoke", prior.id);
  }
  const id = randomUUID(), raw = createOpaqueToken();
  await db.query(`
    INSERT INTO personal_event_invitations (id,event_id,email,role,token_hash)
    VALUES ($1,$2,$3,$4,$5)`, [id, action.id, action.email, action.role, invitationHash(raw)]);
  await audit(db, actor, action.id, action.action, id);
  const url = new URL("/event-invite", origin);
  url.searchParams.set("invite", raw);
  // Same response for existing and new users. The recipient signs in before any read or write.
  return { id, url: url.href };
}

/** Lock the event before its invitations for edits, removal, permission changes and RSVPs. */
export async function changeEvent(db: PoolClient, actor: WorkspaceActor, input: unknown, origin: URL) {
  const action = eventAction.parse(input);
  if (action.action === "create") return createEvent(db, actor, action.event);
  await checkActor(db, actor, true);
  const id = "id" in action ? action.id : (await db.query<{event_id:string}>(
    "SELECT event_id FROM personal_event_invitations WHERE id=$1", [action.invitationId])).rows[0]?.event_id;
  if (!id) throw new AppNotFoundError("Invitation unavailable.");
  const current = (await db.query<{owner_user_id:string;revision:number}>(`
    SELECT e.owner_user_id,e.revision FROM personal_events e
    JOIN workspace_pilots p ON p.user_id=e.owner_user_id AND p.enabled
    JOIN app_users u ON u.id=p.user_id AND u.suspended_at IS NULL
    JOIN oidc_identities i ON i.issuer=p.issuer AND i.subject=p.subject AND i.user_id=p.user_id
    WHERE e.id=$1 AND e.deleted_at IS NULL FOR UPDATE OF e FOR SHARE OF p,u,i`, [id])).rows[0];
  if (!current) throw new AppNotFoundError("Event unavailable.");
  const organizer = current.owner_user_id === actor.userId && actor.pilot;
  if (action.action === "update" || action.action === "delete") {
    if (!organizer) {
      if (action.action === "delete") forbidden();
      const editor = await db.query(`
        SELECT 1 FROM personal_event_invitations
        WHERE event_id=$1 AND user_id=$2 AND status='accepted' AND role='editor' FOR SHARE`, [id, actor.userId]);
      if (!editor.rowCount) forbidden();
    }
    if (current.revision !== action.revision) stale();
    if (action.action === "update") {
      await db.query(`
        UPDATE personal_events SET title=$2,item_type=$3,location_name=$4,notes=$5,time_zone=$6,
          starts_at=$7,ends_at=$8,starts_on=$9,ends_on=$10,revision=revision+1,updated_at=now()
        WHERE id=$1`, [id, ...values(action.event)]);
    } else {
      await db.query("UPDATE personal_events SET deleted_at=now(),updated_at=now(),revision=revision+1 WHERE id=$1", [id]);
      await db.query(`
        UPDATE personal_event_invitations SET status='revoked',token_hash=NULL,hidden=false
        WHERE event_id=$1 AND status<>'revoked'`, [id]);
    }
    await audit(db, actor, id, action.action);
    return { id };
  }

  if (action.action === "invite") {
    if (!organizer) forbidden();
    return inviteByEmail(db, actor, action, origin);
  }

  if (action.action === "hide") {
    const grant = await db.query<{id:string}>(`
      UPDATE personal_event_invitations SET hidden=$3
      WHERE event_id=$1 AND user_id=$2 AND status='accepted' RETURNING id`, [id, actor.userId, action.hidden]);
    if (!grant.rowCount) forbidden();
    await audit(db, actor, id, "hide", grant.rows[0].id);
    return { id };
  }

  if (action.action === "respond") {
    const result = await db.query(`
      UPDATE personal_event_invitations SET status=$3,user_id=$4,token_hash=NULL,hidden=false
      WHERE id=$1 AND event_id=$2 AND (
        (status='pending' AND email=$5 AND expires_at>clock_timestamp() AND ($6::bytea IS NULL OR token_hash=$6))
        OR (status='accepted' AND user_id=$4 AND $3='declined' AND $6 IS NULL)
      )`, [action.invitationId, id, action.status, actor.userId,
        actor.email.trim().toLowerCase(), action.token ? invitationHash(action.token) : null]);
    if (!result.rowCount) forbidden();
  } else {
    if (!organizer) forbidden();
    const result = action.action === "role"
      ? await db.query(`UPDATE personal_event_invitations SET role=$3 WHERE id=$1 AND event_id=$2
          AND (status='accepted' OR (status='pending' AND expires_at>now()))`, [action.invitationId, id, action.role])
      : await db.query(`UPDATE personal_event_invitations SET status='revoked',token_hash=NULL,hidden=false
          WHERE id=$1 AND event_id=$2 AND status<>'revoked'`, [action.invitationId, id]);
    if (!result.rowCount) stale();
  }
  await audit(db, actor, id, action.action, action.invitationId);
  return { id };
}
