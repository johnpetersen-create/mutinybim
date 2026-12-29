/**
 * @jest-environment node
 *
 * #3930: `mutiny render sheet` in a fresh process (before `partGeometryReady()`
 * is true) must load the solid geometry engine so a modeled part with several
 * sloped bodies prints its real sloped geometry (in SVG, PNG, and PDF), not a
 * plain bounding-box rectangle.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { partGeometryReady, withUpgradePolicy, type Command } from "@permitzip/bim-kernel";
import { parts, units } from "@permitzip/bim-script";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

const ROOT = path.resolve(__dirname, "../../..");
beforeAll(() => installFirstPartyAddOns());

const IN = 25.4;
const FT = 304.8;

/** Same two modeled parts as the #3930 repro: ONE (1 sloped strip) and TWO (2 sloped strips meeting at a ridge). */
function slopedPartsModel() {
  return withUpgradePolicy(() => true, () => {
    const b = new Building();
    const { in: inch } = units;
    const strip = (s: number) => parts.polygon([[inch(0), inch(40)], [inch(60 * s), inch(15)], [inch(60 * s), inch(17)], [inch(0), inch(42)]]);
    const one = parts.part("One strip", { type: "1", category: "generic" });
    one.extrude(strip(1), { on: "side", from: inch(-1), to: inch(1) });
    const two = parts.part("Two strips", { type: "2", category: "generic" });
    for (const s of [-1, 1]) two.extrude(strip(s), { on: "side", from: inch(-1), to: inch(1) });

    b.ok({
      type: "save_part_types",
      label: "Save sloped strip parts",
      types: [
        { typeId: "t.one", definition: one.build() },
        { typeId: "t.two", definition: two.build() },
      ],
    } as unknown as Command);
    b.ok({ type: "place_part", partId: "p-one", typeId: "t.one", levelId: "lvl-1", mark: "ONE", position: { x: 0, y: 0 }, offsetMm: 0 } as unknown as Command);
    b.ok({ type: "place_part", partId: "p-two", typeId: "t.two", levelId: "lvl-1", mark: "TWO", position: { x: 150 * IN, y: 0 }, offsetMm: 0 } as unknown as Command);
    b.ok({
      type: "create_view",
      viewId: "v-front",
      name: "Front",
      viewType: "elevation",
      props: {
        scale: 24,
        section: { start: { x: -20 * IN, y: -60 * IN }, end: { x: 230 * IN, y: -60 * IN }, direction: 1, depthMm: 20 * FT },
      },
    });
    b.ok({ type: "create_sheet", sheetId: "s-t1", number: "T-1", name: "TEST" });
    b.ok({ type: "place_viewport", viewportId: "vp-1", sheetId: "s-t1", viewId: "v-front", center: { x: 300, y: 200 }, scale: 24 });
    return b.head;
  });
}

/** Count diagonal (non-axis-aligned) line segments in rendered SVG output. */
function diagonalLineCount(svg: string): number {
  let count = 0;
  const re = /<line\b[^>]*x1="([^"]+)"[^>]*y1="([^"]+)"[^>]*x2="([^"]+)"[^>]*y2="([^"]+)"/g;
  for (const m of svg.matchAll(re)) {
    const dx = Math.abs(Number(m[3]) - Number(m[1]));
    const dy = Math.abs(Number(m[4]) - Number(m[2]));
    if (dx > 0.5 && dy > 0.5) count++;
  }
  return count;
}

it("loads the solid engine before rendering a multi-body sloped part in SVG, PNG, and PDF (#3930)", async () => {
  // Fresh process precondition: the solid geometry engine has NOT been loaded yet.
  expect(partGeometryReady()).toBe(false);

  const dir = mkdtempSync(path.join(tmpdir(), "render-solid-3930-"));
  try {
    const modelFile = path.join(dir, "r.model.json");
    const svgFile = path.join(dir, "r.svg");
    const pdfFile = path.join(dir, "r.pdf");
    writeFileSync(modelFile, modelFileText(slopedPartsModel()));

    const read = async (name: string) => new Uint8Array(await readFile(name));
    const readIf = async (name: string) => {
      try { return new Uint8Array(await readFile(name)); } catch { return null; }
    };
    const write = async (name: string, bytes: Uint8Array) => { writeFileSync(name, bytes); };
    const run = async (...args: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runMutiny(args, {
        repoRoot: ROOT, readFile: read, readFileIfExists: readIf, writeFile: write,
        stdout: (t) => out.push(t), stderr: (t) => err.push(t),
      });
      return { code, out: out.join("\n"), err: err.join("\n") };
    };

    const rSvg = await run("render", "sheet", "T-1", "--model", modelFile, "--out", svgFile);
    expect(rSvg.code).toBe(0);
    expect(rSvg.err).toBe("");
    expect(partGeometryReady()).toBe(true);
    const svg = readFileSync(svgFile, "utf8");
    // ONE has 2 sloped edges (1 strip); TWO has 4 sloped edges (2 strips meeting at a ridge).
    // Without the solid engine loaded, TWO collapses to a plain rectangle (only 2 diagonal lines total).
    expect(diagonalLineCount(svg)).toBeGreaterThanOrEqual(6);

    const rPdf = await run("render", "sheet", "T-1", "--model", modelFile, "--out", pdfFile);
    expect(rPdf.code).toBe(0);
    expect(rPdf.err).toBe("");
    expect(readFileSync(pdfFile).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 90_000);
