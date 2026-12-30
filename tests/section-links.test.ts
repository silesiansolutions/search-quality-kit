import { afterEach, describe, expect, it, vi } from "vitest";
import { internalLinksCheck } from "../src/checks/internalLinks.js";
import { configSchema } from "../src/config/schema.js";
import { crawlHttp } from "../src/crawler/crawlSite.js";
import type { PageArtifact } from "../src/crawler/types.js";
import { context } from "./helpers.js";

const TEXT = `<p>${"Readable text of the page. ".repeat(6)}</p>`;

const page = (pathname: string, body: string, file: string): PageArtifact => {
  const url = `https://example.com${pathname}`;
  const html = `<html lang="en"><body>${body}${TEXT}</body></html>`;
  return {
    initialUrl: url,
    finalUrl: url,
    url,
    requestUrl: `file://${file}`,
    status: 200,
    html,
    headers: {},
    file,
    bytes: html.length,
  };
};

async function missing(pages: PageArtifact[]) {
  const assets = new Map(
    pages.flatMap((p) => {
      const url = p.url.replace(/\/$/, "");
      return [url, url.replace(/\.html$/, "")].map(
        (key) => [key, { url: key, file: p.file! }] as const,
      );
    }),
  );
  const findings = await internalLinksCheck.run(context({ pages, assets }));
  return findings.filter((f) => f.code === "missing-section");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("links to page sections", () => {
  it("reports sections that exist on neither the same nor the linked page", async () => {
    const findings = await missing([
      page("/a/", '<a href="#gone">1</a><a href="/b/#old">2</a>', "/d/a.html"),
      page("/b/", '<h2 id="new">New</h2>', "/d/b.html"),
    ]);
    expect(findings.map((f) => f.message)).toEqual([
      "Link points to a section that does not exist: /a#gone.",
      "Link points to a section that does not exist: /b#old.",
    ]);
    expect(findings[0]).toMatchObject({
      severity: "warning",
      classification: ["local-heuristic"],
    });
  });

  it("reports one missing section once, with every linking page", async () => {
    const link = '<a href="/c/#old">x</a>';
    const findings = await missing([
      page("/b/", link, "/d/b.html"),
      page("/a/", link + link, "/d/a.html"),
      page("/c/", "", "/d/c.html"),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.url).toBe("https://example.com/a/");
    expect(findings[0]?.relatedUrls).toEqual([
      "https://example.com/c#old",
      "https://example.com/b/",
    ]);
  });

  it("accepts ids, named anchors, encoded text and links that need no id", async () => {
    const hrefs = [
      "#plain",
      "#named",
      "#za%C5%BC%C3%B3%C5%82%C4%87",
      "#zażółć",
      "#100%",
      "#50%-ż",
      "#",
      "#top",
      "#TOP",
      "#/route",
      "#!route",
      "#tab=2",
      "#action%3Dopen",
      "#:~:text=Readable",
      "#plain:~:text=Readable",
      "/flat#deep",
      "/flat?from=nav#deep",
      "/elsewhere/#unknown-page",
      "https://other.example/#x",
    ];
    const findings = await missing([
      page(
        "/a/",
        `<h2 id="plain">P</h2><a name="named"></a><h2 id="zażółć">Z</h2><h2 id="100%">H</h2><h2 id="50%-ż">F</h2>${hrefs
          .map((href) => `<a href="${href}">x</a>`)
          .join("")}`,
        "/d/a.html",
      ),
      page("/flat.html", '<h2 id="deep">D</h2>', "/d/flat.html"),
    ]);
    expect(findings).toEqual([]);
  });

  it("treats two encodings of one section as the same link", async () => {
    const findings = await missing([
      page("/a/", '<a href="#%c5%bc">1</a><a href="#ż">2</a>', "/d/a.html"),
    ]);
    expect(findings.map((f) => f.message)).toEqual([
      "Link points to a section that does not exist: /a#ż.",
    ]);
  });

  it("ignores pages of another origin reached by a redirect", async () => {
    const away = page(
      "/repo",
      '<a href="#install">x</a><a href="https://example.com/a/#gone">y</a>',
      "/d/r.html",
    );
    away.url = away.finalUrl = "https://other.example/repo";
    away.initialUrl = "https://example.com/go";
    const findings = await missing([
      page("/a/", '<a href="/go#readme">x</a>', "/d/a.html"),
      away,
    ]);
    expect(findings).toEqual([]);
  });

  it("does not take a form field name for a section", async () => {
    const findings = await missing([
      page("/a/", '<input name="email"><a href="#email">x</a>', "/d/a.html"),
    ]);
    expect(findings).toHaveLength(1);
  });

  it("stays silent about app shells and pages with a base element", async () => {
    const shell = page("/app/", "", "/d/app.html");
    shell.html = '<html><body><div id="root"></div></body></html>';
    const based = page("/based/", '<a href="#gone">x</a>', "/d/based.html");
    based.html = based.html.replace("<body>", '<base href="/a/"><body>');
    const findings = await missing([
      page("/a/", '<a href="/app/#settings">x</a>', "/d/a.html"),
      shell,
      based,
    ]);
    expect(findings).toEqual([]);
  });

  it("lists a page crawled under two addresses once", async () => {
    const findings = await missing([
      page("/a/", '<a href="#gone">x</a>', "/d/a.html"),
      page("/a/", '<a href="#gone">x</a>', "/d/a.html"),
    ]);
    expect(findings.map((f) => [f.url, f.relatedUrls])).toEqual([
      ["https://example.com/a/", ["https://example.com/a#gone"]],
    ]);
  });

  it("follows redirects and ignores failed pages over HTTP", async () => {
    const body = (inner: string) =>
      `<html lang="en"><body>${inner}${TEXT}</body></html>`;
    const pages: Record<string, () => Response> = {
      "/": () =>
        new Response(
          body(
            '<a href="/old#kept">1</a><a href="/old#lost">2</a><a href="/removed#x">3</a>',
          ),
          { headers: { "content-type": "text/html" } },
        ),
      "/old": () =>
        new Response("", { status: 301, headers: { location: "/new" } }),
      "/new": () =>
        new Response(body('<h2 id="kept">K</h2>'), {
          headers: { "content-type": "text/html" },
        }),
      "/removed": () =>
        new Response(body(""), {
          status: 404,
          headers: { "content-type": "text/html" },
        }),
    };
    vi.stubGlobal(
      "fetch",
      async (input: string) =>
        pages[new URL(input).pathname]?.() ?? new Response("", { status: 404 }),
    );
    const config = configSchema.parse({
      site: { baseUrl: "https://example.com" },
      crawl: { mode: "http" },
    });
    const crawl = await crawlHttp("https://example.com", config);
    const findings = await internalLinksCheck.run({ crawl, config });
    expect(
      findings
        .filter((f) => f.code === "missing-section")
        .map((f) => f.message),
    ).toEqual(["Link points to a section that does not exist: /new#lost."]);
  });
});
