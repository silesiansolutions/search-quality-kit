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

const metaTags = ($: CheerioAPI) =>
  $("meta")
    .toArray()
    .map((meta) => ({
      name: ($(meta).attr("property") ?? $(meta).attr("name") ?? "")
        .trim()
        .toLowerCase(),
      content: $(meta).attr("content")?.trim(),
    }));

const isRoot = (name: string) => name === "og:image" || name === "og:image:url";

/**
 * Size and type properties placed before the first `og:image`, which that image
 * does not declare again. Parsers read them only after the image they describe.
 */
export function detailsBeforeImage($: CheerioAPI): string[] {
  const tags = metaTags($);
  const first = tags.findIndex(({ name }) => isRoot(name));
  if (first === -1 || !tags[first]!.content) return [];
  const names = (list: typeof tags) =>
    new Set(
      list
        .filter(({ name, content }) => content && isDetail(name))
        .map(({ name }) => name),
    );
  const after = tags.slice(first + 1);
  const next = after.findIndex(
    ({ name, content }) =>
      name === "og:image" && content !== tags[first]!.content,
  );
  const own = names(next === -1 ? after : after.slice(0, next));
  return [...names(tags.slice(0, first))].filter((name) => !own.has(name));
}

/**
 * Images a page offers to link previews. `og:image:*` properties describe the
 * `og:image` before them, so tags are read in document order.
 */
export function shareImages($: CheerioAPI, pageUrl: string): ShareImage[] {
  const images: ShareImage[] = [];
  const twitter: ShareImage[] = [];
  let current: ShareImage | undefined;
  for (const { name, content } of metaTags($)) {
    if (!content) {
      if (name === "og:image") current = undefined;
      continue;
    }
    if (isDetail(name)) {
      if (current) current[DETAILS[name]] ??= content;
      continue;
    }
    if (!isRoot(name) && name !== "twitter:image") continue;
    const url = resolve(content, pageUrl);
    if (!isRoot(name)) {
      if (url) twitter.push({ url });
      continue;
    }
    if (name === "og:image:url" && current && current.url === url) continue;
    current = url ? { url } : undefined;
    if (current) images.push(current);
  }
  return [...images, ...twitter];
}
