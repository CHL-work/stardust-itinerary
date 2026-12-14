import { Check, Copy, Mail, Settings2, UserMinus, UsersRound } from "lucide-react";
import { useState, type FormEvent } from "react";
import { getMessages, type Locale } from "@/lib/i18n";
import { calendarImportMessages } from "@/lib/calendar/import-i18n";
import type { WorkspaceInvitation, WorkspaceParticipant } from "@/lib/workspace/types";
import { eventClock, plannerDate } from "@/lib/workspace/ui-calendar";
import { workspaceMessages } from "@/lib/workspace/ui-i18n";

export type SharingCommand =
  | { action: "invite"; id: string; email: string; role: WorkspaceParticipant["role"] }
  | { action: "role"; invitationId: string; role: WorkspaceParticipant["role"] }
  | { action: "revoke"; invitationId: string };

type ShareProps = {
  locale: Locale;
  id: string;
  participants: WorkspaceParticipant[];
  busy: boolean;
  change: (action: SharingCommand) => Promise<{id: string; url?: string} | null>;
};

export function SharePanel({ locale, id, participants, busy, change }: ShareProps) {
  const copy = workspaceMessages(locale);
  const [email, setEmail] = useState("");
  const [link, setLink] = useState<{ email: string; url: string; id: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [remove, setRemove] = useState<string | null>(null);

  async function generate(address: string, role: WorkspaceParticipant["role"]) {
    setCopied(false);
    setLink(null);
    const response = await change({ action: "invite", id, email: address, role });
    if (!response?.url) return;
    setLink({ email: address, url: response.url, id: response.id });
    setEmail("");
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const previous = participants.find(person => person.email === email.trim().toLowerCase());
    void generate(email.trim(), previous?.role ?? "viewer");
  }
  return <section className="wp-sharing">
    <h3><UsersRound size={18} />{copy.invite}</h3>
    <form onSubmit={submit}>
      <input aria-label={copy.invite} type="email" autoComplete="off" placeholder="name@example.com"
        value={email} required disabled={busy} maxLength={254} onChange={e => setEmail(e.target.value)} />
      <button className="primary-button" type="submit" disabled={busy}>{copy.link}</button>
    </form>
    <small>{copy.inviteHint}</small>
    {link && <div className="wp-link">
      <strong>{link.email}</strong>
      <small>{copy.ready}</small>
      <input aria-label={copy.copy} value={link.url} readOnly onFocus={e => e.target.select()} />
      <div className="wp-actions">
        <a className="ghost-button" href={`mailto:${encodeURIComponent(link.email)}?subject=${encodeURIComponent(copy.invitations)}&body=${encodeURIComponent(link.url)}`}>
          <Mail size={16}/>{copy.email}
        </a>
        <button type="button" className="ghost-button" onClick={async e => {
          const field = e.currentTarget.closest(".wp-link")?.querySelector("input");
          try { await navigator.clipboard.writeText(link.url); setCopied(true); }
          catch { field?.focus(); field?.select(); }
        }}>{copied ? <Check size={16}/> : <Copy size={16}/>}{copied ? copy.copied : copy.copy}</button>
      </div>
    </div>}
    {participants.length > 0 && <details>
      <summary><Settings2 size={17}/>{copy.permission} · {participants.length}</summary>
      {participants.map(person => <div key={person.id} className="wp-participant">
        <strong>{person.email}</strong>
        <small>{copy[person.status]}</small>
        <div className="wp-actions">
          {person.status !== "expired" && person.status !== "declined" &&
            <select value={person.role} aria-label={copy.permission + " · " + person.email}
              disabled={busy} onChange={e => void change({ action: "role", invitationId: person.id,
                role: e.target.value === "editor" ? "editor" : "viewer" })}>
              <option value="viewer">{copy.viewer}</option>
              <option value="editor">{copy.editor}</option>
            </select>}
          {person.status !== "accepted" && <button className="ghost-button" disabled={busy} type="button"
            onClick={() => void generate(person.email, person.role)}>{copy.newLink}</button>}
          {remove === person.id ? <>
            <button className="ghost-button" disabled={busy} type="button" onClick={() => setRemove(null)}>{getMessages(locale).cancelButton}</button>
            <button className="ghost-button danger-button" disabled={busy} type="button" onClick={async () => {
              if (await change({ action: "revoke", invitationId: person.id })) {
                if (link?.id === person.id) setLink(null);
                setRemove(null);
              }
            }}>{copy.revoke}</button>
          </> : <button className="icon-button" type="button" disabled={busy} aria-label={copy.revoke + " · " + person.email}
            title={copy.revoke} onClick={() => setRemove(person.id)}><UserMinus size={17}/></button>}
        </div>
      </div>)}
    </details>}
  </section>;
}

export function InviteInbox({ locale, invitations, busy, respond }: {
  locale: Locale;
  invitations: WorkspaceInvitation[];
  busy: boolean;
  respond: (item: WorkspaceInvitation, status: "accepted" | "declined") => void;
}) {
  if (!invitations.length) return null;
  const copy = workspaceMessages(locale);
  return <section className="wp-inbox">
    <h2><Mail size={18} />{copy.invitations} · {invitations.length}</h2>
    {invitations.map(item => {
      const when = eventClock(item, locale);
      return <article key={item.id} className={item.matched ? "wp-highlight" : ""}>
        <div>
          <small>{item.organizer} · {copy[item.role]}</small>
          <h3>{item.title}</h3>
          <p>{plannerDate(item.date, locale, { dateStyle: "medium" })}
            {item.lastDate !== item.date && " – " + plannerDate(item.lastDate, locale, { dateStyle: "medium" })}
            {" · "}{when ? [when.start, when.end].filter(Boolean).join(" – ") : calendarImportMessages(locale).allDay}</p>
        </div>
        <div className="wp-actions">
          <button type="button" disabled={busy} className="ghost-button" onClick={() => respond(item, "declined")}>{copy.decline}</button>
          <button type="button" disabled={busy} className="primary-button" onClick={() => respond(item, "accepted")}>
            <Check size={17}/>{copy.accept}
          </button>
        </div>
      </article>;
    })}
  </section>;
}
