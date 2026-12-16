/**
 * Convert one linked IFC file to That Open Fragments, in its own process so a
 * large file never blocks the dev server or shares its memory. The dev server
 * names both paths (inside its linked models folder); nothing here takes a
 * path from a person.
 *
 *   node --import tsx linked-convert.ts <in.ifc> <out.frag>
 *
 * Prints one JSON line: `{ ok: true, fragBytes, convertMs }` or `{ ok: false, message }`.
 */
import { createRequire } from "node:module";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import * as FRAGS from "@thatopen/fragments";
import { configureIfcImporter } from "@permitzip/bim-viewer-3d/ifc-import";

// web-ifc no longer exports its package.json; its entry file sits beside the wasm.
const WASM_DIR = path.dirname(createRequire(import.meta.url).resolve("web-ifc")) + path.sep;

async function main(): Promise<void> {
  const [inPath, outPath] = process.argv.slice(2);
  if (!inPath || !outPath) throw new Error("usage: linked-convert.ts <in.ifc> <out.frag>");
  const bytes = await readFile(inPath);
  const importer = configureIfcImporter(new FRAGS.IfcImporter());
  importer.wasm = { absolute: true, path: WASM_DIR };
  const t0 = performance.now();
  const frag = await importer.process({ bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) });
  const convertMs = Math.round(performance.now() - t0);
  const part = `${outPath}.part`;
  await writeFile(part, frag, { flag: "wx" });
  await rename(part, outPath).catch(async (err: unknown) => {
    await rm(part, { force: true });
    throw err;
  });
  process.stdout.write(`${JSON.stringify({ ok: true, fragBytes: frag.byteLength, convertMs })}\n`);
}

main().catch((err: unknown) => {
  // The file's own text never goes back to the page: only that it failed.
  console.error("[linked-convert] the conversion failed", err);
  process.stdout.write(`${JSON.stringify({ ok: false, message: "This file couldn't be read as an IFC model. Export it again as IFC, then link it again." })}\n`);
  process.exitCode = 1;
});
