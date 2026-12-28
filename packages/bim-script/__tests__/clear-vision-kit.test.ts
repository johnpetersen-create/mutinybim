/**
 * @jest-environment node
 *
 * civil.clearVision through a script: lengths in any unit, a refusal for a missing basis or a partial read, and no edit.
 */
import { DEFAULT_SETTINGS, asElementId, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "@permitzip/bim-pack-civil";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, civil, defineScript, runScript, sliceModel, units, type CivilClearVisionReview, type CivilClearVisionSpec, type ScriptContext } from "../src";

const { ft, m } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const set = PackSet.create([CIVIL_PACK]);
const spec: CivilClearVisionSpec = { corner: at(0, 0), ends: [at(25, 0), at(0, 25)], band: { bottom: units.in(30), top: ft(8) }, above: { elevation: ft(0) }, basis: "Test values" };

async function run(body: (ctx: ScriptContext) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, elements: readonly BimElement[] = []) {
  bindModelPacks("clear-vision", set);
  const model: ModelState = { modelId: "clear-vision", revision: 0 as Revision, elements: Object.fromEntries(elements.map((el) => [el.id, el])), connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { body(ctx); ctx.report("done", true); } });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), scriptHash: "sha256:clear-vision", values: {}, packs: set });
}

/** Something a script that reads only levels never sees. */
const grid: BimElement = { id: asElementId("g"), kind: "grid", version: 1, authoredRev: {}, partition: { building: "B1", level: "L1", discipline: "arch" }, label: "A", start: { x: 0, y: 0 }, end: { x: 0, y: 1000 } } as unknown as BimElement;

describe("civil.clearVision", () => {
  it("finds a wall the same script just placed, and reads the same triangle in other units", async () => {
    const seen: CivilClearVisionReview[] = [];
    await run((ctx) => {
      const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      seen.push(civil.clearVision(ctx, spec));
      building.wall(ctx, { id: "w", level, from: at(4, 4), to: at(10, 4), thickness: units.in(8), height: ft(6) });
      seen.push(civil.clearVision(ctx, { ...spec, ends: [{ x: m(7.62), y: m(0) }, { x: m(0), y: m(7.62) }] }));
    });
    expect(seen.map((r) => [r.status, r.findings.map((f) => f.inBandMm)])).toEqual([["clear", []], ["intrusions", [{ bottom: 762, top: 1828.8 }]]]);
    expect(seen[1]?.triangleMm).toEqual(seen[0]?.triangleMm);
  });

  it("refuses with no basis, an unknown option, or a read that didn't take in the whole model", async () => {
    await expect(run((ctx) => { civil.clearVision(ctx, { ...spec, basis: "" }); })).rejects.toThrow(/basis/);
    await expect(run((ctx) => { civil.clearVision(ctx, { ...spec, eyeHeight: ft(3) } as CivilClearVisionSpec); })).rejects.toThrow(/eyeHeight/);
    await expect(run((ctx) => { civil.clearVision(ctx, spec); }, { levels: true }, [grid])).rejects.toThrow(/reads: \{ all: true \}/);
  });
});
