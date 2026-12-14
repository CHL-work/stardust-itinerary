import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { AuthConfig } from "@/lib/auth/config";
import type { AuthenticatedSession } from "@/lib/auth/repository";
import { constantTimeSecretMatches, createOpaqueToken } from "@/lib/auth/tokens";
import { getPool } from "@/lib/db/pool";
import { registered, permittedCallback } from "./clients";
import { digest, headers, resource, requireValid, scopes } from "./common";

export const consentCookie = "stardust.mcp-intent";
const intent = z.object({
  client_id:z.uuid(), response_type:z.literal("code"),
  redirect_uri:z.string().max(512).refine(permittedCallback),
  state:z.string().max(1100).optional(),
  code_challenge_method:z.literal("S256"),
  code_challenge:z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  resource:z.string().max(512).optional(), scope:z.string().max(150).optional(),
});

export async function startConsent(config:AuthConfig, params:Record<string,string>) {
  const parsed = intent.safeParse(params);
  requireValid(parsed.success);
  const data = parsed.data, client = await registered(config,data.client_id);
  requireValid(client.redirects.includes(data.redirect_uri));
  requireValid(data.resource === undefined || data.resource === resource(config), "invalid_target");
  const requested = data.scope?.trim().split(/\s+/) ?? scopes;
  requireValid(requested.every(s=>scopes.includes(s)) && requested.includes("trip:read"), "invalid_scope");
  const payload = Buffer.from(JSON.stringify({
    ...data, resource:resource(config), requested, nonce:createOpaqueToken(), expires:Date.now()+600000,
  })).toString("base64url");
  requireValid(payload.length < 3600);
  const response = NextResponse.redirect(new URL("/oauth/consent",config.appBaseUrl), { status:303, headers });
  response.cookies.set(consentCookie,payload+"."+digest(config,"intent",payload).toString("base64url"),{
    path:"/", httpOnly:true, sameSite:"lax", secure:config.appBaseUrl.protocol==="https:", maxAge:600,
  });
  return response;
}

export async function consentDetails(config:AuthConfig, session:AuthenticatedSession, cookie?:string) {
  requireValid(cookie && session.issuer !== "urn:stardust:guest");
  const [payload,sig] = cookie.split(".");
  requireValid(sig && constantTimeSecretMatches(sig,digest(config,"intent",payload).toString("base64url")));
  const data: z.infer<typeof intent> & {requested:string[]; nonce:string; expires:number} =
    JSON.parse(Buffer.from(payload,"base64url").toString());
  requireValid(data.expires>Date.now() && data.resource===resource(config));
  const client = await registered(config,data.client_id);
  requireValid(client.redirects.includes(data.redirect_uri));
  const trip = (await getPool(config).query<{name:string}>(
    "SELECT t.name FROM trips t JOIN trip_ai_settings s ON s.trip_id=t.id WHERE t.id=$1 AND s.enabled",[session.tripId])).rows[0];
  requireValid(trip);
  return {data,clientName:client.name,callbackOrigin:new URL(data.redirect_uri).origin,
    tripName:trip.name,canWrite:session.role!=="viewer" && data.requested.includes("trip:propose"),
    proof:digest(config,"consent",JSON.stringify([cookie,session.sessionId,session.userId,session.memberId,session.tripId,session.role,trip.name])).toString("base64url")};
}

export async function submitConsent(config:AuthConfig, session:AuthenticatedSession, cookie:string|undefined, p:Record<string,string>) {
  const {data,proof,tripName} = await consentDetails(config,session,cookie);
  requireValid(p.proof && constantTimeSecretMatches(proof,p.proof) && ["allow","deny"].includes(p.decision));
  const target = new URL(data.redirect_uri);
  if (p.decision === "deny") target.searchParams.set("error","access_denied");
  else {
    const code = createOpaqueToken();
    const scope = data.requested.filter(s=> s!=="trip:propose" || (session.role!=="viewer" && p.write==="yes")).join(" ");
    const result = await getPool(config).query(`
      INSERT INTO mcp_grants(id,client_id,user_id,trip_id,member_id,issuer,subject,resource,redirect_uri,scope,consent_hash,pkce,code_hash)
      SELECT $1,$2,u.id,m.trip_id,m.id,i.issuer,i.subject,$8,$9,$10,$11,$12,$13
      FROM trip_members m JOIN app_users u ON u.id=m.user_id JOIN oidc_identities i ON i.user_id=u.id
      JOIN trips t ON t.id=m.trip_id JOIN trip_ai_settings a ON a.trip_id=t.id
      JOIN auth_sessions s ON s.member_id=m.id AND s.trip_id=t.id AND s.user_id=u.id
      WHERE u.id=$3 AND m.trip_id=$4 AND m.id=$5 AND i.issuer=$6 AND i.subject=$7 AND m.status='active'
        AND u.suspended_at IS NULL AND a.enabled AND m.role=$16 AND t.name=$14 AND s.id=$15 AND s.revoked_at IS NULL
        AND s.expires_at>now() AND s.absolute_expires_at>now()
      FOR SHARE OF m,u,i,t,a,s ON CONFLICT DO NOTHING`,
      [randomUUID(),data.client_id,session.userId,session.tripId,session.memberId,session.issuer,session.subject,
       resource(config),data.redirect_uri,scope,digest(config,"nonce",data.nonce),data.code_challenge,digest(config,"code",code),tripName,session.sessionId,session.role]);
    requireValid(result.rowCount===1);
    target.searchParams.set("code",code);
  }
  target.searchParams.set("iss",config.appBaseUrl.origin);
  if(data.state!==undefined) target.searchParams.set("state",data.state);
  const response = NextResponse.redirect(target,{status:303,headers});
  response.cookies.delete(consentCookie);
  return response;
}
