import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getAuthConfig, isAuthConfigured } from "@/lib/auth/config";
import { workspaceAccess } from "@/lib/workspace/auth";
import { getPool } from "@/lib/db/pool";
import { resolveLocalePreference } from "@/lib/locale-preference-server";

export default async function Home({ searchParams }: {searchParams:Promise<{trip?:string}>}) {
  const { locale, session, account } = await resolveLocalePreference(await cookies());
  if ((session || account) && (await searchParams).trip !== "1") {
    const access = await workspaceAccess(getPool(getAuthConfig()), session ?? account);
    if (access?.pilot || (access && !session)) redirect("/workspace");
  }
  if (isAuthConfigured() && !session) redirect(`/trips/new?locale=${locale}`);
  redirect(`/${locale}`);
}
