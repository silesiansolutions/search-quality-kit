import type { PageArtifact } from "../crawler/types.js";
import {
  loadHtml,
  normalizedText,
  textFromSelection,
  visibleText,
} from "../utils/html.js";
import {
  displayUrl,
  normalizeUrl,
  normalizeUrlWithoutQuery,
  pathAllowed,
  sameOrigin,
} from "../utils/urls.js";
import type { CheckDefinition } from "./types.js";
import { finding, pageOptions } from "./types.js";
const G =
  "https://developers.google.com/search/docs/crawling-indexing/links-crawlable";
const pageLike = (u: URL) => {
  const f = u.pathname.split("/").pop() ?? "";
  return !f.includes(".") || /\.html?$/.test(f);
};
/** The section a link names, or undefined when no matching id is expected. */
function sectionOf(hash: string) {
  const id = hash.slice(1).split(":~:")[0]!;
  // "#top" needs no id; "#/x", "#!x" and "#tab=2" are read by scripts.
  return !id || /^(top$|\/|!)|=|%3D/i.test(id) ? undefined : id;
}

/** Decodes valid escapes only, so a stray "%" does not spoil the rest. */
function decoded(section: string) {
  return section.replace(/(?:%[0-9a-f]{2})+/gi, (escapes) => {
    try {
      return decodeURIComponent(escapes);
    } catch {
      return escapes;
    }
  });
}

export const internalLinksCheck: CheckDefinition = {
  name: "internalLinks",
  description:
    "Checks empty, malformed, broken, non-production, and orphan links, and links to missing page sections.",
  run({ crawl, config }) {
    const out = [],
      pages = new Map(crawl.pages.map((p) => [normalizeUrl(p.url), p])),
      orphanCandidates = new Map<string, string>();
    if (crawl.mode === "static")
      for (const page of crawl.pages)
        orphanCandidates.set(normalizeUrl(page.url), page.url);
    else
      for (const url of crawl.sitemapUrls)
        if (
          sameOrigin(url, crawl.publicBaseUrl) &&
          pathAllowed(new URL(url).pathname, config)
        )
          orphanCandidates.set(normalizeUrl(url), url);
    const incoming = new Map(
      [...orphanCandidates.keys()].map((url) => [url, 0]),
    );
    const pageByFile = new Map(
      crawl.pages.flatMap((p) =>
        p.file ? [[p.file, normalizeUrl(p.url)]] : [],
      ),
    );
    const incomingKey = (routeKey: string) => {
      if (crawl.mode !== "static" || incoming.has(routeKey)) return routeKey;
      const file = crawl.assets.get(routeKey)?.file;
      return (file && pageByFile.get(file)) ?? routeKey;
    };
    const pageByKey = new Map(pages);
    for (const p of crawl.pages)
      for (const url of [
        p.initialUrl,
        ...(p.redirects ?? []).map((h) => h.url),
      ])
        if (!pageByKey.has(normalizeUrl(url)))
          pageByKey.set(normalizeUrl(url), p);
    const idsByPage = new Map<PageArtifact, Set<string>>();
    const sectionLinks = new Map<
      string,
      {
        target: PageArtifact;
        section: string;
        pages: Map<string, PageArtifact>;
      }
    >();
    const shells = new Map<PageArtifact, boolean>();
    // An app shell may add its ids in the browser, which this kit never runs.
    const isShell = (page: PageArtifact) => {
      const known = shells.get(page);
      if (known !== undefined) return known;
      const shell =
        visibleText(page.html).length < config.rules.renderedHtml.minTextLength;
      shells.set(page, shell);
      return shell;
    };
    const collectSectionLink = (u: URL, from: PageArtifact) => {
      const section = sectionOf(u.hash);
      if (!section) return;
      const key =
        crawl.mode === "static"
          ? incomingKey(normalizeUrlWithoutQuery(u.toString()))
          : normalizeUrl(u.toString());
      const target = pageByKey.get(key);
      if (
        !target ||
        target.status < 200 ||
        target.status >= 300 ||
        !sameOrigin(target.url, crawl.publicBaseUrl) ||
        !sameOrigin(from.url, crawl.publicBaseUrl)
      )
        return;
      const link = `${normalizeUrl(target.url)}#${encodeURIComponent(decoded(section))}`;
      const entry = sectionLinks.get(link) ?? {
        target,
        section,
        pages: new Map<string, PageArtifact>(),
      };
      entry.pages.set(from.url, from);
      sectionLinks.set(link, entry);
    };
    for (const p of crawl.pages) {
      const $ = loadHtml(p.html);
      const ids = new Set<string>();
      $("[id],a[name]").each((_, e) => {
        const id = $(e).attr("id"),
          name = $(e).is("a") ? $(e).attr("name") : undefined;
        if (id) ids.add(id);
        if (name) ids.add(name);
      });
      idsByPage.set(p, ids);
      const hasBase = $("base[href]").length > 0;
      let internalTargets = 0;
      $("a").each((_, a) => {
        const href = ($(a).attr("href") ?? "").trim(),
          o = { ...pageOptions(p), googleDocs: G };
        if (!href) {
          out.push(
            finding(
              "internal-links",
              "empty-href",
              "warning",
              "Link has no usable href.",
              "Use a crawlable href or a button.",
              o,
            ),
          );
          return;
        }
        if (href.startsWith("#")) {
          if (!hasBase) collectSectionLink(new URL(href, p.url), p);
          return;
        }
        if (/^(mailto:|tel:|javascript:|data:)/i.test(href)) return;
        let u: URL;
        try {
          u = new URL(href, p.url);
        } catch {
          out.push(
            finding(
              "internal-links",
              "malformed-href",
              "warning",
              `Malformed href: ${href}.`,
              "Use a valid URL.",
              o,
            ),
          );
          return;
        }
        if (/localhost|127\.0\.0\.1|staging|preview/i.test(u.hostname))
          out.push(
            finding(
              "internal-links",
              "non-production-url",
              "error",
              `Link points to a non-production host: ${u}.`,
              "Use production.",
              o,
            ),
          );
        if (
          u.protocol === "http:" &&
          new URL(p.url).protocol === "https:" &&
          u.hostname === new URL(crawl.publicBaseUrl).hostname
        )
          out.push(
            finding(
              "internal-links",
              "https-to-http",
              "warning",
              `HTTPS page links to the insecure internal URL ${u}.`,
              "Link to the HTTPS URL directly.",
              { ...o, relatedUrls: [u.toString()] },
            ),
          );
        if (!sameOrigin(u.toString(), crawl.publicBaseUrl)) return;
        internalTargets += 1;
        if (!hasBase) collectSectionLink(u, p);
        const n = normalizeUrl(u.toString());
        const routeKey =
          crawl.mode === "static" ? normalizeUrlWithoutQuery(u.toString()) : n;
        const linked = incomingKey(routeKey);
        if (incoming.has(linked))
          incoming.set(linked, (incoming.get(linked) ?? 0) + 1);
        const target = pages.get(n);
        if (target && target.status >= 400)
          out.push(
            finding(
              "internal-links",
              "broken-route",
              "error",
              `Internal link returns ${target.status}: ${u}.`,
              "Fix or remove it.",
              { ...o, relatedUrls: [u.toString()] },
            ),
          );
        else if (
          crawl.mode === "static" &&
          pageLike(u) &&
          !crawl.assets.has(routeKey)
        )
          out.push(
            finding(
              "internal-links",
              "missing-static-route",
              "error",
              `Internal route is absent from build: ${u.pathname}.`,
              "Generate or correct the route.",
              { ...o, relatedUrls: [u.toString()] },
            ),
          );
        if (
          !normalizedText(textFromSelection($(a))) &&
          !$(a).attr("aria-label") &&
          !$(a).find("img[alt]").length
        )
          out.push(
            finding(
              "internal-links",
              "empty-anchor-text",
              "warning",
              `Link to ${u.pathname} has no text or label.`,
              "Add descriptive link text.",
              o,
            ),
          );
      });
      if (p.status === 200 && internalTargets === 0)
        out.push(
          finding(
            "internal-links",
            "no-outgoing-links",
            "info",
            "Page has no crawlable internal links.",
            "Link to related pages so crawlers can continue from this page.",
            { ...pageOptions(p), googleDocs: G },
          ),
        );
    }
    for (const [link, { target, section, pages: from }] of sectionLinks) {
      const ids = idsByPage.get(target)!,
        name = decoded(section);
      if (ids.has(section) || ids.has(name)) continue;
      if (isShell(target)) continue;
      const [first, ...others] = [...from.values()].sort((a, b) =>
        a.url < b.url ? -1 : 1,
      );
      out.push(
        finding(
          "internal-links",
          "missing-section",
          "warning",
          `Link points to a section that does not exist: ${displayUrl(link)}#${name}.`,
          "Link to an id that exists on the target page, or restore the old id on its heading.",
          {
            ...pageOptions(first!),
            classification: ["local-heuristic"],
            relatedUrls: [link, ...others.map((page) => page.url)],
          },
        ),
      );
    }
    const entries = new Set(
      config.crawl.entrypoints.map((e) => normalizeUrl(e, crawl.publicBaseUrl)),
    );
    for (const [normalized, count] of incoming) {
      if (count > 0 || entries.has(normalized)) continue;
      const url = orphanCandidates.get(normalized)!;
      out.push(
        finding(
          "internal-links",
          "orphan-page",
          "warning",
          crawl.mode === "http"
            ? `Sitemap page is not reachable from crawled internal links: ${url}.`
            : `Built page has no incoming link: ${url}.`,
          "Add a crawlable internal link or exclude the intentionally isolated route with crawl.exclude.",
          { url, googleDocs: G },
        ),
      );
    }
    return out;
  },
};
