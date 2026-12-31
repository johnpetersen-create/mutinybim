// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * `workcells.checkSectionalDuct` answers for a duct. It put the rollers in the middle of the drawn 75 mm track, 37.5 mm
 * off the wall, where its own panels need 76 mm, and never said that the door then runs into the wall it hangs on.
 */
import {
  activeClassRegistry, classSolidsOf, DEFAULT_SETTINGS, ELEMENT_TYPES_FEATURE, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand,
  withUpgradePolicy, type Command, type ModelState, type Opening, type Revision,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { SectionalDuctCheck } from "@permitzip/bim-moves";
import { building, defineScript, runScript, sliceModel, units, workcells } from "../src";

beforeAll(() => { installFirstPartyAddOns(); });

const EMPTY: ModelState = { modelId: "own-wall", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function apply(start: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
    const r = executeCommand(model, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return { ...r.model, revision: (model.revision + 1) as Revision };
  }, start));
}

/** A 3,000 by 2,400 mm high-lift door in a 200 mm wall, and a duct well above its panels. */
async function garage(side: 1 | -1 = 1, wallHeight = 5000): Promise<ModelState> {
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["wall", "opening", "element_type"] }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      const wall = building.wall(ctx, { id: "wall", level, thickness: units.mm(200), height: units.mm(wallHeight), from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(9000), y: units.mm(0) } });
      building.sectionalDoor(ctx, { wall, id: "door", newTypeId: "high-lift", along: units.mm(4500), side, width: units.mm(3000), height: units.mm(2400), trackRadiusIn: 15, liftType: "high_lift", highLift: units.mm(457), sections: 6, operator: "jackshaft" });
    },
  });
  const out = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE]), values: {}, scriptHash: "sha256:own-wall" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return apply(EMPTY, [...out.batches.flatMap((batch) => batch.commands), {
    type: "route_run", idPrefix: "supply", levelId: "L1", domain: "duct", size: { shape: "rect", width: 600, height: 400 },
    elevationMm: 3700, system: { id: "air", kind: "supply_air", name: "Supply" }, points: [{ x: 3100, y: 1000 * side }, { x: 5900, y: 1000 * side }],
  } as Command]);
}

const set = (model: ModelState, id: string, values: Record<string, number | null>): ModelState => apply(model, [{ type: "set_element_values", elementIds: [id], values } as Command]);

async function check(model: ModelState): Promise<SectionalDuctCheck> {
  const script = defineScript({
    kind: "report", reads: { all: true }, parameters: {},
    async run(ctx) { ctx.report("Door", { ...await workcells.checkSectionalDuct(ctx, "door", "supply-s1") }); },
  });
  const out = await runScript(script, { slice: sliceModel(model, { all: true }), values: {}, scriptHash: "sha256:own-wall-check" });
  return out.report?.[0]?.value as unknown as SectionalDuctCheck;
}

const STANDOFF = "architecture.sectional_track_standoff_mm";
const at = (model: ModelState, mm: number) => set(set(model, "high-lift", { [STANDOFF]: mm }), "high-lift", { "architecture.keep_out_backroom_mm": 3000 });

it.each([1, -1] as const)("says the door runs into its own wall when the type gives no stand-off (side %s)", async (side) => {
  const got = await check(await garage(side));
  expect(got.state).toBe("separated"); // The duct's answer, which is all it used to give.
  expect(got.ownWall).toMatchObject({ state: "hits", gapMm: -38.5, afterMm: 4 });
  expect(got.ownWall?.reason).toContain("Set the track stand-off on the door type");
});

it.each([
  [75, "hits", -1, 4],
  [76, "touches", 0, 4],
  [86, "clear", 10, null],
] as const)("with the rollers %s mm off the wall it %s", async (mm, state, gapMm, afterMm) => {
  const got = await check(at(await garage(), mm));
  expect(got.state).toBe("separated");
  expect(got.ownWall).toMatchObject({ state, gapMm, afterMm });
});

it("counts how far the door itself sits off the wall's line, on either side", async () => {
  for (const side of [1, -1] as const) {
    const base = await garage(side);
    expect((await check(set(base, "door", { "opening.fill_offset_mm": 50 * side }))).ownWall).toMatchObject({ state: "clear", gapMm: 11.5 });
    expect((await check(set(base, "door", { "opening.fill_offset_mm": -50 * side }))).ownWall).toMatchObject({ state: "hits", gapMm: -88.5 });
  }
});

it("has nothing to hit where the wall stops at the opening's head", async () => {
  expect((await check(await garage(1, 2400))).ownWall).toMatchObject({ state: "clear", gapMm: null });
});

it("refuses a stand-off that isn't a distance, and a return the room no longer holds", async () => {
  const model = await garage();
  expect(await check(set(model, "high-lift", { [STANDOFF]: 0 }))).toMatchObject({ state: "not_proven", ownWall: null, reason: expect.stringContaining("stand-off") });
  // 86 mm carries the return 48.5 mm further than the room the type keeps.
  expect(await check(set(model, "high-lift", { [STANDOFF]: 86 }))).toMatchObject({ state: "not_proven", reason: expect.stringContaining("backroom") });
});

it.each([1, -1] as const)('keeps track channel at its declared roller center and original thickness (side %s)', async (side) => {
  const span = (m: ModelState) => {
    const solids = classSolidsOf(m.elements['door'] as Opening, { elements: m.elements, floorMm: 0 }, activeClassRegistry()) ?? [];
    const shape = solids[solids.length - 2]?.shape;
    if (shape?.form !== 'prism') throw Error('Expected a vertical track');
    const y = shape.outline.map(p => side * p.y - 100);
    return [Math.min(...y), Math.max(...y)];
  };
  const model = await garage(side);
  expect(span(model)).toEqual([0, 75]);
  const raised = at(model, 86);
  expect(span(raised)).toEqual([48.5, 123.5]);
  const offset = set(raised, 'door', { 'opening.fill_offset_mm': 50 * side });
  expect(span(offset)).toEqual([98.5, 173.5]);
});

it.each([1, -1] as const)("times first contact from the effective cut (side %s)", async (side) => {
  const door = await garage(side);
  const lifted = await check(set(door, "door", { "opening.cut_above_mm": 90 }));
  expect(lifted.state).toBe("separated");
  expect(lifted.ownWall).toMatchObject({ state: "hits", gapMm: -38.5, afterMm: 94 });
});

it.each([1, -1] as const)("clears a header above the full sweep (side %s)", async (side) => {
  const raised = await check(set(await garage(side), "door", { "opening.cut_above_mm": 1000 }));
  expect(raised.envelope?.panelTopBoundMm).toBe(3314);
  expect(raised.ownWall).toMatchObject({ state: "clear", gapMm: null, afterMm: null });
});

it.each([1, -1] as const)("checks the opposite face of a finite wall (side %s)", async (side) => {
  const outside = set(await garage(side, 2600), "door", { "opening.fill_offset_mm": -300 * side });
  const result = await check(outside);
  expect(result.state).toBe("separated");
  expect(result.ownWall).toMatchObject({ state: "clear", gapMm: 87.5, afterMm: null });
});

it("does not extend a straight-track result through the bend", async () => {
  const model = await garage();
  const shifted = await check(set(model, "door", { "opening.fill_offset_mm": -300 }));
  expect(shifted.state).toBe("separated");
  expect(shifted.ownWall).toMatchObject({ state: "not_proven", afterMm: null });
  const raised = await check(set(model, "door", { "opening.cut_above_mm": 600 }));
  expect(raised.ownWall).toMatchObject({ state: "not_proven", afterMm: null });
});
