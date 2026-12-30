import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assetsCheck } from "../src/checks/assets.js";
import { openGraphCheck } from "../src/checks/openGraph.js";
import { configSchema } from "../src/config/schema.js";
import { crawlHttp, crawlStatic } from "../src/crawler/crawlSite.js";
import { detailsBeforeImage, shareImages } from "../src/crawler/shareImages.js";
import type { CrawlResult } from "../src/crawler/types.js";
import { loadHtml } from "../src/utils/html.js";
import { imageInfo } from "../src/utils/imageInfo.js";

const png = (width: number, height: number) => {
  const bytes = Buffer.alloc(33);
  bytes.write("\x89PNG\r\n\x1a\n", 0, "latin1");
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};

const jpeg = (width: number, height: number, exifBytes = 0) => {
  const exif = Buffer.alloc(exifBytes + 4);
  exif.writeUInt16BE(0xffe1, 0);
  exif.writeUInt16BE(exifBytes + 2, 2);
  const frame = Buffer.alloc(19);
  frame.writeUInt16BE(0xffc2, 0);
  frame.writeUInt16BE(17, 2);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), exif, frame]);
};

const webp = (chunk: string, fill: (bytes: Buffer) => void) => {
  const bytes = Buffer.alloc(40);
  bytes.write("RIFF", 0, "latin1");
  bytes.write("WEBP", 8, "latin1");
  bytes.write(chunk, 12, "latin1");
  fill(bytes);
  return bytes;
};

const og = (image: string, details: Record<string, string | number> = {}) =>
  [
    `<meta property="og:image" content="${image}">`,
    ...Object.entries(details).map(
      ([name, value]) =>
        `<meta property="og:image:${name}" content="${value}">`,
    ),
  ].join("");

const html = (head: string, body = "") =>
  `<html lang="en"><head><title>Page</title>${head}</head><body>${body}</body></html>`;

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

async function audit(crawl: CrawlResult, config: ReturnType<typeof parse>) {
  const findings = [
    ...(await assetsCheck.run({ crawl, config })),
    ...(await openGraphCheck.run({ crawl, config })),
  ];
  return findings.filter((f) => f.check === "assets" || /^image-/.test(f.code));
}

const parse = (mode: "static" | "http", extra: Record<string, unknown> = {}) =>
  configSchema.parse({
    site: { baseUrl: "https://example.com" },
    crawl: { mode },
    ...extra,
  });

async function auditBuild(files: Record<string, string | Buffer>) {
  const root = await mkdtemp(path.join(tmpdir(), "sqk-share-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, "dist", name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  const config = parse("static");
  return audit(await crawlStatic(root, config), config);
}

function serve(files: Record<string, string | Buffer>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const { pathname } = new URL(input);
    calls.push(pathname);
    const body = files[pathname];
    if (body === undefined) return new Response("", { status: 404 });
    return new Response(
      typeof body === "string" ? body : new Uint8Array(body),
      {
        headers: {
          "content-type": typeof body === "string" ? "text/html" : "image/png",
        },
      },
    );
  });
  return calls;
}

async function auditSite(
  files: Record<string, string | Buffer>,
  extra: Record<string, unknown> = {},
) {
  const calls = serve(files);
  const config = parse("http", extra);
  const findings = await audit(
    await crawlHttp("https://example.com", config),
    config,
  );
  return { calls, findings };
}

describe("imageInfo", () => {
  it.each([
    ["PNG", png(1200, 630), "image/png", 1200, 630],
    ["JPEG after EXIF", jpeg(1200, 675, 60_000), "image/jpeg", 1200, 675],
    [
      "GIF",
      Buffer.from([...Buffer.from("GIF89a"), 0x58, 0x02, 0x3b, 0x01]),
      "image/gif",
      600,
      315,
    ],
    [
      "WebP VP8X",
      webp("VP8X", (b) => {
        b.writeUIntLE(1199, 24, 3);
        b.writeUIntLE(629, 27, 3);
      }),
      "image/webp",
      1200,
      630,
    ],
    [
      "WebP VP8L",
      webp("VP8L", (b) => {
        b[20] = 0x2f;
        b.writeUInt32LE((1199 | (629 << 14)) >>> 0, 21);
      }),
      "image/webp",
      1200,
      630,
    ],
    [
      "WebP VP8",
      webp("VP8 ", (b) => {
        b.writeUInt16LE(1200, 26);
        b.writeUInt16LE(630, 28);
      }),
      "image/webp",
      1200,
      630,
    ],
  ])("reads %s", (_, bytes, type, width, height) => {
    expect(imageInfo(bytes)).toEqual({ type, width, height });
  });

  it("returns nothing for other, empty and cut files", () => {
    expect(imageInfo(Buffer.from("<svg></svg>"))).toBeUndefined();
    expect(imageInfo(Buffer.alloc(0))).toBeUndefined();
    expect(imageInfo(png(10, 10).subarray(0, 18))).toBeUndefined();
    expect(imageInfo(jpeg(10, 10, 100).subarray(0, 60))).toBeUndefined();
    expect(imageInfo(webp("VP8X", () => {}).subarray(0, 20))).toBeUndefined();
  });
});

describe("shareImages", () => {
  it("attaches details to the og:image before them", () => {
    const $ = loadHtml(
      html(
        og("https://example.com/a.png", { width: 1, height: 2 }) +
          '<meta property="og:image:url" content="https://example.com/a.png">' +
          og("/relative.png", { width: 9 }) +
          og("", { height: 7 }) +
          og("https://example.com/b.png", { type: "image/png" }) +
          '<meta name="twitter:image" content="https://example.com/c.png">',
      ),
    );
    expect(shareImages($, "https://example.com/p/")).toEqual([
      { url: "https://example.com/a.png", width: "1", height: "2" },
      { url: "https://example.com/relative.png", width: "9" },
      { url: "https://example.com/b.png", type: "image/png" },
      { url: "https://example.com/c.png" },
    ]);
  });
});

describe("detailsBeforeImage", () => {
  const detail = (name: string, content = "1") =>
    `<meta property="og:image:${name}" content="${content}">`;
  const image = (name: string) => og(`https://example.com/${name}.png`);
  const a = image("a");

  it.each([
    ["size before the image", detail("width") + detail("height") + a, 2],
    ["type after the image", detail("width") + a + detail("type"), 1],
    [
      "size only on a second image",
      detail("width") + a + image("b") + detail("width"),
      1,
    ],
    ["og:image:url as the image", detail("width") + detail("url", "/a.png"), 1],
    ["details after the image", a + detail("width"), 0],
    ["size declared again", detail("width") + a + detail("width"), 0],
    [
      "size declared again after a repeated address",
      detail("width") + a + a + detail("width"),
      0,
    ],
    ["empty size", detail("width", "") + a, 0],
    ["empty image", detail("width") + og(""), 0],
    ["no image", detail("width"), 0],
    ["alt text", detail("alt") + a, 0],
  ])("%s", (_, head, count) => {
    expect(detailsBeforeImage(loadHtml(html(head)))).toHaveLength(count);
  });
});

describe("share images in a static build", () => {
  it("reports a size placed before the image, once for all pages", async () => {
    const head =
      '<meta property="og:image:width" content="1200">' +
      '<meta property="og:image:height" content="630">' +
      og("https://example.com/card.png", { type: "image/png" });
    const findings = await auditBuild({
      "index.html": html(head),
      "a/index.html": html(head),
      "card.png": png(500, 500),
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      code: "image-property-order",
      severity: "warning",
      message:
        "Declared before og:image, so parsers can ignore it: og:image:height, og:image:width.",
      suggestion: "Put og:image first, then the properties that describe it.",
      url: "https://example.com/",
      relatedUrls: ["https://example.com/a/"],
    });
  });

  it("reports a share image that is absent, once for all pages", async () => {
    const head = og("https://example.com/none.png?v=2");
    const findings = await auditBuild({
      "index.html": html(head),
      "a/index.html": html(head),
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      code: "missing-static-asset",
      severity: "warning",
      message:
        "Referenced share image is absent from the build output: /none.png (2 pages).",
    });
  });

  it("keeps the finding of a missing image the pages also render", async () => {
    const findings = await auditBuild({
      "index.html": html(og("https://example.com/none.png")),
      "z/index.html": html("", '<img src="/none.png" alt="x">'),
    });
    expect(findings.map((f) => f.message)).toEqual([
      "Referenced image is absent from the build output: /none.png (1 page).",
    ]);
  });

  it("reports a declared size and type that differ from the file", async () => {
    const head = og("https://example.com/card.png", {
      width: 1200,
      height: 630,
      type: "image/png",
    });
    const findings = await auditBuild({
      "index.html": html(head),
      "a/index.html": html(head),
      "card.png": jpeg(1200, 675),
    });
    expect(findings.map((f) => [f.code, f.severity, f.message])).toEqual([
      [
        "image-size-mismatch",
        "warning",
        "og:image is declared as 1200x630, but the file is 1200x675.",
      ],
      [
        "image-type-mismatch",
        "warning",
        "og:image:type is 'image/png', but the file is image/jpeg.",
      ],
    ]);
    expect(findings[0]?.url).toBe("https://example.com/");
    expect(findings[0]?.relatedUrls).toEqual([
      "https://example.com/card.png",
      "https://example.com/a/",
    ]);
  });

  it("reports a template error once for images generated per page", async () => {
    const head = (name: string) =>
      og(`https://example.com/${name}.png`, { type: "image/.png" });
    const findings = await auditBuild({
      "a/index.html": html(head("a")),
      "b/index.html": html(head("b")),
      "a.png": png(1200, 630),
      "b.png": png(1200, 630),
    });
    expect(findings.map((f) => f.message)).toEqual([
      "og:image:type is 'image/.png', but the file is image/png.",
    ]);
    expect(findings[0]?.relatedUrls).toEqual([
      "https://example.com/a.png",
      "https://example.com/b.png",
      "https://example.com/b/",
    ]);
  });

  it("accepts correct, partial, rotated, unreadable and third-party images", async () => {
    const pages = [
      og("https://example.com/ok.png", { width: 1200, height: 630 }),
      og("https://example.com/ok.png", { width: 1200 }),
      og("https://example.com/photo.jpg", {
        width: 600,
        height: 900,
        type: "image/jpg",
      }),
      og("https://example.com/card.svg", { width: 5, height: 5 }),
      og("https://cdn.example.net/x.png", { width: 5, height: 5 }),
      og("https://example.com/ok.png"),
    ];
    const findings = await auditBuild({
      ...Object.fromEntries(
        pages.map((head, i) => [`p${i}/index.html`, html(head)]),
      ),
      "ok.png": png(1200, 630),
      "photo.jpg": jpeg(900, 600),
      "card.svg": "<svg></svg>",
    });
    expect(findings).toEqual([]);
  });
});

describe("share image edge cases", () => {
  it("checks a relative twitter:image but not an image endpoint", async () => {
    const findings = await auditBuild({
      "index.html": html(
        '<meta name="twitter:image" content="/none.png">' +
          og("https://example.com/api/og?title=x"),
      ),
    });
    expect(findings.map((f) => f.message)).toEqual([
      "Referenced share image is absent from the build output: /none.png (1 page).",
    ]);
  });

  it("accepts swapped sides only for a JPEG", async () => {
    const findings = await auditBuild({
      "index.html": html(
        og("https://example.com/card.png", { width: 1200, height: 630 }),
      ),
      "card.png": png(630, 1200),
    });
    expect(findings.map((f) => f.code)).toEqual(["image-size-mismatch"]);
  });

  it("compares cache-busted files but not files resized by the host", async () => {
    const size = { width: 600, height: 315, type: "image/apng" };
    const findings = await auditBuild({
      "a/index.html": html(og("https://example.com/card.png?w=600", size)),
      "b/index.html": html(og("https://example.com/card.png?v=1", size)),
      "c/index.html": html(
        og("https://example.com/card.png?fm=webp", { type: "image/webp" }),
      ),
      "card.png": png(1200, 630),
    });
    expect(findings.map((f) => [f.code, f.url])).toEqual([
      ["image-size-mismatch", "https://example.com/b/"],
    ]);
  });
});

describe("share images over HTTP", () => {
  it("does not request an image on another host", async () => {
    const { calls, findings } = await auditSite({
      "/": html(og("https://cdn.example.net/x.png", { width: 5 })),
    });
    expect(findings).toEqual([]);
    expect(calls).not.toContain("/x.png");
  });

  it("stops reading once the size is known", async () => {
    let chunks = 0;
    vi.stubGlobal("fetch", async (input: string) =>
      new URL(input).pathname === "/card.png"
        ? new Response(
            new ReadableStream({
              pull(controller) {
                chunks += 1;
                controller.enqueue(
                  chunks === 1 ? png(1200, 630) : Buffer.alloc(1024),
                );
              },
            }),
          )
        : new Response(html(og("https://example.com/card.png", { width: 5 })), {
            headers: { "content-type": "text/html" },
          }),
    );
    const config = parse("http");
    const { resources } = await crawlHttp("https://example.com", config);
    expect(resources?.[0]?.image?.width).toBe(1200);
    expect(chunks).toBeLessThan(5);
  });

  it("lists a page reached through a redirect once", async () => {
    vi.stubGlobal("fetch", async (input: string) => {
      const { pathname } = new URL(input);
      if (pathname === "/card.png")
        return new Response(new Uint8Array(png(1200, 630)));
      if (pathname === "/home")
        return new Response("", { status: 301, headers: { location: "/" } });
      if (pathname !== "/") return new Response("", { status: 404 });
      return new Response(
        html(
          og("https://example.com/card.png", { width: 5 }),
          '<a href="/home">Home</a>',
        ),
        { headers: { "content-type": "text/html" } },
      );
    });
    const config = parse("http");
    const findings = await audit(
      await crawlHttp("https://example.com", config),
      config,
    );
    expect(findings.map((f) => [f.code, f.relatedUrls])).toEqual([
      ["image-size-mismatch", ["https://example.com/card.png"]],
    ]);
  });

  it("keeps the kind and page count of a broken image the pages render", async () => {
    const { findings } = await auditSite({
      "/": html(
        og("https://example.com/none.png", { width: 1 }),
        '<a href="/b">B</a>',
      ),
      "/b": html("", '<img src="/none.png" alt="x">'),
    });
    expect(findings.map((f) => [f.code, f.message])).toEqual([
      [
        "broken-image",
        "Referenced image returns HTTP 404: https://example.com/none.png (1 page).",
      ],
    ]);
  });

  it("compares the size of an image the page also renders", async () => {
    const files = {
      "/": html(
        og("https://example.com/card.png", { width: 5, height: 5 }),
        '<img src="/card.png" alt="c">',
      ),
      "/card.png": png(1200, 630),
    };
    expect((await auditSite(files)).findings.map((f) => f.code)).toEqual([
      "image-size-mismatch",
    ]);
  });

  it("does not read image bodies when the openGraph check is off", async () => {
    serve({
      "/": html(og("https://example.com/card.png", { width: 5 })),
      "/card.png": png(1200, 630),
    });
    const crawlWith = async (openGraph: boolean) => {
      const config = parse("http", { checks: { openGraph } });
      const { resources } = await crawlHttp("https://example.com", config);
      return resources?.map((r) => [r.status, r.image?.width]);
    };
    expect(await crawlWith(true)).toEqual([[200, 1200]]);
    expect(await crawlWith(false)).toEqual([[200, undefined]]);
  });

  it("does not call an image broken when its body is cut off", async () => {
    vi.stubGlobal("fetch", async (input: string) =>
      new URL(input).pathname === "/card.png"
        ? new Response(
            new ReadableStream({
              pull(controller) {
                controller.error(new Error("cut"));
              },
            }),
          )
        : new Response(html(og("https://example.com/card.png", { width: 5 })), {
            headers: { "content-type": "text/html" },
          }),
    );
    const config = parse("http");
    expect(
      await audit(await crawlHttp("https://example.com", config), config),
    ).toEqual([]);
  });

  it("reports a broken share image and a wrong declared size", async () => {
    const { findings } = await auditSite({
      "/": html(og("https://example.com/none.png"), '<a href="/b">B</a>'),
      "/b": html(
        og("https://example.com/card.png", { width: 1200, height: 630 }),
      ),
      "/card.png": png(1200, 675),
    });
    expect(findings.map((f) => f.code)).toEqual([
      "broken-share-image",
      "image-size-mismatch",
    ]);
    expect(findings[0]?.message).toBe(
      "Referenced share image returns HTTP 404: https://example.com/none.png (1 page).",
    );
  });

  it("requests an image once and spends the budget on page resources first", async () => {
    const files = {
      "/": html(
        og("https://example.com/card.png", { width: 1, height: 1 }),
        '<img src="/a.png" alt="a"><img src="/card.png" alt="c">',
      ),
      "/a.png": png(1, 1),
      "/card.png": png(1, 1),
    };
    const { calls, findings } = await auditSite(files);
    expect(findings).toEqual([]);
    expect(calls.filter((c) => c === "/card.png")).toHaveLength(1);

    const limited = await auditSite(
      {
        ...files,
        "/": html(
          og("https://example.com/card.png"),
          '<img src="/a.png" alt="a">',
        ),
      },
      { crawl: { mode: "http", maxResources: 1 } },
    );
    expect(limited.calls).toContain("/a.png");
    expect(limited.calls).not.toContain("/card.png");
  });
});
