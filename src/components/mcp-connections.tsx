"use client";

import { Copy, Unplug } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { AiSection, useAiSectionOpen } from "@/components/ai-section";
import { InfoTip } from "@/components/info-tip";
import { aiTabMessages } from "@/lib/ai/ai-tab-i18n";
import { infoTipLabel } from "@/lib/app/info-tip-i18n";
import type { Locale } from "@/lib/i18n";
import { mcpMessages } from "@/lib/mcp/i18n";

type Props = { locale: Locale; request: <T>(url: string, init?: RequestInit) => Promise<T> };
type Connection = { id: string; clientName: string; callbackOrigin: string; tripName: string; canWrite: boolean };
const endpoint = "/api/mcp/connections";

export function McpConnections({ locale, request }: Props) {
  const [open, setOpen] = useAiSectionOpen("mcp", false);
  return <AiSection id="mcp" title={mcpMessages(locale).section} open={open} onOpenChange={setOpen}>
    {open && <ConnectionsPanel locale={locale} request={request} />}
  </AiSection>;
}

function ConnectionsPanel({ locale, request }: Props) {
  const copy = mcpMessages(locale);
  const tab = aiTabMessages(locale);
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [revoking, setRevoking] = useState(false);
  const [notice, setNotice] = useState<"copied" | "copyFailed" | "disconnected" | "failed" | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const serverUrl = typeof window === "undefined" ? "" : new URL("/mcp", window.location.origin).href;

  // Load on expansion; also refresh after the user returns from connecting in another tab.
  useEffect(() => {
    if (revoking) return;
    let active: AbortController | undefined;
    const refresh = () => {
      active?.abort();
      active = new AbortController();
      const { signal } = active;
      void request<{ connections: Connection[] }>(endpoint, { cache: "no-store", signal }).then((result) => {
        if (signal.aborted) return;
        setConnections(result.connections);
        setLoadFailed(false);
      }, () => {
        if (signal.aborted) return;
        setConnections(null);
        setLoadFailed(true);
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { active?.abort(); window.removeEventListener("focus", refresh); };
  }, [reload, request, revoking]);

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(serverUrl);
      setNotice("copied");
    } catch {
      input.current?.select();
      setNotice("copyFailed");
    }
  }

  async function revoke(id: string) {
    setRevoking(true);
    setNotice(null);
    try {
      await request(endpoint, { method: "POST", body: JSON.stringify({ id }) });
      setConnections((items) => items?.filter((item) => item.id !== id) ?? null);
      setNotice("disconnected");
    } catch {
      setNotice("failed");
    } finally {
      setRevoking(false);
    }
  }

  return <div className="mcp-panel">
    <p>{copy.setup}<InfoTip label={infoTipLabel(locale)}>{copy.help}</InfoTip></p>
    <div className="mcp-row">
      <input ref={input} aria-label={copy.url} dir="ltr" readOnly value={serverUrl} onFocus={(event) => event.target.select()} />
      <button className="ghost-button" type="button" disabled={!serverUrl} onClick={() => void copyUrl()}>
        <Copy size={16} aria-hidden="true" />{copy.copy}
      </button>
    </div>
    {notice && <p role={notice === "failed" || notice === "copyFailed" ? "alert" : "status"}>{copy[notice]}</p>}
    {connections
      ? <McpConnectionList locale={locale} connections={connections} disabled={revoking} revoke={revoke} />
      : loadFailed
        ? <div className="mcp-row"><p role="alert">{tab.loadFailed}</p>
          <button className="ghost-button" type="button" onClick={() => { setLoadFailed(false); setReload((version) => version + 1); }}>{tab.usageRetry}</button>
        </div>
        : <p role="status">{tab.loading}</p>}
  </div>;
}

export function McpConnectionList({ locale, connections, disabled, revoke }: {
  locale: Locale; connections: Connection[]; disabled: boolean; revoke: (id: string) => void;
}) {
  const copy = mcpMessages(locale);
  if (!connections.length) return <p className="muted-copy">{copy.none}</p>;
  return <ul>{connections.map((item) => <li className="mcp-row" key={item.id}>
    <div>
      <strong><bdi>{item.clientName}</bdi></strong>
      <bdi dir="ltr">{item.callbackOrigin}</bdi>
      <small><bdi>{item.tripName}</bdi> · {item.canWrite ? copy.propose : copy.read}</small>
    </div>
    <button className="ghost-button danger-button" type="button" disabled={disabled}
      aria-label={`${copy.disconnect}: ${item.clientName} · ${item.tripName}`} onClick={() => revoke(item.id)}>
      <Unplug size={16} aria-hidden="true" />{copy.disconnect}
    </button>
  </li>)}</ul>;
}
