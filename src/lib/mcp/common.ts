import { NextResponse, type NextRequest } from "next/server";
import type { Pool, PoolClient } from "pg";
import type { AuthConfig } from "@/lib/auth/config";
import { RateLimitError, SessionUnavailableError } from "@/lib/auth/errors";
import { enforceRateLimit } from "@/lib/auth/repository";
import { hashOpaqueToken } from "@/lib/auth/tokens";
import { trustedClientAddress } from "@/lib/auth/web";
import { getPool } from "@/lib/db/pool";

export const scopes = ["trip:read", "trip:propose", "offline_access"];
export const resource = (config: AuthConfig) => config.appBaseUrl.origin + "/mcp";
export const digest = (config: AuthConfig, purpose: string, value: string) =>
  hashOpaqueToken(config.authSecret, "mcp:" + purpose, value);
export const headers = {
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
};
export function json(data: unknown, status = 200, extra?: Record<string, string>) {
  return NextResponse.json(data, { status, headers: { ...headers, ...extra } });
}
export class Invalid extends Error {
  constructor(public code = "invalid_request", public status = 400) { super(code); }
}
export function requireValid(value: unknown, code?: string, status?: number): asserts value {
  if (!value) throw new Invalid(code, status);
}

export function failure(error: unknown) {
  if (error instanceof RateLimitError) return json({ error: "slow_down" }, 429, { "Retry-After": String(error.retryAfterSeconds) });
  if (error instanceof SessionUnavailableError) return json({ error: "access_denied" }, 403);
  if (error instanceof Invalid) return json({ error: error.code }, error.status);
  return json({ error: "temporarily_unavailable" }, 503);
}

export async function limit(request: NextRequest, config: AuthConfig, group: string, maximum: number, seconds = 60) {
  await enforceRateLimit(getPool(config), config, {
    scope: "mcp-" + group, key: trustedClientAddress(request), maximum, windowSeconds: seconds,
  });
}

export async function body(request: Request, contentType: string, max = 16384) {
  requireValid(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === contentType, "invalid_request", 415);
  requireValid(Number(request.headers.get("content-length")) <= max, "invalid_request", 413);
  const reader = request.body?.getReader();
  requireValid(reader);
  const bytes = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > max) {
      await reader.cancel();
      throw new Invalid("invalid_request", 413);
    }
    bytes.push(value);
  }
  return Buffer.concat(bytes).toString("utf8");
}

export function parseJson(raw: string): unknown {
  try { return JSON.parse(raw); } catch { throw new Invalid(); }
}

export function unique(params: URLSearchParams) {
  requireValid(new Set(params.keys()).size === params.size);
  return Object.fromEntries(params);
}

export async function transaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query("SET LOCAL lock_timeout = '4s'");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
