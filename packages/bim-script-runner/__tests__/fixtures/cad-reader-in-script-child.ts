/**
 * Bundles the CAD reader the way the script child is bundled
 * (`SCRIPT_CHILD_BUNDLE` on the child's node/cjs options), then reads one
 * synthetic DXF with the bundled copy and with the source, and fails when they
 * disagree. Run by cad-reader-in-script-child.test.ts in plain Node.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { parseCadFile } from "@permitzip/bim-cad";
import { SCRIPT_CHILD_BUNDLE } from "../../src/build";

const HERE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(HERE), "../../../..");

/** A 6000 x 4000 mm room in millimetres ($INSUNITS 4): four walls as LINEs, a door swing ARC and a room label TEXT. */
function syntheticDxf(): string {
  const out: string[] = ["0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1009", "9", "$INSUNITS", "70", "4", "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES"];
  const line = (x1: number, y1: number, x2: number, y2: number) => out.push("0", "LINE", "8", "A-WALL", "10", `${x1}`, "20", `${y1}`, "30", "0", "11", `${x2}`, "21", `${y2}`, "31", "0");
  for (const t of [0, 150]) {
    line(t, t, 6000 - t, t);
    line(6000 - t, t, 6000 - t, 4000 - t);
    line(6000 - t, 4000 - t, t, 4000 - t);
    line(t, 4000 - t, t, t);
  }
  out.push("0", "ARC", "8", "A-DOOR", "10", "1000", "20", "150", "30", "0", "40", "900", "50", "0", "51", "90");
  out.push("0", "TEXT", "8", "A-ANNO", "10", "2500", "20", "2000", "30", "0", "40", "200", "1", "LIVING");
  out.push("0", "ENDSEC", "0", "EOF");
  return `${out.join("\n")}\n`;
}

function summary(read: ReturnType<typeof parseCadFile>) {
  return {
    segments: read.vectors.segments.length,
    texts: (read.vectors.texts ?? []).map((t) => t.text),
    bounds: read.vectors.bounds,
    unit: read.vectors.cadUnit ?? null,
    version: read.vectors.sourceVersion ?? null,
  };
}

async function main(): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cad-reader-script-child-"));
  try {
    const out = path.join(dir, "cad.cjs");
    await build({
      stdin: { contents: "export { parseCadFile } from '@permitzip/bim-cad'", resolveDir: ROOT, loader: "ts" },
      absWorkingDir: ROOT,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      legalComments: "none",
      logLevel: "error",
      tsconfig: path.join(ROOT, "tsconfig.json"),
      outfile: out,
      ...SCRIPT_CHILD_BUNDLE,
    });
    const bundled = createRequire(HERE)(out) as { parseCadFile: typeof parseCadFile };
    const bytes = new TextEncoder().encode(syntheticDxf());
    const expected = summary(parseCadFile(bytes, { fileName: "room.dxf" }));
    const actual = summary(bundled.parseCadFile(bytes, { fileName: "room.dxf" }));
    if (expected.unit !== "mm" || expected.texts.length !== 1) {
      throw new Error(`the source reader itself misread the fixture: ${JSON.stringify(expected)}`);
    }
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`the script child's bundle reads the DXF differently.\nsource:  ${JSON.stringify(expected)}\nbundled: ${JSON.stringify(actual)}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
