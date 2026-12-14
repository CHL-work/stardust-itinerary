import { NextRequest, NextResponse } from "next/server";

import { apiError } from "@/lib/app/http";
import { getAuthConfig } from "@/lib/auth/config";
import { revokeSession } from "@/lib/auth/repository";
import { accountCookieName, clearAccountCookie, verifyAccountOnboarding } from "@/lib/auth/account-session";
import { authCookieNames } from "@/lib/auth/web";
import {
  clearSessionCookie,
  requireAuthenticatedSession,
  requireSameOrigin,
} from "@/lib/auth/web";
import { getPool } from "@/lib/db/pool";

export async function POST(request: NextRequest) {
  try {
    const config = getAuthConfig();
    requireSameOrigin(request, config);
    const pool = getPool(config);
    const accountToken = request.cookies.get(accountCookieName)?.value;
    if (accountToken) {
      const account = await verifyAccountOnboarding(pool, config, accountToken);
      if (account) await pool.query(
        "UPDATE auth_account_sessions SET consumed_at=now() WHERE id=$1 AND user_id=$2 AND consumed_at IS NULL",
        [account.accountSessionId, account.userId],
      );
    }
    if (!accountToken || request.cookies.has(authCookieNames.session)) {
      const session = await requireAuthenticatedSession(request, config);
      await revokeSession(pool, session.sessionId, session.userId);
    }
    const response = NextResponse.json({ signedOut: true });
    clearSessionCookie(response, config);
    clearAccountCookie(response, config);
    return response;
  } catch (error) {
    return apiError(error);
  }
}
