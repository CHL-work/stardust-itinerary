import { documentLanguage, getMessages, type Locale } from "@/lib/i18n";
import { mcpMessages } from "@/lib/mcp/i18n";

type ConsentProps = {
  locale: Locale;
  clientName: string;
  callbackOrigin: string;
  tripName: string;
  action: string;
  fields: Record<string, string>;
  canWrite: boolean;
  offline?: boolean;
};

/** Server-rendered: neither the approval nor the read-only choice requires JavaScript. */
export function McpConsent({ locale, clientName, callbackOrigin, tripName, action, fields, canWrite, offline }: ConsentProps) {
  const copy = mcpMessages(locale);
  return <main className="auth-page" lang={documentLanguage(locale)}>
    <section className="auth-panel mcp-consent">
      <p className="eyebrow">{getMessages(locale).appName} · MCP</p>
      <h1>{copy.title}</h1>
      <dl className="mcp-request">
        <dt>{copy.app}</dt><dd><bdi>{clientName}</bdi></dd>
        <dt>{copy.redirect}</dt><dd><bdi dir="ltr">{callbackOrigin}</bdi></dd>
        <dt>{copy.trip}</dt><dd><bdi>{tripName}</bdi></dd>
      </dl>
      <p><strong>{copy.trust}</strong></p>
      <p>{copy.permission}</p>
      <form method="post" action={action}>
        {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
        {canWrite && <label className="mcp-scope">
          <input name="write" type="checkbox" value="yes" defaultChecked />
          <span>{copy.changes}</span>
        </label>}
        <p className="auth-note">{offline ? copy.extended : copy.brief} {copy.revoke}</p>
        <div className="dialog-actions">
          <button type="submit" name="decision" value="deny" className="auth-secondary">{copy.deny}</button>
          <button type="submit" name="decision" value="allow" className="auth-primary">{copy.allow}</button>
        </div>
      </form>
    </section>
  </main>;
}

export function McpConsentUnavailable({ locale, signInHref }: { locale: Locale; signInHref?: string }) {
  const copy = mcpMessages(locale);
  return <main className="auth-page" lang={documentLanguage(locale)}>
    <section className="auth-panel">
      <p className="eyebrow">{getMessages(locale).appName} · MCP</p>
      <h1>{copy.title}</h1>
      {signInHref
        ? <a className="auth-primary" href={signInHref}>{copy.login}</a>
        : <p role="alert">{copy.invalid}</p>}
    </section>
  </main>;
}
