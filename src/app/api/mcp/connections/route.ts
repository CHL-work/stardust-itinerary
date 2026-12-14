import type { NextRequest } from "next/server";
import { z } from "zod";
import { getAuthConfig } from "@/lib/auth/config";
import { requireAuthenticatedSession, requireSameOrigin } from "@/lib/auth/web";
import { getPool } from "@/lib/db/pool";
import { body, failure, json, parseJson, requireValid } from "@/lib/mcp/common";

export async function GET(request:NextRequest) {
  try {
    const config=getAuthConfig(), session=await requireAuthenticatedSession(request,config);
    requireValid(session.issuer!=="urn:stardust:guest","access_denied",403);
    const rows=await getPool(config).query<{id:string;name:string;trip:string;redirect_uri:string;scope:string}>(
      `SELECT g.id,c.name,t.name AS trip,g.redirect_uri,g.scope FROM mcp_grants g
       JOIN mcp_clients c ON c.id=g.client_id JOIN trips t ON t.id=g.trip_id
       JOIN trip_members m ON m.trip_id=g.trip_id AND m.id=g.member_id AND m.user_id=g.user_id AND m.status='active'
       WHERE g.user_id=$1 AND g.issuer=$2 AND g.subject=$3 AND g.revoked_at IS NULL AND g.expires_at>now()
       AND (g.access_until>now() OR g.refresh_hash IS NOT NULL) ORDER BY g.created_at DESC`,
      [session.userId,session.issuer,session.subject]);
    return json({connections: rows.rows.map(r=>({id:r.id,clientName:r.name,tripName:r.trip,
      callbackOrigin:new URL(r.redirect_uri).origin,canWrite:r.scope.split(" ").includes("trip:propose")}))});
  } catch(error) {return failure(error);}
}

export async function POST(request:NextRequest) {
  try {
    const config=getAuthConfig();
    requireSameOrigin(request,config);
    const session=await requireAuthenticatedSession(request,config);
    const parsed=z.object({ id:z.uuid() }).strict().safeParse(parseJson(await body(request,"application/json",512)));
    requireValid(parsed.success && session.issuer!=="urn:stardust:guest");
    await getPool(config).query("UPDATE mcp_grants SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL",
      [parsed.data.id,session.userId]);
    return json({ok:true});
  } catch(error){return failure(error);}
}
