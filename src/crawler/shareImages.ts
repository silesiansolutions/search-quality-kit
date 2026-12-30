import type { CheerioAPI } from "cheerio";
import { isHttpUrl, normalizeUrl } from "../utils/urls.js";

export interface ShareImage {
  /** Normalized absolute URL. */
  url: string;
  width?: string;
  height?: string;
  type?: string;
}

const DETAILS = {
  "og:image:width": "width",
  "og:image:height": "height",
  "og:image:type": "type",
} as const;

const isDetail = (name: string): name is keyof typeof DETAILS =>
  Object.hasOwn(DETAILS, name);

export const declaresDetails = (image: ShareImage) =>
  Boolean(image.width || image.height || image.type);

function resolve(value: string, pageUrl: string) {
  try {
    const url = normalizeUrl(value, pageUrl);
    return isHttpUrl(url) ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Images a page offers to link previews. `og:image:*` properties describe the
 * `og:image` before them, so tags are read in document order.
 */
export function shareImages($: CheerioAPI, pageUrl: string): ShareImage[] {
  const images: ShareImage[] = [];
  const twitter: ShareImage[] = [];
  let current: ShareImage | undefined;
  $("meta").each((_, meta) => {
    const name = ($(meta).attr("property") ?? $(meta).attr("name") ?? "")
      .trim()
      .toLowerCase();
    const content = $(meta).attr("content")?.trim();
    if (!content) {
      if (name === "og:image") current = undefined;
      return;
    }
    if (isDetail(name)) {
      if (current) current[DETAILS[name]] ??= content;
      return;
    }
    const isOpenGraph = name === "og:image" || name === "og:image:url";
    if (!isOpenGraph && name !== "twitter:image") return;
    const url = resolve(content, pageUrl);
    if (!isOpenGraph) {
      if (url) twitter.push({ url });
      return;
    }
    if (name === "og:image:url" && current && current.url === url) return;
    current = url ? { url } : undefined;
    if (current) images.push(current);
  });
  return [...images, ...twitter];
}
