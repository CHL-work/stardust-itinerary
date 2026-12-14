import type { NextRequest } from "next/server";
import { getAuthConfig } from "@/lib/auth/config";
import { requireWorkspaceActor } from "@/lib/workspace/auth";
import { startWorkspaceCalendar } from "@/lib/workspace/calendar-connection";

export async function GET(request:NextRequest) {
  try {
    const actor=await requireWorkspaceActor(request);
    if(actor.pilot) return startWorkspaceCalendar(getAuthConfig(),actor,request.nextUrl.searchParams.get("date"));
  } catch { /* Same answer for disabled or inaccessible. */ }
  return new Response(null,{status:403,headers:{"Cache-Control":"private, no-store"}});
}
