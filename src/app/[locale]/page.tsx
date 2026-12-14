import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";

import { AppShell } from "@/components/app-shell";
import { LocalePackScope } from "@/components/locale-pack-scope";
import { getMessages, isLocale, locales } from "@/lib/i18n";
import { localePack } from "@/lib/locale-packs";
import { getAuthConfig, isAuthConfigured } from "@/lib/auth/config";
import { getPool } from "@/lib/db/pool";
import { workspaceAccess } from "@/lib/workspace/auth";
import { resolveLocalePreference } from "@/lib/locale-preference-server";

export const dynamicParams = false;

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }));
}

export default async function LocalePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ day?: string; trip?: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) {
    notFound();
  }
  let access: "pilot" | "shared" | undefined;
  let initialDay: string | undefined;
  if (isAuthConfigured()) {
    const { session } = await resolveLocalePreference(await cookies(),locale);
    if (!session) redirect(`/trips/new?locale=${encodeURIComponent(locale)}`);
    const actor = await workspaceAccess(getPool(getAuthConfig()), session);
    if (actor) access = actor.pilot ? "pilot" : "shared";
    const query = await searchParams;
    if (query.trip === session.tripId && typeof query.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(query.day)) initialDay = query.day;
  }

  // Only this language's pack goes to the browser (JOB-085).
  return <LocalePackScope locale={locale} pack={localePack(locale)}><AppShell locale={locale} messages={getMessages(locale)} workspace={access} initialDay={initialDay} /></LocalePackScope>;
}
