import { spawnSync } from "node:child_process";
import path from "node:path";
import type { TestProject } from "vitest/node";

function build() {
  const result = spawnSync("npm", ["run", "build"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    encoding: "utf8",
  });
  if (result.status !== 0)
    throw new Error(
      `Could not build the public package entrypoint: ${result.stderr}`,
    );
}

export default function buildPackage(project: TestProject) {
  build();
  project.onTestsRerun(build);
}
