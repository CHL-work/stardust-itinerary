import { NextRequest, NextResponse } from "next/server";
import { aiModelPreferencesInputSchema, getAiModelPreferences, saveAiModelPreferences } from "@/lib/ai/model-preferences";
import { apiError } from "@/lib/app/http";
import { getAuthConfig } from "@/lib/auth/config";
import { requireAuthenticatedSession, requireSameOrigin } from "@/lib/auth/web";
import { getPool } from "@/lib/db/pool";

type Context = { params: Promise<{ tripId: string }> };
const headers = { "Cache-Control": "private, no-store" };
function failure(error: unknown) {
  const response = apiError(error);
  response.headers.set("Cache-Control", headers["Cache-Control"]);
  return response;
}
export async function GET(request: NextRequest, { params }: Context) {
  try {
    const config = getAuthConfig();
    const session = await requireAuthenticatedSession(request, config);
    return NextResponse.json(await getAiModelPreferences(getPool(config), session, (await params).tripId), { headers });
  } catch (error) { return failure(error); }
}
export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const config = getAuthConfig();
    requireSameOrigin(request, config);
    const session = await requireAuthenticatedSession(request, config);
    const input = aiModelPreferencesInputSchema.parse(await request.json());
    return NextResponse.json(await saveAiModelPreferences(getPool(config), session, (await params).tripId, input), { headers });
  } catch (error) { return failure(error); }
}
