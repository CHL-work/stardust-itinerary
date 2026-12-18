import type { Pool, PoolClient } from "pg";
import { withFreeAiCredential, withUserAiCredential } from "@/lib/ai/credential-context";
import { readAiCredentialSecret } from "@/lib/ai/credentials";
import { modelProvider, registryEffort } from "@/lib/ai/effort";
import { freeAiSettings, generateWithFreeModel, listAvailableFreeModels } from "@/lib/ai/free-model";
import { freeUsage } from "@/lib/ai/free-usage";
import { generateWithGemini } from "@/lib/ai/gemini";
import { withAiImageFacts } from "@/lib/ai/image-context";
import { extractAiImageFacts } from "@/lib/ai/image-extraction";
import { prepareAiImages } from "@/lib/ai/image-input";
import { AI_IMAGE_EXTRACTION_BUDGET_MS } from "@/lib/ai/image-types";
import { ownKeyModels } from "@/lib/ai/own-key-model";
import { toolFreeClaude } from "@/lib/ai/trip-destination-models";
import { toolFreeCodex } from "@/lib/ai/trip-destination-provider";
import { inTransaction } from "@/lib/app/repository";
import { FREE_MODEL, normalizeRetiredModelId, type KeyedModelProvider } from "@/lib/app/types";
import { assistantOutput, instructions, type Ask } from "./assistant-prompt";
import type { AssistantState } from "./assistant-contract";
import { checkActor } from "./events";
import type { WorkspaceActor } from "./types";

export class AssistantError extends Error {
  constructor(public code:"model"|"busy"|"stale"|"limit"|"unavailable") { super(code); }
}

export async function requirePilot(db:PoolClient,actor:WorkspaceActor) {
  if (!actor.pilot) throw new AssistantError("unavailable");
  await checkActor(db,actor,true);
}

async function account(db:PoolClient, actor:WorkspaceActor) {
  await requirePilot(db, actor);
  const keys = await db.query<{provider:KeyedModelProvider;revision:string}>(
    "SELECT provider,updated_at::text AS revision FROM user_ai_credentials WHERE user_id=$1 AND validated_at IS NOT NULL",
    [actor.userId]);
  const preferences = await db.query<{show_free_models:boolean;last_chat_model:string|null;last_free_model:string|null}>(
    "SELECT show_free_models,last_chat_model,last_free_model FROM account_ai_preferences WHERE user_id=$1",[actor.userId]);
  return {keys:keys.rows, prefs:preferences.rows[0]};
}

type Choices = Pick<AssistantState, "models"|"freeModels"|"model"|"freeModel">;

// UI reconnects poll while a turn is running. Avoid re-opening every KMS
// ciphertext at each poll. A positive probe is keyed by account AND revision
// and is for display only. An actual call always opens the selected key anew.
const readiness = new Map<string,number>();
async function usable(pool:Pool,userId:string,key:{provider:KeyedModelProvider;revision:string}) {
  const id=JSON.stringify([userId,key.provider,key.revision]);
  if ((readiness.get(id) ?? 0)>Date.now()) return true;
  const ok=Boolean(await readAiCredentialSecret(pool,userId,key.provider));
  if(ok) {
    if(readiness.size>=128) readiness.clear();
    readiness.set(id,Date.now()+30_000);
  }
  return ok;
}

export async function plannerChoices(pool:Pool,actor:WorkspaceActor):Promise<Choices> {
  const initial=await inTransaction(pool,db=>account(db,actor));
  // Secret store calls must never run under a database lock. No decrypted value
  // is retained, cached, or sent to the client. Check key versions afterwards.
  const checks=await Promise.all(initial.keys.map(async row =>
    await usable(pool,actor.userId,row) ? row : null));
  const current = await inTransaction(pool,db=>account(db,actor));
  const active=current.keys.filter(k=>checks.some(other=>other?.provider===k.provider && other.revision===k.revision));
  const models=ownKeyModels(active.map(k=>k.provider));
  const freeModels:string[]=[];
  const free=freeAiSettings().enabled && (!models.length || current.prefs?.show_free_models);
  if (free) {
    const available=await listAvailableFreeModels({signal:AbortSignal.timeout(10000)}).catch(()=>null);
    if (available) {
      freeModels.push(...available.models.map(m=>m.id));
      if (freeModels.length) models.push(FREE_MODEL);
    }
  }
  const saved=normalizeRetiredModelId(current.prefs?.last_chat_model);
  // A missing named free model must not preselect a paid provider while free
  // choices are visible, even during a catalog outage. The UI requests a choice.
  const model=free && saved===FREE_MODEL ? FREE_MODEL : models.find(id=>id===saved) ?? models[0] ?? null;
  return {models, freeModels, model, freeModel:model===FREE_MODEL ? current.prefs?.last_free_model ?? freeModels[0] ?? null : null};
}

export async function reserveFree(db:PoolClient,userId?:string) {
  const settings=freeAiSettings();
  if (!settings.enabled) throw new AssistantError("model");
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('stardust-guest-free-ai', 0))");
  const usage = await freeUsage(db,userId);
  if (usage.hour>=settings.hourly || usage.day>=settings.daily || (userId && usage.mine>=settings.perUserDaily)) {
    throw new AssistantError("limit");
  }
}

export async function runPersonalProvider(pool:Pool, actor:WorkspaceActor, ask:Ask, prompt:string) {
  const timeoutMs=85_000;
  const model=ask.model;
  if (model===FREE_MODEL) {
    if (ask.images?.length) throw new AssistantError("model");
    const result = await withFreeAiCredential(()=>generateWithFreeModel({
      prompt, selectedModel:ask.freeModel, responseJsonSchema:assistantOutput, maxOutputTokens:6144, signal:AbortSignal.timeout(timeoutMs),
      beforeAttempt:()=>inTransaction(pool,async db=>{
        await requirePilot(db,actor);
        await reserveFree(db);
        await db.query("INSERT INTO workspace_ai_attempts(user_id,request_id) VALUES ($1,$2)",[actor.userId,ask.requestId]);
      }),
    }));
    return {text:result.text,usage:result,effectiveModel:result.model,secrets:undefined};
  }
  const provider=modelProvider(model);
  const key=await readAiCredentialSecret(pool,actor.userId,provider);
  if (!key) throw new AssistantError("model");
  const effort=ask.effort ?? registryEffort(model) ?? undefined;
  return withUserAiCredential({ source:"own", provider, apiKey:key.apiKey, vertex:key.vertex,
    ...(key.vertexExpress ? {vertexExpress:true} : {}) },async()=>{
    // Personal images and the extraction are ephemeral, never stored in a
    // trip or conversation. Neither the planner nor chat history sees bytes.
    const extraction=ask.images?.length ? await extractAiImageFacts({
      model, images:await prepareAiImages(ask.images), locale:ask.locale, signal:AbortSignal.timeout(AI_IMAGE_EXTRACTION_BUDGET_MS),
    }) : null;
    if(extraction) {
      await inTransaction(pool,async db=>{
        await requirePilot(db,actor);
        const active=await db.query(`UPDATE workspace_ai_turns SET input_tokens=$3,output_tokens=$4,cached_input_tokens=$5
          WHERE user_id=$1 AND request_id=$2 AND status='started'
          AND EXISTS (SELECT 1 FROM user_ai_credentials WHERE user_id=$1 AND provider=$6 AND validated_at IS NOT NULL)`,
          [actor.userId,ask.requestId,extraction.inputTokens,extraction.outputTokens,extraction.cachedInputTokens,provider]);
        if(!active.rowCount) throw new AssistantError("stale");
      });
      prompt=withAiImageFacts(prompt,extraction.facts);
    }
    const signal=AbortSignal.timeout(timeoutMs);
    const generate = async () => {
      if(provider==="openai") return toolFreeCodex({instructions,model,effort:effort??"low",prompt,
        outputSchema:assistantOutput,signal,timeoutMs,responseLimit:32768});
      if(provider==="anthropic") return {...await toolFreeClaude(model,prompt,assistantOutput,signal,effort),effectiveModel:model};
      const result=await generateWithGemini({model,parts:[{text:prompt}],responseJsonSchema:assistantOutput,signal,
        thinkingLevel:effort,maxOutputTokens:8192});
      return {text:result.text,usage:result,effectiveModel:model};
    };
    const result=await generate();
    const total=(key:"inputTokens"|"outputTokens"|"cachedInputTokens")=>{
      const first=extraction?.[key],second=result.usage[key];
      return first==null && second==null ? null : (first??0)+(second??0);
    };
    return {text:result.text,effectiveModel:result.effectiveModel,secrets:extraction?.secrets,
      usage:{inputTokens:total("inputTokens"),outputTokens:total("outputTokens"),cachedInputTokens:total("cachedInputTokens")}};
  });
}
