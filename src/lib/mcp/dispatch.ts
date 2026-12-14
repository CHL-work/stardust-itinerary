import { z } from "zod";
import type { PoolClient } from "pg";
import type { AuthConfig } from "@/lib/auth/config";
import { AppConflictError, AppForbiddenError, AppInvalidInputError, AppNotFoundError } from "@/lib/app/repository";
import { lockCurrentTripActor, type TripActor } from "@/lib/app/trip-authorization";
import { getPool } from "@/lib/db/pool";
import { digest, requireValid, resource, transaction, Invalid } from "./common";
import { callChange, changeTools } from "./changes";
import { callRead, readTools } from "./reads";
import { denied, errorResponse, handshake, result, type Rpc } from "./protocol";

type Actor = TripActor & {grantId:string; scope:string};
async function identify(db:PoolClient,config:AuthConfig,hash:Buffer,lock:boolean) {
  const found=await db.query<Actor>(`
    SELECT g.id AS "grantId",g.trip_id AS "tripId",g.member_id AS "memberId",g.user_id AS "userId",m.role,g.scope
    FROM mcp_grants g
    JOIN app_users u ON u.id=g.user_id AND u.suspended_at IS NULL AND u.guest_expires_at IS NULL
    JOIN oidc_identities i ON i.user_id=g.user_id AND i.issuer=g.issuer AND i.subject=g.subject
    JOIN trip_members m ON m.user_id=g.user_id AND m.id=g.member_id AND m.trip_id=g.trip_id AND m.status='active'
    JOIN trips t ON t.id=g.trip_id AND t.deleted_at IS NULL AND t.guest_expires_at IS NULL
    JOIN trip_ai_settings a ON a.trip_id=g.trip_id AND a.enabled
    WHERE g.access_hash=$1 AND g.revoked_at IS NULL AND g.resource=$2 AND g.issued_at IS NOT NULL
      AND g.access_until>clock_timestamp() AND g.expires_at>clock_timestamp()
    ${lock?"FOR SHARE OF t,m,u,i,a,g":""}`,[hash,resource(config)]);
  const actor=found.rows[0];
  requireValid(actor && actor.scope.split(" ").includes("trip:read"), "invalid_token",401);
  return actor;
}

// Stable JSON across client retries, even when an object has different key order.
function stable(value:unknown,depth=0):string {
  requireValid(depth<20);
  if (Array.isArray(value)) return "["+value.map(v=>stable(v,depth+1)).join(",")+"]";
  if (!value || typeof value!=="object") return JSON.stringify(value);
  return "{"+Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)
    .map(([k,v])=>JSON.stringify(k)+":"+stable(v,depth+1)).join(",")+"}";
}
async function writeOnce(db:PoolClient,config:AuthConfig,actor:Actor,name:string,args:Record<string,unknown>) {
  const requestId=z.uuid().parse(args.requestId);
  const key=[actor.tripId,actor.memberId,actor.userId,requestId];
  const hash=digest(config,"receipt",stable([name,args]));
  const old=(await db.query("SELECT digest,result FROM mcp_receipts WHERE trip_id=$1 AND member_id=$2 AND user_id=$3 AND request_id=$4",key)).rows[0];
  if(old) {
    if(!hash.equals(old.digest)) throw new AppConflictError("Request ID reused.");
    return {...old.result,replayed:true};
  }
  const answer=await callChange(db,actor,name,args);
  await db.query(`INSERT INTO mcp_receipts(trip_id,member_id,user_id,request_id,grant_id,digest,result)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,[...key,actor.grantId,hash,answer]);
  return answer;
}
const call=z.object({name:z.string().max(96),arguments:z.record(z.string(),z.unknown()).default({})});
function toolError(rpc:Rpc,latest:boolean,text:string) {
  return result(rpc,latest,{isError:true,content:[{type:"text",text}]});
}

export async function dispatch(config:AuthConfig,token:string,rpc:Rpc,latest:boolean) {
  const hash=digest(config,"access",token);
  const pool=getPool(config);
  try {
    return await transaction(pool,async db=>{
      const input=rpc.method==="tools/call" ? call.safeParse(rpc.params) : null;
      const mutation=input?.success && changeTools.some(t=>t.name===input.data.name);
      if(mutation) await lockCurrentTripActor(db,await identify(db,config,hash,false));
      const actor=await identify(db,config,hash,true);
      const early=handshake(rpc,latest);
      if(early) return early;
      const canWrite=actor.role!=="viewer" && actor.scope.split(" ").includes("trip:propose");
      if(rpc.method==="tools/list") {
        const tools=[...readTools,...(canWrite ? changeTools : [])].map(t=>({
          ...t,securitySchemes:[{type:"oauth2",scopes:t.annotations.readOnlyHint?["trip:read"]:["trip:read","trip:propose"]}],
        }));
        return result(rpc,latest,{tools});
      }
      if(!input) return errorResponse(rpc.id,-32601,"Method not found");
      if(!input.success) return errorResponse(rpc.id,-32602,"Expected a tool name and arguments");
      const {name,arguments:args}=input.data;
      if(mutation ? !canWrite : !readTools.some(t=>t.name===name))
        return errorResponse(rpc.id,-32602,"Tool not available");
      const answer=mutation ? await writeOnce(db,config,actor,name,args) : await callRead(db,actor,name,args);
      const text=JSON.stringify(answer);
      if(Buffer.byteLength(text)>262144) throw new AppInvalidInputError("Reduce the page size.");
      return result(rpc,latest,{content:[{type:"text",text}]});
    });
  } catch(error) {
    // Errors leave the transaction before being converted to protocol results.
    if(error instanceof Invalid && error.status===401) return denied(config);
    if(error instanceof AppConflictError) return toolError(rpc,latest,"Conflict. Re-read the latest state and revisions. Use a new requestId for a changed request.");
    if(error instanceof AppNotFoundError || error instanceof AppForbiddenError)
      return toolError(rpc,latest,"Item unavailable or permission denied.");
    if(error instanceof z.ZodError) return toolError(rpc,latest,"Check required fields and formats against the tool schema.");
    if(error instanceof AppInvalidInputError || error instanceof Invalid)
      return toolError(rpc,latest,"Check IDs, trip dates, audiences, paid amount and splits, or use a smaller page. No changes saved.");
    return errorResponse(rpc.id,-32603,"Temporary error. Retry the same requestId.");
  }
}
