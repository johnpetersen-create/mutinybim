/**
 * @jest-environment node
 *
 * documents.compareUnderlayLinework with `sheets`: the two CAD revisions are
 * compared as before, and each is cross-checked against its PDF sheet. A
 * partition added to the DXF but missing from the reissued PDF is named.
 *
 * Fails on main: the option is ignored and the result has no sheetCheck.
 */
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";

const EMPTY: ModelState = { modelId: "sheet-check-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

type Line = { x1: number; y1: number; x2: number; y2: number };
const WALL: Line = { x1: 0, y1: 0, x2: 6000, y2: 0 };
const PARTITION: Line = { x1: 3000, y1: 0, x2: 3000, y2: 2500 };
// The PDF sheet prints the plan at 1:100, in points.
const onSheet = (l: Line): Line => ({ x1: (l.x1 * 72) / 2540, y1: (l.y1 * 72) / 2540, x2: (l.x2 * 72) / 2540, y2: (l.y2 * 72) / 2540 });

async function compare(withSheets: boolean) {
  const run = (ctx: ScriptContext) => {
    const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
    const host = { kind: "level", level } as const;
    const dxf = (name: string, segments: Line[]) => documents.linkCad(ctx, { name, format: "dxf", host, vectors: { unit: "mm", layers: [{ name: "A-WALL" }], segments } });
    const pdf = (name: string, segments: Line[]) =>
      documents.linkCad(ctx, { name, format: "pdf", page: 1, host, paperScale: "1:100", vectors: { layers: [{ name: "PDF" }], segments: segments.map(onSheet) } });
    const before = dxf("Plan R1.dxf", [WALL]);
    const after = dxf("Plan R2.dxf", [WALL, PARTITION]);
    const sheets = { before: pdf("Plan R1.pdf", [WALL]), after: pdf("Plan R2.pdf", [WALL]) };
    ctx.report("Compare", documents.compareUnderlayLinework(ctx, before, after, { grid: units.mm(1), ...(withSheets ? { sheets } : {}) }));
  };
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["drawing_underlay"] }, parameters: {}, run });
  const out = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:sheet-check" });
  if (out.kind !== "edits") throw new Error(`Expected layout output, got ${out.kind}.`);
  return out.report?.[0]?.value as Record<string, unknown>;
}

it("names the CAD change the reissued sheet does not show", async () => {
  const result = await compare(true);
  expect(result).toMatchObject({ unchanged: 1, addedCount: 1, removedCount: 0 });
  expect(result.sheetCheck).toMatchObject({
    agreedCount: 0,
    cadOnlyCount: 1,
    cadOnly: [{ change: "added", startMm: { x: 3000, y: 0, z: 0 }, endMm: { x: 3000, y: 2500, z: 0 } }],
    sheetOnlyCount: 0,
    summary: "1 CAD change in Plan R2.dxf is not fully shown on the sheet Plan R2.pdf. Ask the author which file is current and for a matching reissue before replacing the earlier pair.",
  });
});

it("leaves the plain revision comparison unchanged without sheets", async () => {
  const result = await compare(false);
  expect(result).toMatchObject({ unchanged: 1, addedCount: 1, removedCount: 0 });
  expect(result).not.toHaveProperty("sheetCheck");
});
