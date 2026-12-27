import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execPath, stdout } from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new globalThis.URL("..", import.meta.url));
const consumer = await mkdtemp(path.join(tmpdir(), "search-quality-packed-"));
const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: "utf8" });

const page = (head, body) =>
  `<!doctype html><html lang="en"><head>${head}</head><body><main>${body}</main></body></html>`;

try {
  run(
    "npm",
    ["pack", "--ignore-scripts", "--pack-destination", consumer],
    repositoryRoot,
  );
  const tarball = (await readdir(consumer)).find((file) =>
    file.endsWith(".tgz"),
  );
  assert.ok(tarball, "npm pack wrote no tarball");

  await writeFile(
    path.join(consumer, "package.json"),
    JSON.stringify({
      name: "packed-consumer",
      version: "1.0.0",
      private: true,
    }),
  );
  run(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", `./${tarball}`],
    consumer,
  );

  await mkdir(path.join(consumer, "dist"));
  await writeFile(
    path.join(consumer, "dist/index.html"),
    page(
      "<title>Packed smoke test</title>",
      '<h1>Home</h1><a href="/about.html">About</a>',
    ),
  );
  await writeFile(
    path.join(consumer, "dist/about.html"),
    page("", '<h1>About</h1><a href="/">Home</a>'),
  );
  await writeFile(
    path.join(consumer, "search-quality.config.json"),
    JSON.stringify({
      site: { baseUrl: "https://example.com" },
      build: { distDir: "dist" },
    }),
  );

  const cli = path.join(
    consumer,
    "node_modules/@silesiansolutions/search-quality-kit/dist/cli/index.js",
  );
  const report = JSON.parse(
    run(execPath, [cli, "verify", "--report-only", "--json"], consumer),
  );
  const missingTitle = report.findings.filter(
    (finding) =>
      finding.check === "metadata" && finding.code === "missing-title",
  );
  assert.equal(missingTitle.length, 1, "expected one page without a title");
  assert.match(missingTitle[0].url, /about/);

  const lock = JSON.parse(
    await readFile(path.join(consumer, "package-lock.json"), "utf8"),
  );
  const versions = ["cheerio", "domutils", "parse5", "css-what"]
    .map((name) => `${name} ${lock.packages[`node_modules/${name}`]?.version}`)
    .join(", ");
  stdout.write(`Packed package works with ${versions}\n`);
} finally {
  await rm(consumer, { recursive: true, force: true });
}
