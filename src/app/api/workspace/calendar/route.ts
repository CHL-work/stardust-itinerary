import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { isTripTimeZone } from "@/lib/app/trip-time-zone";
import { validTripDate } from "@/lib/app/trip-date-range";
import { getAuthConfig } from "@/lib/auth/config";
import { RateLimitError, SessionUnavailableError } from "@/lib/auth/errors";
import { enforceRateLimit } from "@/lib/auth/repository";
import { authenticatedSession, requireSameOrigin } from "@/lib/auth/web";
import { getPool } from "@/lib/db/pool";
import { body, parseJson, Invalid } from "@/lib/mcp/common";
import { requireWorkspaceActor } from "@/lib/workspace/auth";
import { CalendarChanged, CalendarUnavailable, disconnectWorkspaceCalendar } from "@/lib/workspace/calendar-connection";
import { commitCalendarChoice, listCalendarChoices, reviewCalendarChoice, reviewTripCalendarPreview } from "@/lib/workspace/calendar-import";

export const maxDuration=90;
const input=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("disconnect"),generation:z.uuid()}),
  z.strictObject({action:z.literal("list"),date:z.iso.date().refine(validTripDate),zone:z.string().max(80).refine(isTripTimeZone)}),
  z.strictObject({action:z.literal("trip-check"),previewToken:z.string().min(1).max(16000)}),
  z.strictObject({action:z.literal("check"),token:z.string().min(1).max(8192)}),
  z.strictObject({action:z.literal("commit"),token:z.string().min(1).max(8192)}),
]);
const respond=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"private, no-store",Vary:"Cookie"}});

export async function POST(request: NextRequest){
  try {
    const config=getAuthConfig();
    requireSameOrigin(request,config);
    const actor=await requireWorkspaceActor(request);
    if(!actor.pilot) return respond({error:"unavailable"},403);
    const payload=input.parse(parseJson(await body(request,"application/json",18_000)));
    const review=payload.action==="check" || payload.action==="trip-check";
    const pool=getPool(config);
    await enforceRateLimit(pool,config,{scope:review?"workspace-calendar-check":"workspace-calendar",
      maximum:review?30:180,key:actor.userId,userId:actor.userId,windowSeconds:3600});
    const ctx={actor,pool,config,session:await authenticatedSession(request,config)};
    switch(payload.action){
      case "disconnect": return respond(await disconnectWorkspaceCalendar(ctx,payload.generation));
      case "list": return respond(await listCalendarChoices(ctx,payload.date,payload.zone));
      case "check": return respond(await reviewCalendarChoice(ctx,payload.token));
      case "commit": return respond(await commitCalendarChoice(ctx,payload.token),201);
      case "trip-check": return respond(await reviewTripCalendarPreview(ctx,payload.previewToken));
    }
  } catch(error) {
    if(error instanceof SessionUnavailableError) return respond({error:"unavailable"},403);
    if(error instanceof CalendarUnavailable) return respond({error:"connect",generation:error.generation},409);
    if(error instanceof CalendarChanged) return respond({error:"stale"},409);
    if(error instanceof RateLimitError) return respond({error:"limit"},429);
    if(error instanceof z.ZodError || error instanceof Invalid) return respond({error:"invalid"},400);
    return respond({error:"retry"},503);
  }
}
