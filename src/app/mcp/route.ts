import type { NextRequest } from "next/server";
import { getAuthConfig } from "@/lib/auth/config";
import { body, failure, json, limit, requireValid } from "@/lib/mcp/common";
import { dispatch } from "@/lib/mcp/dispatch";
import { checkVersion, denied, errorResponse, modern, requestSchema } from "@/lib/mcp/protocol";

// Stateless Streamable HTTP: a single JSON result per call, no backchannel.
export function GET() {
  return json({error:"method_not_allowed"},405,{Allow:"POST"});
}

export async function POST(request:NextRequest) {
  try {
    const config=getAuthConfig(), origin=request.headers.get("origin");
    requireValid(origin===null || config.allowedOrigins.has(origin),"forbidden",403);
    const token=/^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get("authorization")??"")?.[1];
    if(!token) return denied(config);
    await limit(request,config,"rpc",1200);
    const raw=await body(request,"application/json",131072);
    let data:unknown;
    try {data=JSON.parse(raw);} catch {return errorResponse(undefined,-32700,"Invalid JSON",400);}
    const parsed=requestSchema.safeParse(data);
    if(!parsed.success) return errorResponse(undefined,-32600,"Invalid request",400);
    const error=checkVersion(request,parsed.data);
    if(error) return error;
    return await dispatch(config,token,parsed.data,request.headers.get("mcp-protocol-version")===modern);
  } catch(error){return failure(error);}
}
