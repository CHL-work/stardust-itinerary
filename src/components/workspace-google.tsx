"use client";

import { CalendarPlus, CheckCircle2, ChevronRight, CircleAlert, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CalendarSource } from "@/lib/calendar/import-contracts";
import { resolveEventTimeZones } from "@/lib/app/event-time-zones";
import { withStableSession } from "@/lib/auth/client-session";
import type { Locale } from "@/lib/i18n";
import { workspaceGoogleMessages } from "@/lib/workspace/calendar-i18n";
import type { CalendarAdvice, CalendarChoice, CalendarListing, ReviewedImport } from "@/lib/workspace/calendar-types";
import { plannerDate, shiftDay, uiLocale, validDay } from "@/lib/workspace/ui-calendar";
import { PlannerDialog } from "./workspace/panel";

export function CalendarAdvicePanel({ locale, advice }: {locale:Locale;advice:CalendarAdvice|null}) {
  const copy=workspaceGoogleMessages(locale);
  const warning=!!advice?.matches.length || advice?.status==="unavailable";
  return <div role="status" className={"wp-google-advice"+(warning?" has-warning":"")}>
    {advice===null ? <LoaderCircle aria-hidden size={18}/> :
      warning ? <CircleAlert aria-hidden size={18}/> : <CheckCircle2 aria-hidden size={18}/>}
    <div>
      {!advice && copy.checking}
      {advice?.status==="unavailable" && <span>{copy.skip}</span>}
      {advice && !advice.matches.length && !warning && <span>{copy.clear}</span>}
      {advice?.matches.map((match,index)=><div key={index}>
        <strong>{match.reason==="same"?copy.possible:copy.changed}</strong>
        <div>{match.startsAt ? new Intl.DateTimeFormat(uiLocale(locale),{
          month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZone:match.timeZone,timeZoneName:"short",
        }).format(new Date(match.startsAt)) :
          plannerDate(match.date,locale,{month:"short",day:"numeric"})+" · "+copy.allDay} · <bdi>{match.title}</bdi></div>
        {match.locationName && <small><bdi>{match.locationName}</bdi></small>}
      </div>)}
      {!!advice?.matches.length && <p>{copy.tip}</p>}
      {advice?.model && <small>{advice.model}</small>}
    </div>
  </div>;
}

type Props = {locale:Locale;date:string;zone:string;onImported:(day?:string)=>void};

function Source({source,zone,locale}:{source:CalendarSource;zone:string;locale:Locale}){
  const timeZone=resolveEventTimeZones({itemType:"activity",locationName:source.location,timeZones:source.timeZones},zone).departureTimeZone;
  const format=new Intl.DateTimeFormat(uiLocale(locale),{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",
    timeZone,timeZoneName:timeZone!==zone?"short":undefined});
  const date=source.allDay ? [
    workspaceGoogleMessages(locale).allDay,plannerDate(source.startDate!,locale,{month:"short",day:"numeric"}),
    ...(shiftDay(source.endDateExclusive!,-1)!==source.startDate ?
      [plannerDate(shiftDay(source.endDateExclusive!,-1),locale,{month:"short",day:"numeric"})]:[]),
  ].join(" · ") : format.formatRange(new Date(source.startsAt),new Date(source.endsAt));
  return <span className="wp-google-item">
    <span>{date}</span>
    <strong><bdi>{source.title}</bdi></strong>
    {source.location && <small><bdi>{source.location}</bdi></small>}
  </span>;
}

export function WorkspaceGoogle({locale,date,zone,onImported}:Props) {
  const copy=workspaceGoogleMessages(locale);
  const [day,setDay]=useState<string|null>(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const url=new URL(location.href);
    const status=url.searchParams.get("google");
    if(status!=="connected" && status!=="error") return;
    // Strict-mode effects may run twice. Only the surviving mount consumes the return flag.
    let live=true;
    queueMicrotask(()=>{
      if(!live) return;
      url.searchParams.delete("google");
      history.replaceState(history.state,"",url);
      setFailed(status==="error");
      setDay(date);
    });
    return ()=>{live=false;};
  },[date]);
  return <>
    <button type="button" className="ghost-button wp-google-button" title={copy.title}
      aria-label={copy.import+" · "+copy.title} onClick={()=>{setDay(date);setFailed(false);}}>
      <CalendarPlus size={17}/><span>{copy.import}</span>
    </button>
    {day!==null && <Picker locale={locale} zone={zone} date={day} onImported={onImported}
      failed={failed} close={()=>setDay(null)}/>}
  </>;
}

async function post<T>(data:object,signal:AbortSignal):Promise<T> {
  const response=await withStableSession(()=>fetch("/api/workspace/calendar",{method:"POST",cache:"no-store",signal,
    headers:{"content-type":"application/json"},body:JSON.stringify(data)}));
  const result=await response.json();
  if(!response.ok) throw Object.assign(new Error(result.error),{generation:result.generation});
  return result;
}

function Picker({locale,date,zone,failed,close,onImported}:Props & {failed:boolean;close:()=>void}){
  const copy=workspaceGoogleMessages(locale);
  const [day,setDay]=useState(date);
  const connect="/api/workspace/calendar/connect?date="+encodeURIComponent(day);
  const [version,setVersion]=useState(0);
  const [list,setList]=useState<CalendarListing>();
  const [chosen,setChosen]=useState<CalendarChoice>();
  const [review,setReview]=useState<ReviewedImport>();
  const [saving,setSaving]=useState(false);
  const [saved,setSaved]=useState(false);
  const [lostGeneration,setLostGeneration]=useState<string>();
  const [disconnected,setDisconnected]=useState(false);
  const [error,setError]=useState<"connect"|"stale"|"failed"|"limit"|null>(failed?"failed":null);
  const inflight=useRef<AbortController|null>(null);
  const writing=useRef(false);

  function onError(e:unknown,signal:AbortSignal) {
    if(signal.aborted) return;
    const reason=e instanceof Error?e.message:null;
    setLostGeneration(reason==="connect" && e instanceof Error && "generation" in e &&
      typeof e.generation==="string" ? e.generation : undefined);
    setError(reason==="connect" || reason==="stale" || reason==="limit" ? reason:"failed");
  }
  useEffect(()=>{
    if(!validDay(day) || (failed && !version)) return;
    const controller=new AbortController();
    // Debounce date input; simply opening the list does not invoke any model.
    const timer=setTimeout(()=>{
      void post<CalendarListing>({action:"list",date:day,zone},controller.signal)
        .then(result=>{if(!controller.signal.aborted) setList(result);})
        .catch(e=>onError(e,controller.signal));
    },200);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[day,zone,version,failed]);
  useEffect(()=>()=>inflight.current?.abort(),[]);

  function refresh(nextDay:string) {
    inflight.current?.abort();
    setError(null);setList(undefined);setChosen(undefined);setReview(undefined);
    setLostGeneration(undefined);
    setDay(nextDay);setVersion(v=>v+1);
  }
  async function check(row:CalendarChoice){
    if(inflight.current) return;
    const controller=inflight.current=new AbortController();
    setChosen(row);
    try {
      const answer=await post<ReviewedImport>({action:"check",token:row.token},controller.signal);
      if(!controller.signal.aborted) setReview(answer);
    } catch(e){onError(e,controller.signal);}
    finally{if(inflight.current===controller) inflight.current=null;}
  }
  async function add() {
    if(!review || writing.current) return;
    writing.current=true;
    setSaving(true);
    const controller=inflight.current=new AbortController();
    try {
      await post({action:"commit",token:review.token},controller.signal);
      if(!controller.signal.aborted){setSaved(true);onImported(day);}
    } catch(e){onError(e,controller.signal);}
    finally {inflight.current=null;writing.current=false;setSaving(false);}
  }
  const generation=error?lostGeneration:list?.generation;
  async function disconnect(){
    if(!generation || writing.current || inflight.current) return;
    writing.current=true;
    setSaving(true);
    const controller=inflight.current=new AbortController();
    try {
      await post({action:"disconnect",generation},controller.signal);
      if(!controller.signal.aborted){
        setList(undefined);setChosen(undefined);setReview(undefined);
        setError(null);setLostGeneration(undefined);setDisconnected(true);
      }
    } catch(e){onError(e,controller.signal);}
    finally {inflight.current=null;writing.current=false;setSaving(false);}
  }
  const manage=generation && <details>
    <summary>{copy.disconnect}</summary>
    <p>{copy.disconnectHint}</p>
    <button type="button" className="ghost-button" disabled={saving} onClick={()=>void disconnect()}>{copy.disconnect}</button>
  </details>;
  const warning=!!review?.advice.matches.length;
  return <PlannerDialog title={copy.title} locale={locale} close={close} busy={saving}
    error={error && error!=="connect"?copy[error]:""}>
    <div className="wp-google">
      {saved || disconnected ? <>
        <p role="status" className="wp-google-success"><CheckCircle2 aria-hidden size={22}/>{disconnected?copy.disconnected:copy.saved}</p>
        <button type="button" className="primary-button" onClick={close}>{copy.close}</button>
      </> : error ? <>
        {error!=="connect" && <button type="button" className="ghost-button" onClick={()=>refresh(day)}>{copy.retry}</button>}
        {(error==="connect" || error==="failed") && !saving && <a className="primary-button" href={connect}>
          {lostGeneration?copy.renew:copy.connect}
        </a>}
        {manage}
      </> : chosen ? <>
        <Source source={chosen.source} zone={zone} locale={locale}/>
        <CalendarAdvicePanel advice={review?.advice??null} locale={locale}/>
        <small>{copy.private}</small>
        <div className="wp-google-actions">
          <button type="button" disabled={saving} className={warning?"primary-button":"ghost-button"}
            onClick={()=>{inflight.current?.abort();inflight.current=null;setReview(undefined);setChosen(undefined);}}>
            {warning?copy.keep:copy.back}
          </button>
          {review && <button type="button" disabled={saving} className={warning?"ghost-button":"primary-button"} onClick={()=>void add()}>
            {saving?copy.saving:warning?copy.anyway:copy.commit}
          </button>}
        </div>
      </> : <>
        <label>{copy.chooseDay}<input type="date" required value={day} disabled={saving} onChange={e=>refresh(e.target.value)}/></label>
        {!list && validDay(day) && <p role="status">{copy.loading}</p>}
        {list && <>
          {!!list.choices.length && <><strong>{copy.list}</strong><small>{copy.notice}</small></>}
          {list.choices.map(row=><button key={row.source.eventId} type="button" disabled={saving} className="wp-google-row" onClick={()=>void check(row)}>
            <Source source={row.source} zone={zone} locale={locale}/><ChevronRight aria-hidden size={18}/>
          </button>)}
          {!list.choices.length && <p>{copy.empty}</p>}
          {(list.more || list.unsupported>0) && <small>{copy.partial}</small>}
          <div className="wp-google-actions">
            {list.connection==="trip" && <small>{copy.trip}</small>}
            {!saving && <a href={connect} className="ghost-button">{copy.reconnect}</a>}
          </div>
          {manage}
        </>}
      </>}
    </div>
  </PlannerDialog>;
}
