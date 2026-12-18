import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { withAiRequestSlot } from "@/lib/ai/concurrency";
import { readAiInstructions } from "@/lib/ai/custom-instructions";
import { aiImageMessages } from "@/lib/ai/image-i18n";
import { modelProvider, registryEffort } from "@/lib/ai/effort";
import { inTransaction } from "@/lib/app/repository";
import { FREE_MODEL } from "@/lib/app/types";
import { isoToWallTime } from "@/lib/app/zoned-event-time";
import { readAgenda } from "./agenda";
import { changeEvent } from "./events";
import { askSchema, parseAssistant, plannerPrompt, storedDraft, type Ask, type Draft, type History } from "./assistant-prompt";
import { AssistantError, plannerChoices, requirePilot, reserveFree, runPersonalProvider } from "./assistant-provider";
import type { AssistantState, AssistantTurn } from "./assistant-contract";
import type { WorkspaceActor, WorkspaceEvent } from "./types";
import { shiftDay } from "./ui-calendar";

export const assistantRequest = z.union([
  askSchema,
  z.strictObject({action:z.enum(["apply","dismiss"]), requestId:z.uuid()}),
]);
export type AssistantRequest = z.infer<typeof assistantRequest>;
type TurnRow = Omit<AssistantTurn,"createdAt"|"drafts"> & {createdAt: Date; drafts: Draft[]};
type Choices = Awaited<ReturnType<typeof plannerChoices>>;

export async function readAssistant(pool:Pool,actor:WorkspaceActor,id?:string,
  options?: Choices):Promise<AssistantState> {
  const choices = options ?? await plannerChoices(pool,actor);
  return inTransaction(pool,async db=>{
    await requirePilot(db,actor);
    const sessions=await db.query<{id:string;title:string;updatedAt:Date}>(`
      SELECT conversation_id AS id, (array_agg(left(prompt,96) ORDER BY created_at))[1] AS title,
        max(created_at) AS "updatedAt"
      FROM workspace_ai_turns WHERE user_id=$1 AND subject=$2
      GROUP BY conversation_id ORDER BY max(created_at) DESC LIMIT 50`,[actor.userId,actor.subject]);
    const conversations=sessions.rows.map(s=>({...s,updatedAt:s.updatedAt.toISOString()}));
    const conversationId=id ?? conversations[0]?.id ?? null;
    const messages=await db.query<TurnRow>(`
      SELECT request_id AS "requestId",prompt,answer,coalesce(effective_model,free_model,model) AS model,
        created_at AS "createdAt",review,drafts,
        CASE WHEN status='started' AND created_at<now()-interval '3 minutes' THEN 'failed' ELSE status END AS status
      FROM workspace_ai_turns WHERE user_id=$1 AND subject=$2 AND conversation_id=$3
      ORDER BY created_at DESC LIMIT 24`,[actor.userId,actor.subject,conversationId]);
    const turns=messages.rows.reverse().map(row=>({...row,createdAt:row.createdAt.toISOString(),
      drafts:row.drafts.map(({action,event})=>({action,event}))}));
    return {...choices,conversationId,conversations,turns};
  });
}

// A conversation can cross models. Never include paid history, saved
// instructions, locations or account data when the user switches to Free AI.
async function context(db:PoolClient,actor:WorkspaceActor,ask:Ask) {
  const free=ask.model===FREE_MODEL;
  const previous=await db.query<History>(`SELECT left(prompt,1200) AS prompt,left(answer,1400) AS answer,review
    FROM workspace_ai_turns WHERE user_id=$1 AND subject=$2 AND conversation_id=$3
      AND status='succeeded' AND credential_source=$4 ORDER BY created_at DESC LIMIT 6`,
    [actor.userId,actor.subject,ask.conversationId,free?"free":"own"]);
  const history=previous.rows.reverse();
  if (free) return {prompt:plannerPrompt(ask,[],history,""),rows:[]};
  const now=new Date();
  const today=isoToWallTime(now.toISOString(),ask.zone).slice(0,10);
  const nearby=new Map<string,WorkspaceEvent>();
  for (const anchor of new Set([ask.date,today])) {
    const range={from:shiftDay(anchor,-3),to:shiftDay(anchor,3),zone:ask.zone};
    const {events}=await readAgenda(db,actor,range);
    for(const event of events) {
      if(event.status==="cancelled") continue;
      nearby.set([event.source,event.tripId,event.id].join(":"),event);
    }
  }
  const enabled = await db.query<{trip_id:string}>(`SELECT trip_id FROM trip_ai_settings WHERE enabled AND trip_id=ANY($1::uuid[])`,
    [[...new Set([...nearby.values()].flatMap(e=>e.tripId ? [e.tripId] : []))]]);
  const allowed=new Set(enabled.rows.map(r=>r.trip_id));
  const distance=(event:WorkspaceEvent)=>Math.min(Math.abs(Date.parse(event.date)-Date.parse(today)),
    Math.abs(Date.parse(event.date)-Date.parse(ask.date)));
  const rows=[...nearby.values()].filter(e=>e.source==="personal" || (e.tripId && allowed.has(e.tripId)))
    .sort((a,b)=>distance(a)-distance(b)).slice(0,48);
  const {instructions}=await readAiInstructions(db,actor.userId);
  return {prompt:plannerPrompt(ask,rows,history,instructions,now),rows};
}

async function reserve(db: PoolClient, actor:WorkspaceActor, ask:Ask, choices:Choices) {
  await requirePilot(db,actor);
  const user=actor.userId;
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('planner-ai:' || $1,0))",[user]);
  const digest=createHash("sha256").update(JSON.stringify(ask)).digest("hex");
  const existing=await db.query<{digest:string;subject:string}>(
    "SELECT digest,subject FROM workspace_ai_turns WHERE user_id=$1 AND request_id=$2",[user,ask.requestId]);
  if (existing.rows[0]) {
    if(existing.rows[0].digest!==digest || existing.rows[0].subject!==actor.subject) throw new AssistantError("stale");
    return null;
  }
  if (!choices.models.includes(ask.model) || (ask.freeModel && !choices.freeModels.includes(ask.freeModel))) {
    throw new AssistantError("model");
  }
  await db.query(`UPDATE workspace_ai_turns SET status='failed'
    WHERE user_id=$1 AND status='started' AND created_at<now()-interval '3 minutes'`,[user]);
  if ((await db.query("SELECT 1 FROM workspace_ai_turns WHERE user_id=$1 AND status='started'",[user])).rowCount) {
    throw new AssistantError("busy");
  }
  const free=ask.model===FREE_MODEL;
  const provider=ask.model===FREE_MODEL ? "kilo" : modelProvider(ask.model);
  if (free) {
    await reserveFree(db,user);
  } else if (!(await db.query(`SELECT 1 FROM user_ai_credentials
    WHERE user_id=$1 AND provider=$2 AND validated_at IS NOT NULL FOR SHARE`,[user,provider])).rowCount) {
    throw new AssistantError("model");
  }
  const session=await context(db,actor,ask);
  await db.query(`INSERT INTO workspace_ai_turns
    (user_id,request_id,conversation_id,subject,digest,prompt,model,free_model,provider,credential_source,status,effort)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'started',$11)`,
    [user,ask.requestId,ask.conversationId,actor.subject,digest,ask.prompt || aiImageMessages(ask.locale).saved,ask.model,ask.freeModel??null,provider,
      free?"free":"own",ask.model===FREE_MODEL ? null : ask.effort??registryEffort(ask.model)]);
  // This is a picker preference only, independent of shared funding or routine checks.
  if (!free || ask.freeModel) {
    await db.query(`INSERT INTO account_ai_preferences (user_id,last_chat_model,last_free_model,picker_revision)
      VALUES ($1,$2,$3,1) ON CONFLICT (user_id) DO UPDATE SET
      last_chat_model=excluded.last_chat_model,last_free_model=excluded.last_free_model,
      picker_revision=account_ai_preferences.picker_revision+1,updated_at=now()
      WHERE (account_ai_preferences.last_chat_model,account_ai_preferences.last_free_model)
        IS DISTINCT FROM (excluded.last_chat_model,excluded.last_free_model)`,[user,ask.model,ask.freeModel??null]);
  }
  return session;
}

async function askAssistant(pool:Pool,actor:WorkspaceActor,ask:Ask,choices:Choices) {
  const session=await inTransaction(pool,db=>reserve(db,actor,ask,choices));
  if(!session) return false;
  try {
    const result=await runPersonalProvider(pool,actor,ask,session.prompt);
    const parsed=parseAssistant(result.text,ask,session.rows,result.secrets);
    await inTransaction(pool,async db=>{
      await requirePilot(db,actor);
      const {usage}=result;
      await db.query(`UPDATE workspace_ai_turns SET status='succeeded',answer=$3,drafts=$4,review=$5,
        effective_model=$6,input_tokens=$7,output_tokens=$8,cached_input_tokens=$9
        WHERE user_id=$1 AND request_id=$2 AND status='started'`,
        [actor.userId,ask.requestId,parsed.answer,JSON.stringify(parsed.drafts),parsed.drafts.length?"pending":null,
          result.effectiveModel,usage.inputTokens,usage.outputTokens,usage.cachedInputTokens]);
    });
  } catch (error) {
    await pool.query("UPDATE workspace_ai_turns SET status='failed' WHERE user_id=$1 AND request_id=$2 AND status='started'",
      [actor.userId,ask.requestId]);
    if(error instanceof AssistantError) throw error;
  }
  return true;
}

async function review(db: PoolClient, actor:WorkspaceActor, command:Exclude<AssistantRequest,Ask>, origin:URL) {
  await requirePilot(db,actor);
  const {rows}=await db.query<{conversation_id:string;drafts:Draft[];review:string|null}>(`
    SELECT conversation_id,drafts,review FROM workspace_ai_turns
    WHERE user_id=$1 AND subject=$2 AND request_id=$3 AND status='succeeded' FOR UPDATE`,
    [actor.userId,actor.subject,command.requestId]);
  const row=rows[0];
  const result=command.action==="apply" ? "applied":"dismissed";
  if(!row || !row.review) throw new AssistantError("stale");
  if(row.review===result) return row.conversation_id;
  if(row.review!=="pending") throw new AssistantError("stale");
  const ids:string[]=[];
  if(command.action==="apply"){
    const drafts=z.array(storedDraft).min(1).max(12).parse(row.drafts);
    const edits=drafts.flatMap(d=>d.action==="update"?[d.id]:[]).sort();
    if(edits.length) {
      // Invitation changes lock the event first. A separate statement after
      // this lock sees any sharing change committed while waiting.
      const locked=await db.query(`SELECT id FROM personal_events WHERE id=ANY($1::uuid[]) AND owner_user_id=$2
        AND deleted_at IS NULL ORDER BY id FOR UPDATE`,[edits,actor.userId]);
      if(locked.rowCount!==edits.length || (await db.query(`SELECT 1 FROM personal_event_invitations
        WHERE event_id=ANY($1::uuid[]) AND (status='accepted' OR (status='pending' AND expires_at>now()))`,[edits])).rowCount) {
        throw new AssistantError("stale");
      }
    }
    for(const draft of drafts) {
      const event=await changeEvent(db,actor,draft,origin);
      if(!("id" in event)) throw new AssistantError("stale");
      ids.push(event.id);
    }
  }
  await db.query(`UPDATE workspace_ai_turns SET review=$3, reviewed_at=now(), result_ids=$4
    WHERE user_id=$1 AND request_id=$2`,[actor.userId,command.requestId,result,ids]);
  return row.conversation_id;
}

export async function runAssistant(pool:Pool,actor:WorkspaceActor,raw:unknown,origin:URL) {
  const command=assistantRequest.parse(raw);
  if(command.action==="ask") {
    const choices=await plannerChoices(pool,actor);
    const changed=await withAiRequestSlot(()=>askAssistant(pool,actor,command,choices));
    if (changed) {
      choices.model=command.model;
      choices.freeModel=command.freeModel??null;
    }
    return readAssistant(pool,actor,command.conversationId,choices);
  }
  const id=await inTransaction(pool,db=>review(db,actor,command,origin));
  return readAssistant(pool,actor,id);
}
