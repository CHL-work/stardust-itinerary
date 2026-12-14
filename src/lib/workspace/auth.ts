import type { Pool } from "pg";
import type { NextRequest } from "next/server";
import { accountCookieName, verifyAccountOnboarding } from "@/lib/auth/account-session";
import { getAuthConfig } from "@/lib/auth/config";
import { SessionUnavailableError } from "@/lib/auth/errors";
import { authenticatedSession } from "@/lib/auth/web";
import { getPool } from "@/lib/db/pool";

type Principal = { userId: string; issuer: string; subject: string };
const google = "https://accounts.google.com";

// No trust in client email, trip role, operator eligibility or an invitation URL.
// Google identities store only verified email claims. Invitation access never
// implies pilot access, and still needs a per-event authorization check.
export async function workspaceAccess(pool: Pool, principal: Principal | null) {
  if (principal?.issuer !== google) return null;
  const result = await pool.query<{ email: string; pilot: boolean; invited: boolean }>(
    `SELECT lower(trim(i.email_hint)) AS email,
            EXISTS (SELECT 1 FROM workspace_pilots p WHERE p.user_id=u.id
              AND p.issuer=i.issuer AND p.subject=i.subject AND p.enabled) AS pilot,
            EXISTS (SELECT 1 FROM personal_event_invitations a
              JOIN personal_events e ON e.id=a.event_id AND e.deleted_at IS NULL
              JOIN workspace_pilots p ON p.user_id=e.owner_user_id AND p.enabled
              JOIN app_users organizer ON organizer.id=p.user_id AND organizer.suspended_at IS NULL
              JOIN oidc_identities owner_google ON owner_google.issuer=p.issuer
                AND owner_google.subject=p.subject AND owner_google.user_id=p.user_id
              WHERE (a.status='pending' AND a.email=lower(trim(i.email_hint)) AND a.expires_at>now()
                AND (a.user_id IS NULL OR a.user_id=u.id))
              OR (a.status='accepted' AND a.user_id=u.id)) AS invited
       FROM app_users u JOIN oidc_identities i ON i.user_id=u.id
       WHERE u.id=$1 AND i.issuer=$2 AND i.subject=$3 AND u.suspended_at IS NULL
         AND u.guest_expires_at IS NULL AND i.email_hint IS NOT NULL`,
    [principal.userId, principal.issuer, principal.subject],
  );
  const row = result.rows[0];
  if (!row?.email || (!row.pilot && !row.invited)) return null;
  return { userId: principal.userId, issuer: principal.issuer, subject: principal.subject,
    email: row.email, pilot: row.pilot };
}

export async function requireWorkspaceActor(request: NextRequest) {
  const config = getAuthConfig(), pool = getPool(config);
  const principal = await authenticatedSession(request, config)
    ?? await verifyAccountOnboarding(pool, config, request.cookies.get(accountCookieName)?.value);
  const actor = await workspaceAccess(pool, principal);
  if (!actor) throw new SessionUnavailableError();
  return actor;
}
