import {
  detailsBeforeImage,
  shareImages,
  type ShareImage,
} from "../crawler/shareImages.js";
import type { CrawlResult, PageArtifact } from "../crawler/types.js";
import type { ImageInfo } from "../utils/imageInfo.js";
import {
  loadHtml,
  metaContent,
  normalizedText,
  textFromSelection,
} from "../utils/html.js";
import {
  obviousDescriptionConflict,
  obviousTextConflict,
} from "../utils/consistency.js";
import {
  isHttpUrl,
  isLocalOrStaging,
  normalizeUrl,
  normalizeUrlWithoutQuery,
} from "../utils/urls.js";
import type { CheckDefinition } from "./types.js";
import { finding, pageOptions } from "./types.js";

function realImages(crawl: CrawlResult) {
  if (crawl.mode === "static")
    return (url: string) =>
      crawl.assets.get(normalizeUrlWithoutQuery(url))?.image;
  const byUrl = new Map(crawl.resources?.map((r) => [r.url, r.image]));
  return (url: string) => byUrl.get(url);
}

const declaredPixels = (value?: string) =>
  value && /^\d+$/.test(value) ? Number(value) : undefined;

function sizeMismatch(declared: ShareImage, real: ImageInfo) {
  const width = declaredPixels(declared.width),
    height = declaredPixels(declared.height),
    fits = (w: number, h: number) =>
      (width === undefined || width === w) &&
      (height === undefined || height === h);
  if (fits(real.width, real.height)) return undefined;
  // EXIF orientation can swap the sides of a JPEG.
  if (real.type === "image/jpeg" && fits(real.height, real.width))
    return undefined;
  return `${width ?? "?"}x${height ?? "?"}`;
}

const canonicalType = (type: string) =>
  type
    .toLowerCase()
    .replace(/^image\/jpg$/, "image/jpeg")
    .replace(/^image\/apng$/, "image/png");

export const openGraphCheck: CheckDefinition = {
  name: "openGraph",
  description:
    "Checks core Open Graph metadata, canonical consistency, and the declared size, type and tag order of share images.",
  run({ crawl, config }) {
    const out = [];
    const realImage = realImages(crawl);
    const repeated = new Map<
      string,
      {
        code: string;
        suggestion: string;
        images: Set<string>;
        pages: Map<string, PageArtifact>;
      }
    >();
    const report = (
      page: PageArtifact,
      code: string,
      message: string,
      suggestion: string,
      image?: string,
    ) => {
      const entry = repeated.get(message) ?? {
        code,
        suggestion,
        images: new Set<string>(),
        pages: new Map<string, PageArtifact>(),
      };
      if (image) entry.images.add(image);
      entry.pages.set(page.url, page);
      repeated.set(message, entry);
    };
    const fromFile =
      "Generate og:image:width, og:image:height and og:image:type from the published file.";
    for (const p of crawl.pages) {
      const $ = loadHtml(p.html),
        o = pageOptions(p);
      for (const prop of ["og:title", "og:description", "og:url", "og:type"])
        if (!metaContent($, prop))
          out.push(
            finding(
              "open-graph",
              `missing-${prop.slice(3)}`,
              "warning",
              `Missing ${prop}.`,
              `Add ${prop} for reliable social previews.`,
              o,
            ),
          );
      const image = metaContent($, "og:image"),
        url = metaContent($, "og:url"),
        ogTitle = metaContent($, "og:title"),
        ogDescription = metaContent($, "og:description"),
        title = normalizedText(textFromSelection($("title").first())),
        h1 = normalizedText(textFromSelection($("h1").first())),
        description = metaContent($, "description"),
        canonical = $('link[rel~="canonical"]').first().attr("href")?.trim();
      if (config.rules.openGraph.requireImage && !image)
        out.push(
          finding(
            "open-graph",
            "missing-image",
            "warning",
            "Missing required og:image.",
            "Provide a representative image.",
            o,
          ),
        );
      for (const [label, v] of [
        ["og:url", url],
        ["og:image", image],
      ] as const)
        if (v && (!isHttpUrl(v) || isLocalOrStaging(v, config)))
          out.push(
            finding(
              "open-graph",
              "invalid-public-url",
              "error",
              `${label} is not a production absolute URL: ${v}.`,
              "Use a production absolute URL.",
              o,
            ),
          );
      try {
        if (url && canonical && normalizeUrl(url) !== normalizeUrl(canonical))
          out.push(
            finding(
              "open-graph",
              "url-canonical-mismatch",
              "warning",
              `og:url '${url}' differs from canonical '${canonical}'.`,
              "Align og:url with canonical.",
              o,
            ),
          );
      } catch {
        // Invalid URLs are reported above.
      }
      if (
        ogTitle &&
        title &&
        h1 &&
        obviousTextConflict(ogTitle, title) &&
        obviousTextConflict(ogTitle, h1)
      )
        out.push(
          finding(
            "open-graph",
            "title-mismatch",
            "warning",
            `og:title '${ogTitle}' conflicts with both title and H1.`,
            "Keep the social title semantically aligned; exact wording and brand suffixes may differ.",
            o,
          ),
        );
      if (
        ogDescription &&
        description &&
        ogDescription.length >= 30 &&
        description.length >= 30 &&
        obviousDescriptionConflict(ogDescription, description)
      )
        out.push(
          finding(
            "open-graph",
            "description-mismatch",
            "warning",
            "og:description conflicts with the meta description.",
            "Keep both descriptions semantically aligned; exact wording is not required.",
            o,
          ),
        );
      const misplaced = detailsBeforeImage($);
      if (misplaced.length)
        report(
          p,
          "image-property-order",
          `Declared before og:image, so parsers can ignore it: ${misplaced.sort().join(", ")}.`,
          "Put og:image first, then the properties that describe it.",
        );
      for (const declared of shareImages($, p.url)) {
        const real = realImage(declared.url);
        if (!real) continue;
        // A host may convert /card.png?w=1200; the built file is the original.
        if (
          crawl.mode === "static" &&
          /[?&](w|h|width|height|size|resize|fm|format)=/i.test(declared.url)
        )
          continue;
        const size = sizeMismatch(declared, real);
        if (size)
          report(
            p,
            "image-size-mismatch",
            `og:image is declared as ${size}, but the file is ${real.width}x${real.height}.`,
            fromFile,
            declared.url,
          );
        if (declared.type && canonicalType(declared.type) !== real.type)
          report(
            p,
            "image-type-mismatch",
            `og:image:type is '${declared.type}', but the file is ${real.type}.`,
            fromFile,
            declared.url,
          );
      }
    }
    // One template error usually repeats on every page, so it is one finding.
    for (const [message, { code, suggestion, images, pages }] of repeated) {
      const [first, ...others] = [...pages.values()].sort((a, b) =>
        a.url < b.url ? -1 : 1,
      );
      out.push(
        finding("open-graph", code, "warning", message, suggestion, {
          ...pageOptions(first!),
          relatedUrls: [...images, ...others.map((page) => page.url)],
        }),
      );
    }
    return out;
  },
};
