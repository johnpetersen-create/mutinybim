/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { hostState, OPENING_SILL_KEY, type ModelState } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { checks, defineScript, equipment, evaluateClashes, parts, runScript, sliceAsModel, sliceModel, units } from "../src";

function fixture() {
  const m = twoLevels();
  m.ok({ type: "create_element", kind: "wall", elementId: "partition", levelId: "L1",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 100 } });
  const room = (number: string, y0: number, y1: number) => ({ roomId: "room-" + number, name: "Office", number,
    outline: [{ x: 0, y: y0 }, { x: 4000, y: y0 }, { x: 4000, y: y1 }, { x: 0, y: y1 }] });
  m.ok({ type: "add_architecture", levelId: "L1", walls: [], openings: [], casework: [],
    rooms: [room("101", -3000, -50), room("102", 50, 3000)] });
  const partType = parts.part("Transfer sleeve", { type: "6x4", category: "duct_accessory", hosting: "wall_face" })
    .box({ length: units.in(6), width: units.mm(100), height: units.in(4) }).build();
  m.ok({ type: "place_part", partId: "sleeve", typeId: "sample.sleeve", partType, levelId: "L1",
    position: { x: 0, y: 0 }, offsetMm: 2000, mark: "SL-1",
    host: { kind: "wall_face", elementId: "partition", stationMm: 2000, side: 1, faceOffsetMm: -50 } });
  m.ok({ type: "place_part", partId: "out", typeId: "sample.sleeve", levelId: "L1",
    position: { x: 5000, y: 0 }, offsetMm: 2000, mark: "SL-2" });
  return m;
}

async function placement(model: ModelState, reads: ScriptReads) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) {
    ctx.report("Placement", checks.clashes(ctx, { types: ["placement"] }).map(f => [f.rule, f.elementIds]));
  } });
  const slice = sliceModel(model, reads, [], SERVER_FEATURES);
  const result = await runScript(script, { slice, values: {}, scriptHash: "placement" });
  return result.report?.find(r => r.label === "Placement")?.value;
}

it("keeps a wall-mounted sleeve seated between two room outlines and catches a loose one outdoors", async () => {
  const { head } = fixture();
  const part = head.elements.sleeve;
  if (part?.kind !== "part") throw new Error("Missing sleeve");
  expect(part.position).toEqual({ x: 2000, y: 0 });
  expect(hostState(head, part)).toMatchObject({ status: "seated", gapMm: 0 });
  const expected = [["outside-building", ["out"]]];
  expect(await placement(head, { all: true })).toEqual(expected);
  expect(await placement(head, { kinds: ["part", "room"] })).toEqual(expected);
});

it("keeps a real wall clash until a cut fits the sleeve and leaves unrelated walls and cuts out", () => {
  const m = fixture();
  const read = (reads: ScriptReads = { ids: ["sleeve"] }) => sliceModel(m.head, reads, ["partition", "sleeve"]);
  const hard = (reads?: ScriptReads) => evaluateClashes(sliceAsModel(read(reads)), { types: ["hard"] }).map(f => [f.rule, [...f.elementIds].sort()]);
  expect(hard()).toEqual([["clash-hard", ["partition", "sleeve"]]]);
  m.ok({ type: "create_element", kind: "wall", elementId: "other", levelId: "L2",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 100 } });
  for (const hostId of ["partition", "other"]) {
    m.ok({ type: "create_hosted", kind: "opening", openingType: "opening", elementId: hostId + "-cut", hostId, s: 2000,
      side: 1, size: { widthMm: 250, heightMm: 200 }, values: { [OPENING_SILL_KEY]: 1950 } });
  }
  expect(Object.keys(read().elements).sort()).toEqual(["L1", "partition", "partition-cut", "sample.sleeve", "sleeve"]);
  const variants: ScriptReads[] = [
    { ids: ["sleeve"] }, { ids: ["sleeve", "partition"] }, { ids: "selection" },
    { ids: ["partition", "partition-cut", "sleeve"] }, { kinds: ["part", "wall"] },
  ];
  const full = hard({ all: true });
  expect(full).toEqual([]);
  for (const reads of variants) {
    expect(read(reads).elements["partition-cut"]).toBeDefined();
    expect(read(reads).elements["other-cut"]).toBeUndefined();
    expect(hard(reads)).toEqual(full);
  }
  expect(read({ kinds: ["part", "wall"] }).elements.L2).toBeDefined();
  m.ok({ type: "delete_elements", ids: ["partition-cut"], policy: "disconnect" });
  for (const reads of variants) {
    expect(hard(reads)).toEqual([["clash-hard", ["partition", "sleeve"]]]);
  }
});

it("still reports a missing wall host", async () => {
  const m = fixture();
  m.ok({ type: "delete_elements", ids: ["partition"], policy: "disconnect" });
  const reads = { kinds: ["part", "room"] };
  expect(sliceModel(m.head, reads).elements.partition).toBeUndefined();
  expect(await placement(m.head, reads)).toEqual([
    ["outside-building", ["out"]], ["outside-building", ["sleeve"]], ["floating-equipment", ["sleeve"]],
  ]);
});

it("keeps native comparison walls on their own levels without treating a linked wall ID as a native host", () => {
  const m = fixture();
  m.ok({ type: "create_element", kind: "wall", elementId: "upstairs", levelId: "L2",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 100 } });
  m.ok({ type: "place_part", partId: "linked", typeId: "sample.sleeve", levelId: "L1",
    position: { x: 0, y: 0 }, offsetMm: 2000, mark: "SL-3",
    host: { kind: "linked_wall_face", linkedModelId: "architect", globalId: "partition",
      start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, stationMm: 1000, side: 1 } });
  const read = sliceModel(m.head, { ids: ["linked", "upstairs"] });
  expect(read.elements.partition).toBeUndefined();
  const walls = (model: ModelState) => evaluateClashes(model, { types: ["hard"] })
    .filter(f => f.elementIds.includes("linked"))
    .map(f => [...f.elementIds].sort());
  expect(walls(sliceAsModel(read))).toEqual([]);
  expect(read.elements.L2).toBeDefined();
  // Explicitly comparing the native wall on the same floor must still flag the interference.
  const allWalls = sliceModel(m.head, { ids: ["linked"], kinds: ["wall"] });
  expect(walls(m.head)).toEqual([["linked", "partition"]]);
  expect(walls(sliceAsModel(allWalls))).toEqual(walls(m.head));
});

it("brings only the mounted part's host type and checks its inherited rating", () => {
  const m = fixture();
  for (const id of ["shaft", "other"]) {
    m.ok({ type: "create_element_type", typeId: id, name: "1-hour " + id, forKinds: ["wall"] });
  }
  m.ok({ type: "set_element_type", elementIds: ["partition"], typeId: "shaft" });
  const check = () => {
    const slice = sliceModel(m.head, { ids: ["sleeve"] });
    expect(slice.elements.shaft).toBeDefined();
    expect(slice.elements.other).toBeUndefined();
    return evaluateClashes(sliceAsModel(slice), { onlyRules: ["architecture.wall_rating_metadata"] }, [], slice);
  };
  expect(check()).toMatchObject([{ elementIds: ["partition"] }]);
  m.ok({ type: "set_element_values", elementIds: ["shaft"], values: { "arch.fire_resistance": 1 } });
  expect(check()).toEqual([]);
});

it("uses mounting heights for both nearest wall operations while retaining explicit hosted placements", async () => {
  const m = fixture();
  m.ok({ type: "create_hosted", kind: "opening", openingType: "window", elementId: "window", hostId: "partition",
    s: 1000, side: 1, size: { widthMm: 800, heightMm: 1200 }, values: { [OPENING_SILL_KEY]: 900 } });
  const run = (height: number, existing: boolean) => {
    const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["part", "wall", "opening", "part_type"] }, parameters: {}, run(ctx) {
      const part = equipment.place(ctx, { type: "sample.sleeve", level: "L1", height: units.mm(height),
        at: { x: units.mm(1000), y: units.mm(80) }, onWall: existing ? undefined : "nearest" });
      if (existing) equipment.hostOnWall(ctx, part.id, "nearest");
    } });
    return runScript(script, { slice: sliceModel(m.head, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "wall-opening" });
  };
  for (const existing of [true, false]) {
    await expect(run(450, existing)).resolves.toMatchObject({ kind: "edits" });
    await expect(run(1200, existing)).rejects.toThrow("wall opening");
  }
});

it("does not snap to a saved wall when the script omitted its openings", async () => {
  const m = fixture();
  m.ok({ type: "create_element", kind: "wall", elementId: "bare", levelId: "L2",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 100 } });
  m.ok({ type: "create_hosted", kind: "opening", openingType: "door", elementId: "door", hostId: "bare",
    s: 1000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  const partial: ScriptReads = { levels: true, kinds: ["wall", "part_type"] };
  const run = (reads: ScriptReads, existing: boolean) => {
    const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) {
      const part = equipment.place(ctx, { type: "sample.sleeve", level: "L2", height: units.mm(450),
        at: { x: units.mm(1000), y: units.mm(80) }, onWall: existing ? undefined : "nearest" });
      if (existing) equipment.hostOnWall(ctx, part.id);
    } });
    const slice = sliceModel(m.head, script.manifest.reads, [], SERVER_FEATURES);
    if (!reads.all) {
      expect(slice.elements.bare).toBeDefined();
      expect(slice.elements.door).toBeUndefined();
      expect(slice.elements.sleeve).toBeUndefined();
    }
    return runScript(script, { slice, values: {}, scriptHash: "partial-wall-openings" });
  };
  for (const existing of [false, true]) {
    await expect(run(partial, existing)).rejects.toThrow("include opening in reads.kinds");
    await expect(run({ all: true }, existing)).rejects.toThrow("wall opening");
  }
});
