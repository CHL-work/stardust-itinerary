import { cookies } from "next/headers";
import { McpConsent, McpConsentUnavailable } from "@/components/mcp-consent";
import { getAuthConfig } from "@/lib/auth/config";
import { resolveLocalePreference } from "@/lib/locale-preference-server";
import { consentCookie, consentDetails } from "@/lib/mcp/consent";

export default async function ConsentPage() {
  const jar = await cookies();
  const { session, locale } = await resolveLocalePreference(jar);
  if (!session) return <McpConsentUnavailable locale={locale} signInHref="/api/auth/google/start" />;
  const details = await consentDetails(getAuthConfig(), session, jar.get(consentCookie)?.value).catch(()=>null);
  if (!details) return <McpConsentUnavailable locale={locale} />;
  return <McpConsent locale={locale} action="/oauth/authorize" offline={details.data.requested.includes("offline_access")} fields={{proof:details.proof}}
    clientName={details.clientName} tripName={details.tripName} callbackOrigin={details.callbackOrigin} canWrite={details.canWrite} />;
}
