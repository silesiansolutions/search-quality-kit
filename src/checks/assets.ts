import { pageResources } from "../crawler/resources.js";
import { shareImages } from "../crawler/shareImages.js";
import type { ResourceKind } from "../crawler/types.js";
import { loadHtml } from "../utils/html.js";
import { normalizeUrlWithoutQuery, sameOrigin } from "../utils/urls.js";
import type { CheckDefinition } from "./types.js";
import { finding } from "./types.js";

const BROKEN_CODE: Record<ResourceKind, string> = {
  image: "broken-image",
  script: "broken-script",
  stylesheet: "broken-stylesheet",
  "share-image": "broken-share-image",
};

const label = (kind: ResourceKind) =>
  kind === "share-image" ? "share image" : kind;

function pageList(pages: string[]) {
  return pages.length === 1 ? "1 page" : `${pages.length} pages`;
}

export const assetsCheck: CheckDefinition = {
  name: "assets",
  description:
    "Checks that same-origin images, share images, scripts, and stylesheets exist in the build (static) or answer with a success status (HTTP).",
  run({ crawl, config }) {
    const out = [];
    if (crawl.mode === "static") {
      const missing = new Map<
        string,
        { kind: ResourceKind; pages: string[] }
      >();
      const collect = (kind: ResourceKind, rawUrl: string, page: string) => {
        if (!sameOrigin(rawUrl, crawl.publicBaseUrl)) return;
        let key: string;
        try {
          key = normalizeUrlWithoutQuery(rawUrl);
        } catch {
          return;
        }
        if (crawl.assets.has(key)) return;
        const entry = missing.get(key) ?? { kind, pages: [] };
        // A file the pages also render keeps its finding as it was.
        if (kind === "share-image" && entry.kind !== kind) return;
        if (!entry.pages.includes(page)) entry.pages.push(page);
        missing.set(key, entry);
      };
      for (const p of crawl.pages)
        for (const resource of pageResources(p.html, p.url))
          collect(resource.kind, resource.url, p.url);
      for (const p of crawl.pages)
        for (const image of shareImages(loadHtml(p.html), p.url))
          // Without an extension it is likely an endpoint, not a built file.
          if (/\.\w+$/.test(new URL(image.url).pathname))
            collect("share-image", image.url, p.url);
      for (const [url, entry] of missing) {
        const pages = [...entry.pages].sort();
        out.push(
          finding(
            "assets",
            "missing-static-asset",
            "warning",
            `Referenced ${label(entry.kind)} is absent from the build output: ${new URL(url).pathname} (${pageList(pages)}).`,
            "Emit the file in the build, or fix the reference.",
            { url: pages[0]!, relatedUrls: [url, ...pages.slice(1)] },
          ),
        );
      }
      return out;
    }
    for (const resource of crawl.resources ?? []) {
      if (resource.status >= 200 && resource.status < 400) continue;
      const pages = resource.referencedBy;
      out.push(
        finding(
          "assets",
          BROKEN_CODE[resource.kind],
          "warning",
          resource.status
            ? `Referenced ${label(resource.kind)} returns HTTP ${resource.status}: ${resource.url} (${pageList(pages)}).`
            : `Referenced ${label(resource.kind)} did not respond (${resource.failure ?? "network"}): ${resource.url} (${pageList(pages)}).`,
          "Publish the resource, or fix the reference.",
          {
            ...(pages[0] ? { url: pages[0] } : {}),
            relatedUrls: [resource.url, ...pages.slice(1)],
          },
        ),
      );
    }
    if (crawl.resourcesTruncated)
      out.push(
        finding(
          "assets",
          "request-limit",
          "info",
          `Resource requests stopped at crawl.maxResources (${config.crawl.maxResources}); the remaining resources were not checked.`,
          "Raise crawl.maxResources if every resource must be verified.",
          { url: crawl.publicBaseUrl },
        ),
      );
    return out;
  },
};
