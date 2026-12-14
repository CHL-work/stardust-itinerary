import { createHash } from "node:crypto";
import type { AuthConfig } from "@/lib/auth/config";
import { createOpaqueToken, isOpaqueToken } from "@/lib/auth/tokens";
import { getPool } from "@/lib/db/pool";
import { authenticateClient } from "./clients";
import { digest, json, requireValid, resource, transaction } from "./common";

const lifetime = 3600;

export async function exchange(config:AuthConfig, request:Request, p:Record<string,string>, revoke=false) {
  const clientId = await authenticateClient(config,request,p);
  const pool = getPool(config);
  if (revoke) {
    requireValid(p.token);
    await pool.query("UPDATE mcp_grants SET revoked_at=now() WHERE client_id=$1 AND (refresh_hash=$2 OR access_hash=$3) AND revoked_at IS NULL",
      [clientId,digest(config,"refresh",p.token),digest(config,"access",p.token)]);
    return json({});
  }
  requireValid(p.resource===undefined || p.resource===resource(config),"invalid_target");
  const refresh = p.grant_type==="refresh_token";
  requireValid(refresh || p.grant_type==="authorization_code","unsupported_grant_type");
  const credential = refresh ? p.refresh_token : p.code;
  requireValid(credential && isOpaqueToken(credential),"invalid_grant");
  const fingerprint = digest(config,refresh?"refresh":"code",credential);
  return transaction(pool,async db=>{
    const row = (await db.query<{id:string;scope:string;redirect_uri:string;pkce:string;issued_at:Date|null;valid:boolean}>(
      `SELECT id,scope,redirect_uri,pkce,issued_at,created_at>now()-interval '2 minutes' AS valid
       FROM mcp_grants WHERE client_id=$1 AND resource=$2 AND revoked_at IS NULL AND expires_at>now()
         AND ${refresh?"refresh_hash":"code_hash"}=$3 FOR UPDATE`,
      [clientId,resource(config),fingerprint])).rows[0];
    if (!row) {
      // A rotated refresh token is never valid again. Reuse revokes this family.
      if(refresh) await db.query(`UPDATE mcp_grants SET revoked_at=now() WHERE client_id=$1 AND revoked_at IS NULL
        AND id=(SELECT grant_id FROM mcp_spent_refresh WHERE digest=$2)`,[clientId,fingerprint]);
      return json({error:"invalid_grant"},400);
    }
    if (refresh) {
      requireValid(row.issued_at && row.scope.split(" ").includes("offline_access"),"invalid_grant");
      requireValid(!p.scope || p.scope === row.scope,"invalid_scope");
      await db.query("INSERT INTO mcp_spent_refresh(digest,grant_id) VALUES ($1,$2)",[fingerprint,row.id]);
    } else {
      requireValid(p.redirect_uri===row.redirect_uri && /^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier)
        && createHash("sha256").update(p.code_verifier).digest("base64url")===row.pkce,"invalid_grant");
      if(row.issued_at) {
        await db.query("UPDATE mcp_grants SET revoked_at=now() WHERE id=$1",[row.id]);
        return json({error:"invalid_grant"},400);
      }
      requireValid(row.valid,"invalid_grant");
    }
    const access = createOpaqueToken();
    const next = row.scope.split(" ").includes("offline_access") ? createOpaqueToken() : undefined;
    const until = (await db.query<{seconds:number}>(`UPDATE mcp_grants SET issued_at=coalesce(issued_at,now()),
      access_hash=$1,access_until=least(expires_at,now()+make_interval(secs => $2)),refresh_hash=$3 WHERE id=$4
      RETURNING floor(extract(epoch FROM access_until-now()))::int AS seconds`,
    [digest(config,"access",access),lifetime,next ? digest(config,"refresh",next) : null,row.id])).rows[0];
    return json({access_token:access,token_type:"Bearer",expires_in:until.seconds,refresh_token:next,scope:row.scope});
  });
}
