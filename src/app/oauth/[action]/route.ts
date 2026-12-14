import type { NextRequest } from "next/server";
import { getAuthConfig } from "@/lib/auth/config";
import { requireAuthenticatedSession, requireSameOrigin } from "@/lib/auth/web";
import { registerClient } from "@/lib/mcp/clients";
import { body, failure, json, limit, parseJson, requireValid, unique } from "@/lib/mcp/common";
import { consentCookie, startConsent, submitConsent } from "@/lib/mcp/consent";
import { exchange } from "@/lib/mcp/exchange";

type Context = {params:Promise<{action:string}>};

export async function GET(request:NextRequest, context:Context) {
  try {
    requireValid((await context.params).action==="authorize","invalid_request",405);
    const config=getAuthConfig();
    await limit(request,config,"authorize",60);
    return await startConsent(config,unique(request.nextUrl.searchParams));
  } catch (error) {return failure(error);}
}

export async function POST(request:NextRequest, context:Context) {
  try {
    const config=getAuthConfig(), { action }=await context.params;
    requireValid(["register","authorize","token","revoke"].includes(action));
    await limit(request,config,action,action==="register"?60:300);
    if (action==="register") {
      return json(await registerClient(config,parseJson(await body(request,"application/json"))),201);
    }
    const p=unique(new URLSearchParams(await body(request,"application/x-www-form-urlencoded")));
    if (action==="authorize") {
      requireSameOrigin(request,config);
      return await submitConsent(config,await requireAuthenticatedSession(request,config),request.cookies.get(consentCookie)?.value,p);
    }
    return await exchange(config,request,p,action==="revoke");
  } catch(error){return failure(error);}
}
