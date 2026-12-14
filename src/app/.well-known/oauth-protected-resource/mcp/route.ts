import { getAuthConfig } from "@/lib/auth/config";
import { json, resource, scopes } from "@/lib/mcp/common";

export const dynamic = "force-dynamic";
export function GET() {
  const config = getAuthConfig();
  return json({ resource: resource(config), authorization_servers: [config.appBaseUrl.origin],
    scopes_supported: scopes, bearer_methods_supported: ["header"],
  }, 200, { "Access-Control-Allow-Origin": "*" });
}
