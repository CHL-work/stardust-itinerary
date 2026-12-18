import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AI_IMAGE_REQUEST_MAX_BYTES } from "@/lib/ai/image-types";
import { AppConflictError, AppForbiddenError, AppNotFoundError } from "@/lib/app/repository";
import { getAuthConfig } from "@/lib/auth/config";
import { RateLimitError, SessionUnavailableError } from "@/lib/auth/errors";
import { enforceRateLimit } from "@/lib/auth/repository";
import { requireSameOrigin } from "@/lib/auth/web";
import { getPool } from "@/lib/db/pool";
import { body, parseJson, Invalid, unique } from "@/lib/mcp/common";
import { requireWorkspaceActor } from "@/lib/workspace/auth";
import { readAssistant, runAssistant } from "@/lib/workspace/assistant";
import { AssistantError } from "@/lib/workspace/assistant-provider";

export const maxDuration=160;
const query=z.strictObject({conversationId:z.uuid().optional()});
const respond=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{
  "Cache-Control":"private, no-store",Vary:"Cookie","Referrer-Policy":"no-referrer",
}});

async function handle(request:NextRequest,write:boolean) {
  try {
    const config=getAuthConfig();
    if(write) requireSameOrigin(request,config);
    const actor=await requireWorkspaceActor(request);
    if(!actor.pilot) return respond({error:"unavailable"},403);
    const pool=getPool(config);
    await enforceRateLimit(pool,config,{scope:write?"workspace-ai-write":"workspace-ai-read",
      key:actor.userId,userId:actor.userId,maximum:write?20:90,windowSeconds:60});
    if(write) {
      const data=parseJson(await body(request,"application/json",AI_IMAGE_REQUEST_MAX_BYTES));
      return respond(await runAssistant(pool,actor,data,config.appBaseUrl));
    }
    const {conversationId}=query.parse(unique(request.nextUrl.searchParams));
    return respond(await readAssistant(pool,actor,conversationId));
  } catch(error) {
    if(error instanceof SessionUnavailableError || error instanceof AppForbiddenError) return respond({error:"unavailable"},403);
    if(error instanceof AppConflictError || error instanceof AppNotFoundError) return respond({error:"stale"},409);
    if(error instanceof AssistantError) {
      const status={stale:409,busy:409,limit:429,model:400,unavailable:403}[error.code];
      return respond({error:error.code},status);
    }
    if(error instanceof RateLimitError) return respond({error:"limit"},429);
    if(error instanceof z.ZodError || error instanceof Invalid) return respond({error:"invalid"},400);
    return respond({error:"retry"},503);
  }
}

export const GET=(request:NextRequest)=>handle(request,false);
export const POST=(request:NextRequest)=>handle(request,true);
