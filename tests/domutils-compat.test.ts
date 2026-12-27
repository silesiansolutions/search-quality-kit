import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadHtml } from "../src/utils/html.js";

type LockEntry = {
  version?: string;
  link?: boolean;
  dependencies?: Record<string, string>;
};

const lock = JSON.parse(
  readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"),
) as { packages: Record<string, LockEntry> };

describe("domutils compatibility module", () => {
  it("keeps cheerio selectors working on domutils 4", () => {
    const $ = loadHtml(
      '<main><p class="a">one</p><p>two <b>bold</b></p><a href="/x">x</a></main>',
    );
    expect($("p.a:first").text()).toBe("one");
    expect($("p:has(b)").text()).toBe("two bold");
    expect($("main > p:not(.a), a[href^='/']").length).toBe(2);
    expect($("b").closest("main").length).toBe(1);
  });

  it("reads text from deeply nested documents without overflowing the stack", () => {
    const depth = 20_000;
    const $ = loadHtml("<div>".repeat(depth) + "deep" + "</div>".repeat(depth));
    expect($.root().text()).toBe("deep");
  });

  it("is still needed: the locked cheerio asks for domutils 3", () => {
    expect(lock.packages["node_modules/domutils"]?.link).toBe(true);
    expect(
      lock.packages["node_modules/cheerio"]?.dependencies?.domutils,
    ).toMatch(/^\^3\./);
  });
});
