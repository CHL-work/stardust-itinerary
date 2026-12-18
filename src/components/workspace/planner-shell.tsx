import Link from "next/link";
import type { ReactNode } from "react";
import { Bell, Bot, CalendarDays, ChevronLeft, ChevronRight, House, LogOut, Luggage, Pencil, Route, Settings } from "lucide-react";

import { AiModelSettings, useAiModelPreferences } from "@/components/ai-model-preferences";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { NewBottomNav, QuickAiButton, WorkspaceSidebar } from "@/components/new-ui/new-navigation";
import advancedStyles from "@/components/advanced-settings.module.css";
import { aiHistoryMessages } from "@/lib/ai/history-i18n";
import { withStableSession } from "@/lib/auth/client-session";
import { getMessages, type Locale } from "@/lib/i18n";
import type { HomeSetting } from "@/lib/workspace/home";
import { plannerMessages } from "@/lib/workspace/planner-i18n";
import type { WorkspaceData } from "@/lib/workspace/types";
import { plannerDate, validDay, views, type PlannerView } from "@/lib/workspace/ui-calendar";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";
import { assistantMessages } from "@/lib/workspace/assistant-i18n";
import { navigateDate } from "./schedule";

export type PlannerProfile = { displayName:string; currentTripId:string|null; failed:boolean;
  signingOutOrSwitching:boolean; signOut:()=>void };
export type Section = "today" | "itinerary" | "trips" | "settings" | "ai";
type Dates = { date:string; view:PlannerView; today:string; locale:Locale; select:(date:string,view?:PlannerView)=>void };

export function PlannerChrome({ profile, section, locale, trips, navigate, trip, busy, quick, children, invitations, resuming }: {
  profile:PlannerProfile; section: Section; locale: Locale; trips: WorkspaceData["trips"];
  navigate:(id:Section)=>void; trip:(id:string)=>void; busy:boolean; quick:()=>void;
  children:ReactNode; invitations:number; resuming:boolean;
}) {
  const text=getMessages(locale), copy=workspaceMessages(locale), labels=plannerMessages(locale);
  const items = [
    { id:"today" as const, label:text.today, icon:CalendarDays },
    { id:"itinerary" as const, label:text.itinerary, icon:Route },
    { id:"trips" as const, label:copy.trips, icon:Luggage },
    { id:"ai" as const, label:aiHistoryMessages(locale).tab, icon:Bot },
    { id:"settings" as const, label:text.settings, icon:Settings },
  ];
  const initials = profile.displayName.slice(0,2).toUpperCase();
  return <div className="app-shell personal-shell" data-resuming={resuming}>
    <WorkspaceSidebar name={text.appName} items={items} section={section} navigate={navigate} locale={locale}
      picker={<label className="trip-picker">
        <span>{labels.switcher}</span>
        <select data-feedback-action="trip_switch" value="" disabled={busy} onChange={e=>trip(e.target.value)}>
          <option value="">{copy.home}</option>
          {trips.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <small>{profile.displayName}</small>
      </label>}
      footer={<div className="party-mini"><span>{labels.personal}</span>
        <div className="avatar-stack"><i title={profile.displayName}>{initials}</i></div></div>}/>
    <main className="main-content">
      <header className={`topbar ${advancedStyles.feedbackSpace}`}>
        <div><p className="eyebrow">{copy.home}</p><h1>{items.find(row=>row.id===section)?.label}</h1></div>
        <div className="topbar-actions"><LocaleSwitcher locale={locale}/>
          {invitations>0 && <button type="button" data-feedback-action="navigate" className="icon-button"
            onClick={()=>navigate("today")} aria-label={copy.invitations}><Bell size={19}/><span className="notification-dot"/></button>}
          {profile.currentTripId ? <Link className="owner-avatar" href="/auth/sessions" title={profile.displayName}>{initials}</Link>
            : <button type="button" className="owner-avatar" data-feedback-action="navigate"
              aria-label={text.settings} onClick={()=>navigate("settings")}>{initials}</button>}
        </div>
      </header>
      {profile.failed && <p role="alert" className="notice-banner">{copy.loadFailed}</p>}
      <div className="wp-root planner-body">{children}</div>
    </main>
    <NewBottomNav items={items} section={section} navigate={navigate} pendingCount={0} locale={locale}/>
    <QuickAiButton section={section} available={!busy} label={assistantMessages(locale).ask} open={quick}/>
  </div>;
}

export function PlannerBar({date,view,today,locale,select,children}:Dates & {children?:ReactNode}) {
  const copy=workspaceMessages(locale), text=getMessages(locale);
  return <section className="new-trip-bar planner-bar">
    <div className="new-trip-bar-main">
      <p className="new-trip-bar-destination">{copy.home}</p>
      <div className="wp-date-nav">
        <button type="button" data-feedback-action="navigate" aria-label={copy.previous}
          onClick={()=>select(navigateDate(date,view,-1))}><ChevronLeft size={20}/></button>
        <label className="wp-date-pick">
          {plannerDate(date,locale,{month:"long",year:"numeric"})}
          <CalendarDays size={17}/>
          <input type="date" aria-label={copy.jump} value={date} onClick={e=>e.currentTarget.showPicker?.()}
            onChange={e=>{if(validDay(e.target.value)) select(e.target.value);}}/>
        </label>
        <button type="button" data-feedback-action="navigate" aria-label={copy.next}
          onClick={()=>select(navigateDate(date,view,1))}><ChevronRight size={20}/></button>
        <button type="button" className="wp-today" data-feedback-action="navigate"
          onClick={()=>select(today,"day")}>{text.today}</button>
      </div>
    </div>
    <div className="wp-views">{views.map(id=><button key={id} type="button" data-feedback-action="navigate"
      aria-pressed={view===id} onClick={()=>select(date,id)}>{copy[id]}</button>)}</div>
    {children}
  </section>;
}

export function HomeCard({locale,home,edit}:{locale:Locale;home:HomeSetting;edit:()=>void}) {
  const labels=plannerMessages(locale), text=getMessages(locale);
  return <section className="stay-card planner-home" aria-label={labels.home}>
    <div>
      <p className="eyebrow">{labels.personal}</p>
      <h2>{labels.home}</h2>
    </div>
    <div className="stay-links">
      {home.address && <a href={"https://www.google.com/maps/search/?api=1&query="+encodeURIComponent(home.address)}
        target="_blank" rel="noreferrer" title={text.openGoogleMaps}>
        <House size={20}/><span><strong><bdi>{home.address}</bdi></strong></span><ChevronRight size={17}/>
      </a>}
      <button className={home.address?"icon-button":"ghost-button fit-button"} type="button" onClick={edit}
        data-feedback-action="dialog_open" aria-label={home.address?labels.address:labels.addHome}>
        {home.address?<Pencil size={17}/>:<><House size={17}/>{labels.addHome}</>}
      </button>
    </div>
  </section>;
}

export function HomeEditor({locale,home,save,busy}:{locale:Locale;home:HomeSetting;
  save:(address:string|null)=>void;busy:boolean}) {
  const labels=plannerMessages(locale);
  return <form className="wp-home-editor" onSubmit={e=>{
    e.preventDefault();
    const address=String(new FormData(e.currentTarget).get("address")??"").trim();
    if (address) save(address);
  }}>
    <label>{labels.address}
      <input name="address" type="text" required pattern={String.raw`.*\S.*`} autoComplete="street-address"
        defaultValue={home.address??""} maxLength={500} disabled={busy}/>
    </label>
    <small>{labels.privateHome}</small>
    <div className="wp-actions">
      {home.address && <button className="ghost-button" type="button" disabled={busy}
        onClick={()=>save(null)}>{labels.removeHome}</button>}
      <button type="submit" data-feedback-action="settings_save" className="primary-button" disabled={busy}>
        {workspaceMessages(locale).save}
      </button>
    </div>
  </form>;
}

async function request<T>(url:string,init?:RequestInit):Promise<T>{
  const response=await withStableSession(()=>fetch(url,init));
  if(!response.ok) throw new Error("Account settings unavailable");
  return response.json();
}

export function PlannerSettings({locale,profile,home,trip,edit,busy,children}:{
  locale:Locale;profile:PlannerProfile;home?:HomeSetting;trip:(id:string)=>void;edit:()=>void;busy:boolean;children:ReactNode;
}) {
  const text=workspaceMessages(locale);
  const picker=useAiModelPreferences(profile.currentTripId,profile.currentTripId,request,"planner");
  return <section className="page-panel settings-grid">
    <article className="settings-card">
      <h2>{profile.displayName}</h2>
      <div className="dialog-actions">
        {profile.currentTripId && <button type="button" data-feedback-action="trip_switch" className="ghost-button"
          disabled={busy} onClick={()=>trip(profile.currentTripId!)}><Luggage size={16}/>{text.backToTrip}</button>}
        <button type="button" data-feedback-action="logout" className="ghost-button" onClick={profile.signOut}
          disabled={busy}><LogOut size={15}/>{text.signOut}</button>
      </div>
    </article>
    {home && <HomeCard locale={locale} home={home} edit={edit}/>}
    {profile.currentTripId && <AiModelSettings locale={locale} state={picker.state} save={picker.save} reload={picker.reload}/>}
    {children}
  </section>;
}
