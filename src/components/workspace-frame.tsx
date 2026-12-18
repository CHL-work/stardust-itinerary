"use client";

import { useRef, useState, useTransition } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { LogOut, MapPinned } from "lucide-react";
import { DocumentLanguage } from "@/components/document-language";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { Workspace } from "@/components/workspace/workspace";
import { PlannerAssistantProvider } from "@/components/workspace/assistant";
import { withStableSession } from "@/lib/auth/client-session";
import { getMessages, type Locale } from "@/lib/i18n";
import { clearFeedbackContext } from "@/lib/feedback/client-context";
import { clearOfflineItinerarySnapshot, loadLastOfflineItinerarySnapshot, purgePrivateOfflineDataOnSignOut } from "@/lib/offline/itinerary-snapshot";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";

export function WorkspaceFrame({locale,pilot,currentTripId,displayName}:{
  locale:Locale;pilot:boolean;currentTripId:string|null;displayName:string;
}) {
  const copy=workspaceMessages(locale), router=useRouter();
  const [busy,setBusy]=useState(false), [pending,transition]=useTransition();
  const [failed,setFailed]=useState(false);
  const lock=useRef(false);
  async function navigate(tripId?:string, date?:string) {
    if (lock.current || pending) return;
    lock.current=true;
    setBusy(true);setFailed(false);
    try {
      // Always revalidate the target even if a second tab changed the cookie.
      const response=await withStableSession(()=>fetch(tripId?"/api/auth/trip":"/api/auth/sign-out",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({tripId}),
      }));
      if (!response.ok) throw new Error();
      clearFeedbackContext();
      if (!tripId) {
        await purgePrivateOfflineDataOnSignOut();
        window.location.replace("/auth/sign-in");
      } else {
        // The session may have moved in another tab. Never fall back to a different trip.
        if (loadLastOfflineItinerarySnapshot()?.trip.id !== tripId) clearOfflineItinerarySnapshot();
        const params=new URLSearchParams({trip:tripId});
        if (date) params.set("day",date);
        transition(()=>router.push("/"+locale+"?"+params.toString()));
      }
    } catch { setFailed(true); }
    finally { lock.current=false;setBusy(false); }
  }
  if (pilot) return <PlannerAssistantProvider>
    <DocumentLanguage locale={locale}/>
    <Workspace locale={locale} pilot onTrip={navigate} profile={{
      displayName, currentTripId, signingOutOrSwitching: busy || pending, failed, signOut: () => void navigate(),
    }}/>
  </PlannerAssistantProvider>;
  return <main className="planner-page" aria-busy={busy||pending}>
    <DocumentLanguage locale={locale}/>
    <header className="planner-top">
      <span className="planner-brand"><Image src="/stardust-mark.png" width={38} height={38} alt="" priority/>
        <strong>{getMessages(locale).appName}</strong></span>
      {currentTripId && <button type="button" className="ghost-button" disabled={busy||pending}
        onClick={()=>void navigate(currentTripId)} aria-label={copy.backToTrip} title={copy.backToTrip}>
        <MapPinned size={18}/><span>{copy.backToTrip}</span></button>}
      <LocaleSwitcher locale={locale}/>
      <button type="button" className="icon-button" aria-label={copy.signOut} title={copy.signOut}
        disabled={busy||pending} onClick={()=>void navigate()}><LogOut size={18}/></button>
    </header>
    {failed && <p role="alert" className="notice-banner">{copy.loadFailed}</p>}
    <Workspace locale={locale} pilot={pilot} onTrip={navigate}/>
  </main>;
}
