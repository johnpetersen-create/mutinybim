// SPDX-License-Identifier: Apache-2.0
/**
 * Export the Showcase to IFC through the script kit (the `export-ifc`
 * example) and keep the file next to what the export says it wrote.
 *
 *   node --import tsx packages/bim-ifc-witness/export-crosscheck/capture.ts <new dir>
 *
 * Writes `<dir>/showcase.ifc` and `<dir>/showcase.export.json`: the export's
 * `metadata` (counts, by_entity, coverage, warnings...) as the tool answer
 * returned it, the file's size and its SHA-384. `crosscheck.py` reads both.
 * Changes no project and no product code.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runExample } from "@permitzip/bim-mcp/examples";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const EXAMPLE = path.join(REPO, "packages/bim-script/examples/export-ifc.ts");

const outArg = process.argv[2];
if (!outArg) {
  process.stderr.write("usage: capture.ts <new output directory>\n");
  process.exit(2);
}
const out = path.resolve(outArg);
await mkdir(out, { recursive: true });
if ((await readdir(out)).length > 0) {
  process.stderr.write(`${out} is not empty. Give a new directory, so an earlier capture is never overwritten.\n`);
  process.exit(2);
}

const started = Date.now();
const run = await runExample(await readFile(EXAMPLE, "utf8"), { repoRoot: REPO, modelId: "showcase-crosscheck", start: "showcase" });
const ifc = (run.exported ?? []).filter((file) => file.fileName.toLowerCase().endsWith(".ifc"));
const [file] = ifc;
if (ifc.length !== 1 || !file) throw new Error(`export-ifc returned ${ifc.length} IFC files; expected one.`);
if (!file.filePath) throw new Error("export-ifc returned no file path: the local host did not write the file.");
if (!file.metadata) throw new Error("export-ifc returned no metadata to check the file against.");

const bytes = await readFile(file.filePath);
if (bytes.byteLength !== file.sizeBytes) throw new Error(`The file has ${bytes.byteLength} bytes; the export said ${file.sizeBytes}.`);
await writeFile(path.join(out, "showcase.ifc"), bytes);
const capture = {
  example: "export-ifc",
  start: "showcase",
  file: "showcase.ifc",
  size_bytes: bytes.byteLength,
  sha384: createHash("sha384").update(bytes).digest("hex"),
  metadata: file.metadata,
};
await writeFile(path.join(out, "showcase.export.json"), `${JSON.stringify(capture, null, 2)}\n`);
process.stdout.write(`Captured ${bytes.byteLength} bytes of IFC in ${((Date.now() - started) / 1000).toFixed(1)} s: ${out}\n`);
