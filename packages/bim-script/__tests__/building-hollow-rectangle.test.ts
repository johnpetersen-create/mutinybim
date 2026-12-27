/**
 * @jest-environment node
 *
 * `building.hollowRectangle` through the public Script Kit: the outline and
 * `sectionHole` of a square or rectangular tube, spread into `building.beam`
 * or `building.column`. The kernel's `hollowRectangleSection` is tested in
 * `bim-kernel/__tests__/member-section-hole.test.ts`; this file covers what the
 * kit adds: lengths in, refusals in the kit's words, and the created members.
 * Expected values are worked from the tube formulas (A = 2t(b + h - 2t)).
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, memberSectionAreaMm2, WALLS_TOP_CONSTRAINT_FEATURE, withUpgradePolicy, type Beam, type Column, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { KIT_ENTRIES, building, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";

const empty = (): ModelState => ({ modelId: "script-hollow-rectangle", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(body: (ctx: ScriptContext) => void, start = empty()): Promise<ModelState> {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: body });
  const out = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE]), values: {}, scriptHash: "sha256:set-section-test" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  let model = start;
  withUpgradePolicy(
    () => true,
    () => {
      for (const cmd of out.batches) {
        const res = executeCommand(model, cmd);
        if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code} — ${res.error.message}`);
        model = { ...res.model, revision: (model.revision + 1) as Revision };
      }
    },
  );
  return model;
}

async function refusal(body: (ctx: ScriptContext) => void, start: ModelState): Promise<string> {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: body });
  try {
    const out = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE]), values: {}, scriptHash: "sha256:hollow-rectangle-refusal" });
    return `no refusal: ${out.kind}`;
  } catch (e) {
    return (e as Error).message;
  }
}

type Tube = ReturnType<typeof building.hollowRectangle>;
/** Call the helper inside a script (it makes no edits, so the script ends with a report) and hand its result back. */
async function tubeOf(spec: Parameters<typeof building.hollowRectangle>[1]): Promise<Tube> {
  let tube: Tube | undefined;
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: (ctx) => { tube = building.hollowRectangle(ctx, spec); ctx.report("tube", { ok: true }); } });
  const start = empty();
  await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE]), values: {}, scriptHash: "sha256:hollow-rectangle-tube" });
  if (!tube) throw new Error("hollowRectangle returned nothing");
  return tube;
}
// Plan points hold metres; compare in whole millimetres.
const mmPoints = (ring: Tube["outline"]) => ring.map((p) => [Math.round(p.x.value * 1000), Math.round(p.y.value * 1000)]);
const sameRing = (a: number[][], b: number[][]) => {
  const key = (r: number[][]) => r.map((p) => p.join(",")).sort();
  return JSON.stringify(key(a)) === JSON.stringify(key(b));
};

describe("building.hollowRectangle", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("draws a square tube: outline 150 square, void inset by the wall all round, centred on a column's point", async () => {
    const tube = await tubeOf({ for: "column", width: units.mm(150), depth: units.mm(150), wall: units.mm(8) });
    expect(sameRing(mmPoints(tube.outline), [[-75, -75], [75, -75], [75, 75], [-75, 75]])).toBe(true);
    expect(sameRing(mmPoints(tube.sectionHole), [[-67, -67], [67, -67], [67, 67], [-67, 67]])).toBe(true);
  });

  it("draws a rectangular tube with its top on a beam's line and x across it", async () => {
    const tube = await tubeOf({ for: "beam", width: units.mm(200), depth: units.mm(100), wall: units.mm(10) });
    expect(sameRing(mmPoints(tube.outline), [[-100, 0], [100, 0], [100, -100], [-100, -100]])).toBe(true);
    expect(sameRing(mmPoints(tube.sectionHole), [[-90, -10], [90, -10], [90, -90], [-90, -90]])).toBe(true);
  });

  it("takes feet and inches as well as millimetres", async () => {
    const imperial = await tubeOf({ for: "beam", width: units.in(8), depth: units.in(4), wall: units.in(0.25) });
    const metric = await tubeOf({ for: "beam", width: units.mm(203.2), depth: units.mm(101.6), wall: units.mm(6.35) });
    expect(sameRing(mmPoints(imperial.outline), mmPoints(metric.outline))).toBe(true);
    expect(sameRing(mmPoints(imperial.sectionHole), mmPoints(metric.sectionHole))).toBe(true);
  });

  it("returns exactly an outline and a sectionHole, with no competing hole field", async () => {
    const tube = await tubeOf({ for: "column", width: units.mm(100), depth: units.mm(60), wall: units.mm(5) });
    expect(Object.keys(tube).sort()).toEqual(["outline", "sectionHole"]);
    const signature = (name: string) => KIT_ENTRIES.find((e) => e.name === name)?.signature ?? "";
    for (const name of ["building.hollowRectangle", "building.beam", "building.column"]) {
      expect(signature(name)).not.toMatch(/\bhole\??:/);
    }
    expect(signature("building.hollowRectangle")).toContain("sectionHole");
    expect(signature("building.beam")).toContain("sectionHole?");
    expect(signature("building.column")).toContain("sectionHole?");
  });

  it("refuses a wall that leaves no void, a zero or negative size, and a wall of zero", async () => {
    const wallWords = "building.hollowRectangle: use positive dimensions with a wall less than half the smaller outside dimension.";
    const tube = (width: number, depth: number, wall: number) => refusal((ctx) => void building.hollowRectangle(ctx, { for: "beam", width: units.mm(width), depth: units.mm(depth), wall: units.mm(wall) }), empty());
    expect(await tube(200, 100, 50)).toBe(wallWords); // half the smaller side leaves nothing
    expect(await tube(200, 100, 60)).toBe(wallWords);
    expect(await tube(200, 100, 0)).toBe(wallWords);
    expect(await tube(200, 100, -5)).toBe(wallWords);
    expect(await tube(0, 100, 5)).toBe(wallWords);
    expect(await tube(200, -100, 5)).toBe(wallWords);
    // Just under half the smaller side is a (thin) tube, not a refusal.
    await expect(tubeOf({ for: "beam", width: units.mm(200), depth: units.mm(100), wall: units.mm(49.9) })).resolves.toHaveProperty("sectionHole");
  });

  it("refuses a member other than a beam or a column", async () => {
    const message = await refusal((ctx) => void building.hollowRectangle(ctx, { for: "slab" as "beam", width: units.mm(100), depth: units.mm(100), wall: units.mm(5) }), empty());
    expect(message).toBe("building.hollowRectangle: choose a beam or column.");
  });

  it("makes a hollow beam and a hollow column whose stored section matches the helper and whose net area is 2t(b + h - 2t)", async () => {
    const beamTube = await tubeOf({ for: "beam", width: units.mm(203.2), depth: units.mm(101.6), wall: units.mm(6.35) });
    const model = await run((ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      building.beam(ctx, { level: "L1", id: "tube-beam", from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(3000), y: units.mm(0) }, ...building.hollowRectangle(ctx, { for: "beam", width: units.mm(203.2), depth: units.mm(101.6), wall: units.mm(6.35) }) });
      building.column(ctx, { level: "L1", id: "tube-column", classId: "struct.column_steel", at: { x: units.mm(5000), y: units.mm(0) }, height: units.mm(3000), ...building.hollowRectangle(ctx, { for: "column", width: units.mm(150), depth: units.mm(150), wall: units.mm(8) }) });
    });
    const beam = model.elements["tube-beam"] as Beam;
    const column = model.elements["tube-column"] as Column;
    expect(beam.sectionHole).toHaveLength(4);
    expect(column.sectionHole).toHaveLength(4);
    const round2 = (ring: readonly { x: number; y: number }[] | undefined) => (ring ?? []).map((p) => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]);
    expect(sameRing(round2(beam.sectionOutline), round2(beamTube.outline.map((p) => ({ x: p.x.value * 1000, y: p.y.value * 1000 }))))).toBe(true);
    expect(sameRing(round2(beam.sectionHole), round2(beamTube.sectionHole.map((p) => ({ x: p.x.value * 1000, y: p.y.value * 1000 }))))).toBe(true);
    expect(Object.keys(beam)).not.toContain("hole");
    expect(Object.keys(column)).not.toContain("hole");
    // Net area, not outline area: 2t(b + h - 2t).
    expect(memberSectionAreaMm2(beam)).toBeCloseTo(2 * 6.35 * (203.2 + 101.6 - 2 * 6.35), 1);
    expect(memberSectionAreaMm2(column)).toBeCloseTo(2 * 8 * (150 + 150 - 2 * 8), 1);
    expect(memberSectionAreaMm2(column)).toBeLessThan(150 * 150);
  });
});
