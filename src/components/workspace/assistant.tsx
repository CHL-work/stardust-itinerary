"use client";

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowDown, Bot, Check, ChevronRight, Plus, RefreshCw, Sparkles } from "lucide-react";

import { AiConversationList, AiConversationTranscript } from "@/components/ai-conversation-page";
import { AiInstructionsSettings } from "@/components/ai-instructions-settings";
import { AiImagePicker } from "@/components/ai-image-picker";
import { AiKeysSettings } from "@/components/ai-keys-settings";
import { AiReadableText } from "@/components/ai-readable-text";
import { AiRoutineSection, useAiPreferences } from "@/components/ai-routine-section";
import { AiSection, useAiSectionOpen } from "@/components/ai-section";
import { AiUsageSection } from "@/components/ai-usage-section";
import { EventTypeIcon } from "@/components/event-type-icon";
import { McpConnections } from "@/components/mcp-connections";
import { aiTabMessages } from "@/lib/ai/ai-tab-i18n";
import { isAiEffort } from "@/lib/ai/effort";
import { aiHistoryMessages } from "@/lib/ai/history-i18n";
import { aiImageMessages } from "@/lib/ai/image-i18n";
import { aiInstructionsMessages } from "@/lib/ai/instructions-i18n";
import { aiKeysMessages } from "@/lib/ai/keys-i18n";
import { FREE_MODEL } from "@/lib/app/types";
import { formatMessage, getMessages, type Locale } from "@/lib/i18n";
import { createAssistant, draftDay, plannerChoices, plannerRequest, quickExpiry, selectedChoice } from "@/lib/workspace/assistant-client";
import type { AssistantTurn } from "@/lib/workspace/assistant-contract";
import { assistantMessages } from "@/lib/workspace/assistant-i18n";
import type { PersonalDraft } from "@/lib/workspace/types";
import { plannerDate, uiLocale } from "@/lib/workspace/ui-calendar";
import { plannerMessages } from "@/lib/workspace/planner-i18n";

type Client = ReturnType<typeof createAssistant>;
const Context = createContext<Client | null>(null);

export function PlannerAssistantProvider({ children }: { children: ReactNode }) {
  const [client] = useState(() => createAssistant());
  useEffect(() => {
    window.addEventListener("pagehide", client.reset);
    return () => {
      window.removeEventListener("pagehide", client.reset);
      client.reset();
    };
  }, [client]);
  return <Context.Provider value={client}>{children}</Context.Provider>;
}

type Props = {
  locale: Locale;
  date: string;
  zone: string;
  mode: "tab" | "quick";
  dialog?: boolean;
  onApplied: (day?: string) => void;
  onHistory?: () => void;
  currentTripId?: string | null;
  instructionsDirtyChanged?: (dirty: boolean) => void;
};

function failure(locale: Locale, code: string) {
  const text = getMessages(locale), copy = assistantMessages(locale);
  switch (code) {
    case "network": return text.aiNetworkFailed;
    case "unavailable": return text.aiSessionExpired;
    case "invalid": return text.aiPromptInvalid;
    case "limit": return copy.limit;
    case "stale": return copy.stale;
    case "model": return aiKeysMessages(locale).chooseModel;
    case "busy": return text.aiConversationBusy;
    default: return text.aiRequestFailed;
  }
}

function draftWhen(event: PersonalDraft, locale: Locale) {
  const options = { month: "short", day: "numeric", year: "numeric" } as const;
  if (event.allDay && event.date) {
    return plannerDate(event.date, locale, options) + (event.lastDate && event.date !== event.lastDate
      ? " – " + plannerDate(event.lastDate, locale, options) : "");
  }
  if (!event.startsAt) return "";
  const format = new Intl.DateTimeFormat(uiLocale(locale), {
    ...options, hour: "numeric", minute: "2-digit", timeZone: event.timeZone,
  });
  return event.endsAt ? format.formatRange(new Date(event.startsAt), new Date(event.endsAt))
    : format.format(new Date(event.startsAt));
}

function Review({ locale, turn, busy, respond }: {
  locale: Locale; turn: AssistantTurn; busy: boolean; respond: (decision: "apply" | "dismiss") => void;
}) {
  const copy = assistantMessages(locale), messages = getMessages(locale);
  if (!turn.review || turn.status !== "succeeded") return null;
  if (turn.review !== "pending") return <p className="planner-ai-receipt" role="status">
    {turn.review === "applied" ? <><Check size={16} />{copy.applied}</> : copy.dismissed}
  </p>;
  return <div className="planner-ai-review">
    {turn.drafts.map(({ action, event }, index) => <div className="planner-ai-draft" key={index}>
      <EventTypeIcon itemType={event.itemType} />
      <div>
        <small>{action === "create" ? messages.addPlanItem : messages.editEvent}</small>
        <strong><bdi>{event.title}</bdi></strong>
        <span>{draftWhen(event, locale)}</span>
        {event.locationName && <bdi>{event.locationName}</bdi>}
        {event.notes && <small><bdi>{event.notes}</bdi></small>}
      </div>
    </div>)}
    <div className="planner-ai-actions">
      <button type="button" className="ghost-button" data-feedback-action="dialog_close" disabled={busy}
        onClick={() => respond("dismiss")}>{messages.dismiss}</button>
      <button type="button" className="primary-button" data-feedback-action="event_save" disabled={busy || !turn.drafts.length}
        onClick={() => respond("apply")}><Check size={15}/>{copy.apply}</button>
    </div>
  </div>;
}

// Render the same account editors using the active trip's original authorization. Without a
// trip session the account can still ask and review plans, never fabricate a trip binding.
function AccountSections({ locale, zone, tripId, client, instructionsDirtyChanged }: {
  locale: Locale; zone: string; tripId: string; client: Client; instructionsDirtyChanged?: Props["instructionsDirtyChanged"];
}) {
  const tab = aiTabMessages(locale);
  const [version, setVersion] = useState(0);
  const [keys, showKeys] = useAiSectionOpen("keys", false);
  const [instructions, showInstructions] = useAiSectionOpen("instructions", false);
  const preferences = useAiPreferences(tripId, plannerRequest, version);
  return <>
    <AiUsageSection tripId={tripId} locale={locale} request={plannerRequest}/>
    <AiRoutineSection locale={locale} timeZone={zone} state={preferences.state} save={patch => void preferences.save(patch)}/>
    <AiSection id="keys" title={tab.keysSection} open={keys} onOpenChange={showKeys}
      summary={preferences.state.preferences?.providers.length || undefined}>
      <AiKeysSettings embedded tripId={tripId} scope={tripId} locale={locale} request={plannerRequest}
        changed={() => { setVersion(n => n + 1); client.change({model: null}); void client.refresh(); }}/>
    </AiSection>
    <McpConnections locale={locale} request={plannerRequest}/>
    <AiSection id="instructions" title={tab.instructionsSection} open={instructions} onOpenChange={showInstructions}>
      <AiInstructionsSettings embedded tripId={tripId} scope={tripId} locale={locale} request={plannerRequest}
        onDirtyChange={instructionsDirtyChanged}/>
    </AiSection>
  </>;
}

export function PlannerAssistant(props: Props) {
  const client = useContext(Context);
  if (!client) throw new Error("Missing PlannerAssistantProvider");
  return <Assistant {...props} client={client}/>;
}

function Assistant({ locale, zone, date, mode, dialog, onApplied, onHistory, currentTripId, instructionsDirtyChanged, client }: Props & {client: Client}) {
  const copy = assistantMessages(locale), text = getMessages(locale), history = aiHistoryMessages(locale);
  const tab = aiTabMessages(locale), keys = aiKeysMessages(locale);
  const quick = mode === "quick";
  const { data, phase, error, prompt, model, effort } = useSyncExternalStore(client.subscribe, client.get, client.get);
  const { pictures } = client;
  const photos = useSyncExternalStore(pictures.subscribe, pictures.getSnapshot, pictures.getSnapshot);
  const attached = photos.images.length > 0;
  const [open, setOpen] = useAiSectionOpen("conversation", true);
  const chat = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const mounted = useRef(false);
  const last = data?.turns.at(-1);
  const running = last?.status === "started";
  const thinking = phase === "asking" || running;
  const busy = phase !== "idle" || running;
  const [expiredId, setExpiredId] = useState<string | null>(null);
  const expiry = quick ? quickExpiry(data) : null;

  useEffect(() => {
    mounted.current = true;
    const resume = () => { if (document.visibilityState === "visible") void client.refresh(); };
    // The account's eligible models can change in Settings while chat is unmounted.
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", resume);
    };
  }, [client]);
  useEffect(() => {
    if (!running || phase !== "idle") return;
    const timer = setTimeout(() => {
      if (document.visibilityState === "visible") void client.refresh();
    }, error ? 12_000 : 4_000);
    return () => clearTimeout(timer);
  }, [running, client, phase, error, data]);
  useEffect(() => {
    if (!expiry || !last) return;
    const timer = setTimeout(() => setExpiredId(last.requestId), Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [expiry, last]);
  useEffect(() => {
    const node = transcript.current;
    if (node && nearBottom.current) node.scrollTop = node.scrollHeight;
  }, [data, open]);

  const select = (id?: string) => {
    if (busy || ((prompt.trim() || attached || photos.preparing) && !window.confirm(aiInstructionsMessages(locale).switchConfirm))) return;
    nearBottom.current = true;
    void client.select(id);
    if (!quick) chat.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  const review = (turn: AssistantTurn) => <Review locale={locale} turn={turn} busy={busy}
    respond={async action => {
      const receipt = await client.review(turn.requestId, action);
      if (action === "apply" && receipt?.review === "applied") onApplied(mounted.current ? draftDay(turn, zone) : undefined);
    }}/>;
  const problem = error ? <div role="alert" className="planner-ai-error">
    <span>{failure(locale, error)}</span>
    <button type="button" className="ghost-button" disabled={busy} onClick={() => void client.refresh()}>
      <RefreshCw size={15}/>{history.retry}
    </button>
  </div> : null;
  if (!data) return <section className="ai-card">{problem ?? <p role="status">{history.loading}</p>}</section>;

  const options = plannerChoices(data), choice = selectedChoice(data, model);
  const free = choice?.model === FREE_MODEL;
  const visibleLast = last?.requestId === expiredId ? null : last;
  const newConversation = <button data-feedback-action="ai_new" type="button"
    className={quick ? "ai-conversation-button" : "ghost-button"} disabled={busy} onClick={() => select()}>
    <Plus size={quick ? 14 : 16} />{history.newConversation}
  </button>;
  const value = choice ? choice.freeModel || choice.model : "";
  const composer = <section className="ai-card planner-ai">
    <div className="ai-card-heading">
      {!dialog && <div className="ai-card-title">
        <div className="card-icon violet"><Bot size={21}/></div>
        <div><p className="eyebrow">{plannerMessages(locale).personal} · {plannerDate(date, locale, {month:"short", day:"numeric"})}</p>
          <h2>{copy.ask}</h2></div>
      </div>}
      {quick && newConversation}
    </div>
    <select className="model-select" aria-label={keys.modelLabel} value={value} disabled={busy || !options.length}
      onChange={e => client.change({model: options.find(item => (item.freeModel || item.model) === e.target.value) ?? null})}>
      {!choice && <option disabled value="">{keys.chooseModel}</option>}
      {options.map(item => <option key={item.freeModel || item.model} value={item.freeModel || item.model}>
        {formatMessage(item.freeModel ? keys.freeModelOption : keys.ownModelOption, { model: item.freeModel || item.model })}
      </option>)}
    </select>
    {!options.length && <p role="status" className="policy-note">{text.aiServiceUnavailable}</p>}
    {free && <div className="free-ai-notice" role="note"><p className="policy-note">{copy.free}</p>
      <p className="policy-note">{attached ? keys.freeRemoveImages : keys.freeTextOnly}</p></div>}
    {quick && onHistory && <button type="button" data-feedback-action="navigate" className="ghost-button" onClick={onHistory}>
      {history.viewHistory}<ChevronRight size={16}/>
    </button>}
    <form data-feedback-action="ai_submit" onSubmit={event => {
      event.preventDefault();
      nearBottom.current = true;
      void client.ask({date, zone, locale}, quick);
    }}>
      <label className="ai-input">
        <span className="sr-only">{copy.ask}</span>
        <textarea required={!attached} autoFocus={dialog} maxLength={8000} disabled={busy || !choice} value={prompt} rows={4}
          onChange={e => client.change({prompt: e.target.value})} placeholder={copy.placeholder}/>
        <button type="submit" disabled={busy || !choice || photos.preparing || (free && attached) || (!prompt.trim() && !attached)}
          aria-label={text.sendAiPrompt}><Sparkles size={17}/></button>
      </label>
      <AiImagePicker {...photos} add={pictures.add} remove={pictures.remove} locale={locale} disabled={busy} textOnly={free || !choice}/>
    </form>
    {choice && !free && <label className="ai-effort-field">{tab.chatEffort}
      <select className="model-select" value={effort ?? ""} disabled={busy}
        onChange={e => client.change({effort: isAiEffort(e.target.value) ? e.target.value : undefined})}>
        <option value="">{tab.effortDefault}</option>
        <option value="low">{tab.effortLow}</option>
        <option value="medium">{tab.effortMedium}</option>
        <option value="high">{tab.effortHigh}</option>
      </select>
    </label>}
    {problem}
    {thinking ? <p role="status" className="ai-thinking"><Sparkles size={16}/>{text.aiThinking}</p>
      : quick && visibleLast ? <div className="ai-reply">
        <AiReadableText text={visibleLast.status === "failed" ? history.messageFailed : visibleLast.answer}/>
        {review(visibleLast)}
      </div> : choice && !free ? <p className="disabled-note">{copy.own}</p> : null}
  </section>;
  if (quick) return composer;

  const current = data.conversations.find(c => c.id === data.conversationId);
  return <section className="ai-conversation-page ai-tab" aria-label={history.title}>
    {currentTripId && <AccountSections key={currentTripId} tripId={currentTripId} client={client} locale={locale} zone={zone}
      instructionsDirtyChanged={instructionsDirtyChanged}/>}
    <AiSection id="conversation" title={tab.conversationsSection} open={open} onOpenChange={setOpen}
      summary={data.conversations.length || undefined}>
      <div className="ai-tab-chat" ref={chat}>
        <div className="ai-history-actions ai-chat-actions">{newConversation}</div>
        <div className="ai-history-main">
          <div className="ai-history-conversation-heading">
            <div><h3>{current?.title || history.newConversation}</h3></div>
            <button type="button" className="ghost-button" onClick={() => {
              nearBottom.current = true;
              transcript.current?.scrollTo({ top: transcript.current.scrollHeight, behavior: "smooth" });
            }}><ArrowDown size={15}/>{history.latestMessages}</button>
          </div>
          <div className="ai-history-transcript" tabIndex={0} ref={transcript} aria-label={history.title}
            onScroll={e => { const node = e.currentTarget; nearBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 100; }}>
            {!data.turns.length && <p className="ai-history-feedback">{copy.placeholder}</p>}
            <div className="ai-conversation-turns">
              {data.turns.map(turn => <div className="planner-ai-turn" key={turn.requestId}>
                <AiConversationTranscript locale={locale} timeZone={zone} messages={history} turns={[{
                  requestId:turn.requestId, clientRequestId:null, conversationId:data.conversationId,
                  model:turn.model, createdAt:turn.createdAt, completedAt:null,
                  prompt:turn.prompt || aiImageMessages(locale).saved, message:turn.answer,
                  status:turn.status === "started" ? "running" : turn.status, result:null, errorCode:null,
                }]}/>
                {review(turn)}
              </div>)}
            </div>
          </div>
          <fieldset className="ai-history-composer" aria-busy={busy}>{composer}</fieldset>
        </div>
      </div>
      <div className="ai-conversation-section" aria-label={history.conversations}>
        <p className="muted-copy">{history.privateNotice}</p>
        {!data.conversations.length && <p>{history.emptyConversations}</p>}
        <AiConversationList selectedId={data.conversationId} locale={locale} timeZone={zone} messages={history} select={select}
          conversations={data.conversations.map(c => ({conversationId:c.id, title:c.title, isActive:c.id === data.conversationId,
            lastUsedAt:c.updatedAt, createdAt:c.updatedAt, closedAt:null, canResume:true}))}/>
      </div>
    </AiSection>
  </section>;
}
