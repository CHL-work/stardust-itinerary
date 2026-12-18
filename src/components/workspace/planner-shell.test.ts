import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { locales } from "@/lib/i18n";
import { plannerMessages } from "@/lib/workspace/planner-i18n";
import { HomeCard, HomeEditor, PlannerBar } from "./planner-shell";

const date = "2031-03-02";
const empty = { address: null, revision: 0 };
const noop = () => undefined;

describe("personal shell", () => {
  it.each(locales)("retains calendar choices and the stay-card layout in %s", locale => {
    const home = renderToStaticMarkup(createElement(HomeCard, { home: empty, locale, edit:noop }));
    expect(home).toContain("stay-card");
    expect(home).toContain(plannerMessages(locale).addHome);
    expect(home).not.toContain("href=");
    const html = renderToStaticMarkup(createElement(PlannerBar, { locale, date, today:date, view:"day", select:noop }));
    expect(html).toContain("new-trip-bar");
    expect(html.match(/aria-pressed/g)).toHaveLength(4);
    expect(html).toContain('type="date"');
  });

  it("accepts ordinary addresses and opens an escaped search only on click", () => {
    const locale="en";
    const html = renderToStaticMarkup(createElement(HomeEditor,{locale,home:empty,busy:false,save:noop}));
    const pattern = new RegExp(html.match(/pattern="([^"]+)"/)![1]);
    expect(pattern.test("56 Maple & 7th")).toBe(true);
    expect(pattern.test("  ")).toBe(false);
    const card = renderToStaticMarkup(createElement(HomeCard,{locale,home:{address:"56 Maple & 7th",revision:1},edit:noop}));
    expect(card).toContain("https://www.google.com/maps/search/?api=1&amp;query=56%20Maple%20%26%207th");
    expect(card).toContain('rel="noreferrer"');
  });
});
