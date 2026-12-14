import type { PoolClient } from "pg";

/** Includes the trip-free personal Calendar checker. Admission and attempts use
 * separate counters but the same advisory lock in the caller's transaction. */
export async function freeUsage(client: Pick<PoolClient, "query">, requestUserId?: string) {
  const workspace = (await client.query(
    "SELECT to_regclass('public.workspace_calendar_reviews') IS NOT NULL AS ready")).rows[0]?.ready;
  const requests = `SELECT actor_user_id,created_at FROM ai_requests request
      WHERE request.credential_source = 'free' AND request.status <> 'rejected'
      ${workspace ? "UNION ALL SELECT user_id,created_at FROM workspace_calendar_reviews WHERE credential_source='free'" : ""}`;
  const attempts = `SELECT NULL::uuid AS actor_user_id,created_at FROM ai_request_events
      WHERE event_type = 'provider.free.attempt.started'
      ${workspace ? "UNION ALL SELECT NULL::uuid,created_at FROM workspace_calendar_attempts" : ""}`;
  const usage = await client.query<{mine: number; hour: number; day: number}>(
    `SELECT count(*) FILTER (WHERE actor_user_id = $1
              AND created_at >= date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS mine,
            count(*) FILTER (WHERE created_at >= CURRENT_TIMESTAMP - interval '1 hour')::int AS hour,
            count(*) FILTER (WHERE created_at >= date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS day
       FROM (${requestUserId ? requests : attempts}) usage
      WHERE created_at >= CURRENT_TIMESTAMP - interval '1 day'`, [requestUserId ?? null]);
  return usage.rows[0] ?? {mine:0,hour:0,day:0};
}
