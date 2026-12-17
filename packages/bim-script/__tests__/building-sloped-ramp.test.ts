/**
 * @jest-environment node
 *
 * `building.beam` takes `startOffset` / `endOffset` and `building.floor`
 * takes `slope: { directionDeg, pitch }`, so a script can draw a precast
 * parking ramp (#1208). Nonsensical input is refused in words before any edit.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CREATE_FEATURE, executeCommand, withUpgradePolicy, type Beam, type ModelState, type Revision, type Slab } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";

const EMPTY: ModelState = { modelId: "script-ramp", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const p = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });

async function run(body: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run: (ctx) => { building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) }); body(ctx); } });
  const out = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], [ELEMENTS_CREATE_FEATURE]), values: {}, scriptHash: "sha256:ramp-test" });
  return out;
}

async function apply(body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const out = await run(body);
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}: ${JSON.stringify(out).slice(0, 400)}`);
  let model = EMPTY;
  withUpgradePolicy(() => true, () => {
    for (const cmd of out.batches) {
      const res = executeCommand(model, cmd);
      if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
      model = { ...res.model, revision: (model.revision + 1) as Revision };
    }
  });
  return model;
}

/** The words a script's refusal ends in: the kit's thrown error, or the kernel's when the edit is applied. */
async function refusal(body: (ctx: ScriptContext) => void): Promise<string> {
  try {
    await apply(body);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("the script was accepted");
}

describe("building.beam and building.floor slope", () => {
  it("draws a sloped double tee and a topping that slopes with it", async () => {
    const m = await apply((ctx) => {
      building.beam(ctx, { id: "dt", level: "L1", from: p(0, 6), to: p(59.5, 6), width: units.ft(12), depth: units.in(30), startOffset: units.ft(0), endOffset: units.ft(2.975) });
      building.beam(ctx, { id: "level", level: "L1", from: p(0, 20), to: p(10, 20), baseOffset: units.ft(1), endOffset: units.ft(1) });
      building.floor(ctx, { id: "top", level: "L1", points: [p(0, 0), p(59.5, 0), p(59.5, 12), p(0, 12)], thickness: units.in(3), baseOffset: units.in(3), slope: { directionDeg: 0, pitch: 0.05 } });
      building.floor(ctx, { id: "flat", level: "L1", points: [p(70, 0), p(80, 0), p(80, 10), p(70, 10)], thickness: units.in(3), slope: { directionDeg: 0, pitch: 0 } });
    });
    expect((m.elements["dt"] as Beam).placement).toMatchObject({ startOffsetMm: 0, endOffsetMm: 906.78 });
    // Control: equal offsets stay a level beam.
    expect((m.elements["level"] as Beam).placement).toMatchObject({ startOffsetMm: 304.8, endOffsetMm: 304.8 });
    expect((m.elements["top"] as Slab).placement).toMatchObject({ offsetMm: 76.2, slope: { directionDeg: 0, rise: 0.05 } });
    // A zero pitch is a flat floor.
    expect((m.elements["flat"] as Slab).placement).not.toHaveProperty("slope");
  });

  it("refuses nonsense in words", async () => {
    expect(await refusal((ctx) => building.beam(ctx, { level: "L1", from: p(0, 0), to: p(10, 0), baseOffset: units.ft(1), startOffset: units.ft(1) }))).toMatch(/baseOffset or startOffset, not both/);
    expect(await refusal((ctx) => building.beam(ctx, { level: "L1", from: p(0, 0), to: p(10, 0), endOffset: units.ft(12) }))).toMatch(/steeper than 45°/);
    const floor = (slope: { directionDeg: number; pitch: number }) => (ctx: ScriptContext) => building.floor(ctx, { level: "L1", points: [p(0, 0), p(10, 0), p(10, 10), p(0, 10)], thickness: units.in(3), slope });
    expect(await refusal(floor({ directionDeg: 0, pitch: 5 }))).toMatch(/steeper than 45° \(pitch 1\); a pitch is rise over run, so a 5% ramp is 0.05/);
    expect(await refusal(floor({ directionDeg: 90, pitch: -0.05 }))).toMatch(/can't be negative \(-0.05\); turn the direction around \(270°\)/);
    expect(await refusal(floor({ directionDeg: Number.NaN, pitch: 0.05 }))).toMatch(/needs directionDeg/);
  });
});
