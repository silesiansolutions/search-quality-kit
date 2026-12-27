import { spawnSync } from "node:child_process";
import path from "node:path";

export default function buildPackage() {
  const result = spawnSync("npm", ["run", "build"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    encoding: "utf8",
  });
  if (result.status !== 0)
    throw new Error(
      `Could not build the public package entrypoint: ${result.stderr}`,
    );
}
