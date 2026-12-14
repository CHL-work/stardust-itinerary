import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { McpConnectionList, McpConnections } from "@/components/mcp-connections";
import { McpConsent, McpConsentUnavailable } from "@/components/mcp-consent";
import { documentLanguage, locales } from "@/lib/i18n";
import { mcpMessages } from "@/lib/mcp/i18n";

const target = {
  clientName: "Travel <script>client</script>",
  callbackOrigin: "https://callback.example",
  tripName: "A & B",
  canWrite: true,
};
const consent = {
  ...target, locale: "en" as const, action: "/oauth/consent", fields: { request: "opaque-request" },
};

describe("AI connections and per-trip consent", () => {
  it.each(locales)("explains the trip audience and posts a deliberate consent decision in %s", (locale) => {
    const copy = mcpMessages(locale);
    const html = renderToStaticMarkup(createElement(McpConsent, { ...consent, locale }));
    expect(html).toContain(`lang="${documentLanguage(locale)}"`);
    expect(html).toContain(copy.permission);
    expect(html).toContain(copy.trust);
    expect(html).toContain(copy.changes);
    expect(html).toContain(copy.brief);
    expect(html).toContain("<bdi>Travel &lt;script&gt;client&lt;/script&gt;</bdi>");
    expect(html).toContain('<bdi dir="ltr">https://callback.example</bdi>');
    expect(html).toContain("<bdi>A &amp; B</bdi>");
    expect(html).not.toContain("<script>");
    expect(html).toContain('method="post"');
    expect(html).toContain('action="/oauth/consent"');
    expect(html).toContain('name="request" value="opaque-request"');
    expect(html).toMatch(/<input [^>]*type="checkbox"[^>]*checked=""/u);
    expect(html).toContain('name="write"');
    expect(html).toContain('value="yes"');
    const buttons = html.match(/<button [^>]*name="decision"[^>]*>/gu) ?? [];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toContain('value="deny"');
    expect(buttons[1]).toContain('value="allow"');
  });

  it("uses neutral Cantonese and never upgrades read-only consent", () => {
    expect(mcpMessages("zh-HK-lihkg")).toEqual(mcpMessages("zh-HK"));
    const html = renderToStaticMarkup(createElement(McpConsent, { ...consent, canWrite: false, offline: true }));
    expect(html).toContain(mcpMessages("en").extended);
    expect(html).toContain(mcpMessages("en").permission);
    expect(html).not.toContain('name="write"');
    expect(html).not.toContain(mcpMessages("en").changes);
  });

  it("offers no consent for invalid or unauthenticated requests", () => {
    const error = renderToStaticMarkup(createElement(McpConsentUnavailable, { locale: "en" }));
    const login = renderToStaticMarkup(createElement(McpConsentUnavailable, { locale: "en", signInHref: "/login" }));
    expect(error).toContain(mcpMessages("en").invalid);
    expect(login).toContain('href="/login"');
    expect(error + login).not.toContain("<form");
  });

  it("loads only on expansion, with a clear distinction between no grants and active access", () => {
    const request = vi.fn();
    const section = renderToStaticMarkup(createElement(McpConnections, { locale: "en", request }));
    expect(section).toContain('data-section="mcp"');
    expect(section).not.toContain('open=""');
    expect(request).not.toHaveBeenCalled();
    const props = { locale: "en" as const, disabled: true, revoke: vi.fn() };
    expect(renderToStaticMarkup(createElement(McpConnectionList, { ...props, connections: [] }))).toContain(mcpMessages("en").none);
    const html = renderToStaticMarkup(createElement(McpConnectionList, { ...props, connections: [
      { ...target, id: "grant-a" }, { ...target, id: "grant-b", tripName: "Other trip", canWrite: false },
    ] }));
    expect(html).toContain("Read only");
    expect(html).toContain("Read and propose");
    expect(html).toContain("Other trip");
    expect(html).toContain(target.callbackOrigin);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("grant-");
    expect(html.match(/disabled=""/gu)).toHaveLength(2);
  });
});
