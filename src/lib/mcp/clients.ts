import { randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import type { AuthConfig } from "@/lib/auth/config";
import { createOpaqueToken } from "@/lib/auth/tokens";
import { getPool } from "@/lib/db/pool";
import { digest, requireValid, scopes } from "./common";

// No client-supplied metadata document, icon or callback is fetched by the server.
// Require exact registration and exact reuse, including port, path and case.
export function permittedCallback(value: string) {
  if (!URL.canParse(value) || /[\\?#\s]/.test(value)) return false;
  const url = new URL(value);
  if (url.username || url.password || url.href !== value) return false;
  if (url.protocol === "http:" && ["127.0.0.1","[::1]","localhost"].includes(url.hostname))
    return Boolean(url.port) && /^\/[A-Za-z0-9_./-]*$/.test(url.pathname);
  if (url.protocol !== "https:" || url.port) return false;
  if (url.hostname === "chatgpt.com") return /^\/(connector_platform_oauth_redirect|connector\/oauth\/[\w-]+)$/.test(url.pathname);
  if (url.hostname === "claude.ai" || url.hostname === "claude.com") return url.pathname === "/api/mcp/auth_callback";
  return /^oauth-redirect(?:-sandbox|-test)?\.googleusercontent\.com$/.test(url.hostname)
    && /^\/[ra]\/[\w.-]+$/.test(url.pathname);
}

const registration = z.object({
  redirect_uris: z.array(z.string().max(512).refine(permittedCallback)).min(1).max(10),
  client_name: z.string().trim().min(1).max(100).regex(/^[^\p{Cc}\p{Cf}]+$/u).default("MCP client"),
  token_endpoint_auth_method: z.enum(["none","client_secret_basic","client_secret_post"]).default("none"),
  grant_types: z.array(z.enum(["authorization_code","refresh_token"])).optional(),
  response_types: z.array(z.literal("code")).optional(),
});

export async function registerClient(config: AuthConfig, input: unknown) {
  const parsed = registration.safeParse(input);
  requireValid(parsed.success, "invalid_client_metadata");
  const data = parsed.data;
  requireValid(!data.grant_types || data.grant_types.includes("authorization_code"), "invalid_client_metadata");
  const id = randomUUID(), secret = data.token_endpoint_auth_method === "none" ? undefined : createOpaqueToken();
  const pool = getPool(config);
  await pool.query("DELETE FROM mcp_clients c WHERE created_at < now()-interval '90 days' AND NOT EXISTS (SELECT 1 FROM mcp_grants WHERE client_id=c.id)");
  await pool.query("INSERT INTO mcp_clients(id,name,redirects,method,secret_hash) VALUES ($1,$2,$3,$4,$5)",
    [id,data.client_name,data.redirect_uris,data.token_endpoint_auth_method,secret ? digest(config,"secret",secret) : null]);
  return { ...data, client_id: id, ...(secret && {client_secret:secret,client_secret_expires_at:0}),
    scope: scopes.join(" "), client_id_issued_at: Math.floor(Date.now()/1000) };
}

export async function registered(config: AuthConfig, id: string) {
  requireValid(z.uuid().safeParse(id).success, "invalid_client",401);
  const row = (await getPool(config).query<{id:string;name:string;redirects:string[];method:string;secret_hash:Buffer|null}>(
    "SELECT id,name,redirects,method,secret_hash FROM mcp_clients WHERE id=$1",[id])).rows[0];
  requireValid(row, "invalid_client",401);
  return row;
}

export async function authenticateClient(config: AuthConfig, request: Request, p: Record<string,string>) {
  const auth = request.headers.get("authorization");
  let id = p.client_id, secret = p.client_secret;
  if (auth !== null) {
    requireValid(/^Basic [A-Za-z0-9+/=]+$/i.test(auth) && !secret,"invalid_client",401);
    const [basicId,basicSecret] = Buffer.from(auth.slice(6),"base64").toString().split(":");
    requireValid(!id || id === basicId,"invalid_client",401);
    id = basicId;
    secret = basicSecret;
  }
  const client = await registered(config,id);
  const method = auth ? "client_secret_basic" : secret ? "client_secret_post" : "none";
  requireValid(client.method === method && (!client.secret_hash ||
    (secret && timingSafeEqual(client.secret_hash,digest(config,"secret",secret)))), "invalid_client",401);
  return id;
}
