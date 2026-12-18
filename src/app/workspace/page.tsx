import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { WorkspaceFrame } from "@/components/workspace-frame";
import { LocalePackScope } from "@/components/locale-pack-scope";
import { getAuthConfig, isAuthConfigured } from "@/lib/auth/config";
import { getPool } from "@/lib/db/pool";
import { resolveLocalePreference } from "@/lib/locale-preference-server";
import { localePack } from "@/lib/locale-packs";
import { workspaceAccess } from "@/lib/workspace/auth";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";

export const dynamic = "force-dynamic";
export default async function WorkspacePage({searchParams}:{searchParams: Promise<{ locale?: string }>}) {
  const { locale, session, account } = await resolveLocalePreference(await cookies(), (await searchParams).locale);
  if (!isAuthConfigured()) redirect("/");
  const access = await workspaceAccess(getPool(getAuthConfig()), session ?? account);
  const copy = workspaceMessages(locale);
  if (!access) return <main className="planner-signin">
    <h1>{copy.sharedWithMe}</h1>
    <form action="/api/auth/google/start" method="get">
      <input type="hidden" name="workspace" value="1" />
      <button className="primary-button" type="submit">{copy.inviteLogin}</button>
    </form>
    <Link className="ghost-button" href={session ? "/"+locale : "/trips/new"}>{session ? copy.backToTrip : copy.createTrip}</Link>
  </main>;
  return <LocalePackScope locale={locale} pack={localePack(locale)}>
    <WorkspaceFrame key={access.userId} locale={locale} pilot={access.pilot} currentTripId={session?.tripId ?? null}
      displayName={session?.displayName ?? account?.displayName ?? copy.home} />
  </LocalePackScope>;
}
