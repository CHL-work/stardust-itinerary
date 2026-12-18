import { NextRequest, NextResponse } from "next/server";

import { apiError } from "@/lib/app/http";
import { getAuthConfig } from "@/lib/auth/config";
import { enforceRateLimit } from "@/lib/auth/repository";
import { requireSameOrigin } from "@/lib/auth/web";
import { getPool } from "@/lib/db/pool";
import { body, Invalid, parseJson, transaction, unique } from "@/lib/mcp/common";
import { readAgenda } from "@/lib/workspace/agenda";
import { requireWorkspaceActor } from "@/lib/workspace/auth";
import { changeEvent } from "@/lib/workspace/events";
import { changeHome, readHome } from "@/lib/workspace/home";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

function failure(error: unknown) {
  const response = error instanceof Invalid
    ? NextResponse.json({ error: "Invalid request." }, { status: error.status })
    : apiError(error);
  for (const [name,value] of Object.entries(headers)) response.headers.set(name,value);
  return response;
}

export async function GET(request: NextRequest) {
  try {
    const config = getAuthConfig(), pool = getPool(config);
    const actor = await requireWorkspaceActor(request);
    const params = unique(request.nextUrl.searchParams);
    await enforceRateLimit(pool, config, { scope:"workspace-read", key:actor.userId, maximum:120, windowSeconds:60 });
    const result = await transaction(pool, async db => {
      const agenda = await readAgenda(db, actor, {
        from: params.from, to: params.to, zone: params.zone, invite: params.invite,
      });
      return actor.pilot ? { ...agenda, home: await readHome(db, actor) } : agenda;
    });
    return NextResponse.json(result, { headers });
  } catch (error) { return failure(error); }
}

export async function POST(request: NextRequest) {
  try {
    const config = getAuthConfig(), pool = getPool(config);
    requireSameOrigin(request, config);
    const actor = await requireWorkspaceActor(request);
    await enforceRateLimit(pool, config, { scope:"workspace-change", key:actor.userId, maximum:60, windowSeconds:60 });
    const input = parseJson(await body(request, "application/json", 32_768));
    const result = input && typeof input === "object" && "action" in input && input.action === "home"
      ? await transaction(pool, db => changeHome(db, actor, input))
      : await transaction(pool, db => changeEvent(db, actor, input, config.appBaseUrl));
    return NextResponse.json(result, { headers });
  } catch (error) { return failure(error); }
}
