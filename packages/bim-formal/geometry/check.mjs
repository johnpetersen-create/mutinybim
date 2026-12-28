import { readFile, stat } from "node:fs/promises";
import { roomCoverage } from "./room-coverage.mjs";

const [path, ...extra] = process.argv.slice(2);
if (!path || extra.length) {
  console.error("Usage: node packages/bim-formal/geometry/check.mjs <plan.json>");
  process.exitCode = 2;
} else {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 256 * 1024) throw new Error("Choose a JSON file no larger than 256 KiB.");
    const result = roomCoverage(JSON.parse(await readFile(path, "utf8")));
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== "checked") process.exitCode = 2;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
