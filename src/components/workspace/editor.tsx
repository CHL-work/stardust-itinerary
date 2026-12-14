import { useState, type FormEvent } from "react";
import { CalendarDays } from "lucide-react";
import { eventEditorMessages } from "@/lib/app/event-editor-i18n";
import { timeZoneDisplayName } from "@/lib/app/trip-creation-options";
import { isoToWallTime } from "@/lib/app/zoned-event-time";
import { calendarImportMessages } from "@/lib/calendar/import-i18n";
import { getMessages, type Locale } from "@/lib/i18n";
import type { PersonalDraft, WorkspaceEvent } from "@/lib/workspace/types";
import { personalTiming } from "@/lib/workspace/ui-calendar";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";

type Props = {
  locale: Locale;
  day: string;
  zone: string;
  busy: boolean;
  event?: WorkspaceEvent;
  onSave: (draft: PersonalDraft, share: boolean) => Promise<void>;
};

export function PersonalEditor({ locale, day, zone, busy, event, onSave }: Props) {
  const text = getMessages(locale);
  const copy = workspaceMessages(locale);
  const editor = eventEditorMessages(locale);
  const calendar = calendarImportMessages(locale);
  const [timeZone, setZone] = useState(event?.timeZone ?? zone);
  const originalStart = event?.startsAt ? isoToWallTime(event.startsAt, event.timeZone) : "";
  const originalEnd = event?.endsAt ? isoToWallTime(event.endsAt, event.timeZone) : "";
  const [date, setDate] = useState(originalStart.slice(0,10) || event?.date || day);
  const [endDate, setEndDate] = useState(originalEnd.slice(0,10) || (event?.allDay ? event.lastDate : date));
  const [start, setStart] = useState(originalStart.slice(11) || "09:00");
  const [end, setEnd] = useState(originalEnd.slice(11));
  const [allDay, setAllDay] = useState(Boolean(event?.allDay));
  const [invalidTime, setInvalidTime] = useState(false);
  const zones = [...new Set([zone, "UTC", ...Intl.supportedValuesOf("timeZone"), timeZone])];

  function moveStart(next: string) {
    if (endDate === date || next > endDate) setEndDate(next);
    setDate(next);
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const button = (e.nativeEvent as SubmitEvent).submitter;
    const value = (name: string) => String(form.get(name) ?? "").trim();
    let timing;
    try {
      timing = personalTiming({ start, end, date, endDate, zone: timeZone, allDay }, event);
    } catch {
      setInvalidTime(true);
      return;
    }
    setInvalidTime(false);
    void onSave({
      title: value("title"), locationName: value("location"), notes: value("notes"), timeZone, allDay,
      itemType: value("type") as PersonalDraft["itemType"], ...timing,
    }, button?.getAttribute("value") === "share");
  }
  return <form onSubmit={submit}>
    <fieldset className="wp-editor" disabled={busy}>
      <label>{text.eventTitleField}
        <input name="title" type="text" required maxLength={240} pattern={".*\\S.*"} defaultValue={event?.title} />
      </label>
      <div className="wp-two">
        <label>{text.eventTypeField}
          <select name="type" defaultValue={event?.itemType ?? "activity"}>
            <option value="activity">{text.eventTypeActivity}</option>
            <option value="meal">{text.eventTypeMeal}</option>
            <option value="transport">{text.eventTypeTransport}</option>
            <option value="lodging">{text.eventTypeLodging}</option>
            <option value="note">{text.eventTypeNote}</option>
          </select>
        </label>
        <label className="wp-check">
          <input type="checkbox" checked={allDay} onChange={e => setAllDay(e.currentTarget.checked)} />
          {calendar.allDay}
        </label>
      </div>
      <div className="wp-timing">
        <div className="wp-two">
          <label>{text.startDateField}
            <input type="date" required value={date} onChange={e => moveStart(e.target.value)} />
          </label>
          {!allDay && <label>{text.eventStartsField.split("·")[0].replace("{timeZone}", "").trim()}
            <input type="time" required value={start} onChange={e => setStart(e.target.value)} />
          </label>}
          <label>{text.endDateField}
            <input type="date" value={endDate} min={date} required={allDay || !!end} onChange={e => setEndDate(e.target.value)} />
          </label>
          {!allDay && <label>{text.eventEndsField.split("·")[0].replace("{timeZone}", "").trim()} ({editor.optional})
            <input type="time" value={end} required={!!endDate && endDate !== date} onChange={e => setEnd(e.target.value)} />
          </label>}
        </div>
        {!allDay && <div className="wp-inline">
          <select aria-label={text.timeZoneField} value={timeZone} onChange={e => setZone(e.target.value)}>
            {zones.map(value => <option key={value} value={value}>
              {value === timeZone ? timeZoneDisplayName(value, locale) + " · " : ""}{value.replaceAll("_", " ")}
            </option>)}
          </select>
          <button type="button" className="ghost-button" aria-label={editor.startNow} onClick={() => {
            const now = isoToWallTime(new Date().toISOString(), timeZone);
            moveStart(now.slice(0,10)); setStart(now.slice(11));
          }}>{editor.now}</button>
        </div>}
      </div>
      <label>{calendar.location}
        <input name="location" maxLength={500} defaultValue={event?.locationName} />
      </label>
      <label>{text.eventNotesField}
        <textarea name="notes" rows={2} maxLength={4000} defaultValue={event?.notes} />
      </label>
      <div className="wp-form-actions">
        {invalidTime && <p role="alert">{copy.invalidTime}</p>}
        <div className="wp-inline">
          <button type="submit" className="primary-button" value="save"><CalendarDays size={17} />{busy ? calendar.saving : copy.save}</button>
          {!event && <button type="submit" className="ghost-button" value="share">{copy.saveShare}</button>}
        </div>
      </div>
    </fieldset>
  </form>;
}
