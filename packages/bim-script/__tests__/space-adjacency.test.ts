/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, asElementId, asRevision, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, type SpaceAdjacencyOptions, type SpaceAdjacencyPair, type SpaceAdjacencyReport } from "../src";

/** Four spaces in a row: A | B | C | D. A-B wall has a door, B-C wall has only a window and a duct hole near the ceiling, C-D are split by a room separator line. */
function seed(): ModelState {
  let model: ModelState = { modelId: "adjacency", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const apply = (cmd: Parameters<typeof executeCommand>[1]) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  };
  const L1 = asElementId("L1");
  apply({ type: "create_level", levelId: L1, name: "Level 1", elevationMm: 0 });
  apply({ type: "create_elements", idPrefix: "w", levelId: L1, kind: "wall", points: [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 4000 }, { x: 0, y: 4000 }], closed: true, size: { thicknessMm: 200, heightMm: 3000 } });
  apply({ type: "create_elements", idPrefix: "ab", levelId: L1, kind: "wall", points: [{ x: 3000, y: 0 }, { x: 3000, y: 4000 }], closed: false, size: { thicknessMm: 100, heightMm: 3000 } });
  apply({ type: "create_elements", idPrefix: "bc", levelId: L1, kind: "wall", points: [{ x: 6000, y: 0 }, { x: 6000, y: 4000 }], closed: false, size: { thicknessMm: 100, heightMm: 3000 } });
  for (const [id, x] of [["A", 1500], ["B", 4500], ["CD", 9000]] as const) {
    apply({ type: "place_space_in_walls", spaceId: asElementId(id), levelId: L1, seed: { x, y: 2000 }, number: id, name: id });
  }
  apply({ type: "split_space", spaceId: asElementId("CD"), separatorId: asElementId("cd"), childIds: [asElementId("C"), asElementId("D")], line: { start: { x: 9000, y: -500 }, end: { x: 9000, y: 4500 } } } as never);
  apply({ type: "create_hosted", elementId: asElementId("door-ab"), kind: "opening", openingType: "door", hostId: asElementId("ab-1"), s: 2000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  apply({ type: "create_hosted", elementId: asElementId("duct-bc"), kind: "opening", openingType: "opening", hostId: asElementId("bc-1"), s: 3400, side: 1, size: { widthMm: 300, heightMm: 300 }, values: { "opening.sill_mm": 2500 } } as never);
  apply({ type: "create_hosted", elementId: asElementId("win-bc"), kind: "opening", openingType: "window", hostId: asElementId("bc-1"), s: 2000, side: 1, size: { widthMm: 1200, heightMm: 1000 } });
  return model;
}

const model = seed();
const ALL_KINDS = ["level", "space", "wall", "opening", "space_separator", "ceiling", "slab", "roof"];

async function check(pairs: readonly SpaceAdjacencyPair[], kinds: string[] = ALL_KINDS, input: ModelState = model, options?: SpaceAdjacencyOptions): Promise<SpaceAdjacencyReport> {
  const script = defineScript({
    kind: "layout",
    reads: { kinds: kinds as never, levels: true },
    parameters: {},
    run(ctx) {
      ctx.report("Adjacency", options ? building.spaceAdjacency(ctx, pairs, options) : building.spaceAdjacency(ctx, pairs));
    },
  });
  const output = await runScript(script, { slice: sliceModel(input, script.manifest.reads, []), values: {}, scriptHash: "adjacency" });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  expect(output.batches).toEqual([]);
  return output.report?.[0]?.value as SpaceAdjacencyReport;
}

it("fixture: the separator splits C from D", () => {
  expect(model.elements.cd?.kind).toBe("space_separator");
});

it("meets a required link through a door, and fails one across a wall with no door, naming the wall", async () => {
  const report = await check([{ a: "A", b: "B", relation: "required" }, { a: "B", b: "C", relation: "required" }]);
  expect(report).toMatchObject({
    status: "checked", requiredNotMet: 1, preferredNotMet: 0, prohibitedViolated: 0,
    pairs: [
      { a: "A", b: "B", boundary: "wall", wallIds: ["ab-1"], connected: true, outcome: "met", access: [{ elementId: "door-ab", openingType: "door", width: { kind: "length", value: 0.9 } }] },
      { a: "B", b: "C", boundary: "wall", wallIds: ["bc-1"], connected: false, outcome: "not_met", access: [], otherOpenings: ["duct-bc", "win-bc"], blocker: expect.stringContaining("share wall bc-1, but no door or opening") },
    ],
  });
  if (report.status !== "checked") throw new Error(report.reason);
  expect(report.pairs[0]!.sharedWallArea.value).toBeGreaterThan(0);
  expect(report.pairs[0]).not.toHaveProperty("blocker");
});

it("counts a room separator as a connection and spaces that do not touch as not adjacent", async () => {
  const report = await check([{ a: "C", b: "D", relation: "preferred" }, { a: "A", b: "D", relation: "preferred" }]);
  expect(report).toMatchObject({
    status: "checked", preferredNotMet: 1,
    pairs: [
      { boundary: "separator", connected: true, outcome: "met" },
      { boundary: "none", wallIds: [], connected: false, outcome: "not_met", blocker: expect.stringContaining("do not share a wall") },
    ],
  });
});

it("flags a prohibited link that is connected, but not one that only shares a wall", async () => {
  const report = await check([{ a: "B", b: "A", relation: "prohibited" }, { a: "C", b: "B", relation: "prohibited" }]);
  expect(report).toMatchObject({
    status: "checked", prohibitedViolated: 1,
    pairs: [
      { outcome: "violated", blocker: expect.stringContaining("door door-ab") },
      { boundary: "wall", connected: false, outcome: "met" },
    ],
  });
});

it("does not answer without walls and openings in the read, or for a space it cannot find", async () => {
  expect(await check([{ a: "A", b: "B", relation: "required" }], ["level", "space"])).toMatchObject({ status: "not_checked", reason: expect.stringContaining("reads.kinds") });
  expect(await check([{ a: "A", b: "nowhere", relation: "required" }])).toMatchObject({ status: "not_checked", missing: ["nowhere"] });
});

it("refuses malformed pairs", async () => {
  await expect(check([{ a: "A", b: "A", relation: "required" }])).rejects.toThrow("paired with itself");
  await expect(check([{ a: "A", b: "B", relation: "nice" as never }])).rejects.toThrow("must be \"required\"");
  await expect(check([])).rejects.toThrow("1 to 64 pairs");
});

it("refuses a room whose old rectangle remains after the boundary opens", async () => {
  const a = model.elements.A;
  if (a?.kind !== "space" || a.bounds.kind !== "bounded") throw new Error("Expected wall-bounded A.");
  const open = { ...model, elements: { ...model.elements,
    A: { ...a, bounds: { ...a.bounds, boundary: [], open: { near: { x: 0, y: 0 } } } },
  } };
  const pair = { a: "A", b: "B", relation: "required" } as const;
  expect(await check([pair], ALL_KINDS, open)).toMatchObject({ status: "not_checked", missing: ["A"] });
  expect(await check([pair])).toMatchObject({ status: "checked", pairs: [{ connected: true }] });
});

it("matches split rooms on both sides by physical overlap and the door's actual location", async () => {
  const a = model.elements.A;
  if (a?.kind !== "space") throw new Error("Expected A");
  const room = (id: string, left: number, right: number, start: number, end: number) => ({
    ...a, id: asElementId(id), number: id, name: id, levelId: asElementId("L1"),
    bounds: { kind: "outline" as const, outline: [{ x: left, y: start }, { x: right, y: start }, { x: right, y: end }, { x: left, y: end }] },
  });
  const level = model.elements.L1;
  if (!level) throw new Error("Expected L1");
  const rooms: ModelState = { ...model, elements: { L1: level,
    A: room("A", 0, 3000, 0, 6000), D: room("D", 0, 3000, 6000, 12000),
    C: room("C", 3000, 6000, 0, 2000), B: room("B", 3000, 6000, 2000, 12000),
  } };
  // B's midpoint faces D and A's faces B, so D-B shares the wall but never the door; C and D do not touch at all.
  const pairs = [{ a: "A", b: "B", relation: "required" }, { a: "B", b: "A", relation: "required" },
    { a: "A", b: "C", relation: "required" }, { a: "D", b: "B", relation: "required" }, { a: "C", b: "D", relation: "required" }] as const;
  // Touching outlines with no wall modelled between them: no wall to name and no door to cut.
  expect(await check(pairs, ALL_KINDS, rooms)).toMatchObject({ pairs: pairs.map(() => ({
    boundary: "none", wallIds: [], connected: false, access: [], blocker: expect.stringContaining("do not share a wall"),
  })) });
  const levelId = asElementId("L1");
  const wall = withUpgradePolicy(() => true, () => executeCommand(rooms, { type: "create_elements", idPrefix: "split", levelId, kind: "wall",
    points: [{ x: 3000, y: 0 }, { x: 3000, y: 12000 }], closed: false, size: { thicknessMm: 100, heightMm: 3000 } }));
  if (!wall.ok) throw new Error(wall.error.message);
  // A 900 mm door at 1550 or 2450 just touches the split. At 2000 it opens into both rooms.
  for (const s of [1000, 1550, 2000, 2450, 4000]) {
    const door = withUpgradePolicy(() => true, () => executeCommand(wall.model, { type: "create_hosted", elementId: asElementId("door"), kind: "opening",
      openingType: "door", hostId: asElementId("split-1"), s, side: 1, size: { widthMm: 900, heightMm: 2100 } }));
    if (!door.ok) throw new Error(door.error.message);
    expect(await check(pairs, ALL_KINDS, door.model)).toMatchObject({ pairs: [
      { boundary: "wall", connected: s > 1550 }, { boundary: "wall", connected: s > 1550 },
      { boundary: "wall", connected: s < 2450 },
      { boundary: "wall", wallIds: ["split-1"], connected: false, access: [] },
      { boundary: "none", wallIds: [], connected: false },
    ] });
  }
});

it("does not count a missing separator still named by old boundary records", async () => {
  const elements = { ...model.elements };
  delete elements.cd;
  expect(await check([{ a: "C", b: "D", relation: "required" }], ALL_KINDS, { ...model, elements })).toMatchObject({
    pairs: [{ boundary: "none", connected: false, wallIds: [] }],
  });
});

it("respects roomSeparatorCountsAsConnection: false for direct required and prohibited pairs", async () => {
  const report = await check(
    [
      { a: "C", b: "D", relation: "required" },
      { a: "C", b: "D", relation: "prohibited" },
      { a: "A", b: "B", relation: "required" },
    ],
    ALL_KINDS,
    model,
    { roomSeparatorCountsAsConnection: false },
  );
  expect(report).toMatchObject({
    status: "checked",
    requiredNotMet: 1,
    preferredNotMet: 0,
    prohibitedViolated: 0,
    pairs: [
      { a: "C", b: "D", boundary: "separator", connected: false, outcome: "not_met", blocker: expect.stringContaining("room separator") },
      { a: "C", b: "D", boundary: "separator", connected: false, outcome: "met" },
      { a: "A", b: "B", boundary: "wall", connected: true, outcome: "met" },
    ],
  });
  await expect(check([{ a: "A", b: "B", relation: "required" }], ALL_KINDS, model, { roomSeparatorCountsAsConnection: "no" as never })).rejects.toThrow("true or false");
  await expect(check([{ a: "A", b: "B", relation: "required" }], ALL_KINDS, model, { allowSeparators: false } as never)).rejects.toThrow("allowSeparators");
});

it("checks 1-hop adjacency through one intermediate space and reports both hops' doors/openings", async () => {
  // Add a door between B and C clear of win-bc (1400..2600) so A -> B -> C has doors on both hops, and B -> C -> D crosses a door then separator.
  const withDoor = withUpgradePolicy(() => true, () => executeCommand(model, {
    type: "create_hosted", elementId: asElementId("door-bc"), kind: "opening", openingType: "door",
    hostId: asElementId("bc-1"), s: 700, side: 1, size: { widthMm: 900, heightMm: 2100 },
  }));
  if (!withDoor.ok) throw new Error(withDoor.error.message);

  const report = await check(
    [
      { a: "A", b: "C", relation: "required_via_one" },
      { a: "A", b: "C", relation: "prohibited_via_one" },
      { a: "B", b: "D", relation: "preferred_via_one" },
      { a: "A", b: "D", relation: "required_via_one" },
      { a: "A", b: "B", relation: "required_via_one" },
      { a: "A", b: "B", relation: "required" },
    ],
    ALL_KINDS,
    withDoor.model,
  );
  expect(report).toMatchObject({
    status: "checked",
    requiredNotMet: 1,
    preferredNotMet: 0,
    prohibitedViolated: 1,
    pairs: [
      {
        a: "A", b: "C", relation: "required_via_one", boundary: "none", connected: true, outcome: "met",
        via: [{
          spaceId: "B",
          firstHop: { from: "A", to: "B", boundary: "wall", wallIds: ["ab-1"], access: [{ elementId: "door-ab", openingType: "door" }] },
          secondHop: { from: "B", to: "C", boundary: "wall", wallIds: ["bc-1"], access: [{ elementId: "door-bc", openingType: "door" }] },
        }],
      },
      {
        a: "A", b: "C", relation: "prohibited_via_one", connected: true, outcome: "violated",
        blocker: expect.stringContaining("intermediate space B"),
      },
      {
        a: "B", b: "D", relation: "preferred_via_one", connected: true, outcome: "met",
        via: [{
          spaceId: "C",
          firstHop: { from: "B", to: "C", boundary: "wall", access: [{ elementId: "door-bc" }] },
          secondHop: { from: "C", to: "D", boundary: "separator", wallIds: [], access: [] },
        }],
      },
      {
        a: "A", b: "D", relation: "required_via_one", connected: false, via: [], outcome: "not_met",
        blocker: expect.stringContaining("do not connect directly or through any single intermediate space"),
      },
      {
        a: "A", b: "B", relation: "required_via_one", boundary: "wall", connected: true, via: [], outcome: "met",
      },
      {
        a: "A", b: "B", relation: "required", connected: true, outcome: "met",
      },
    ],
  });
  if (report.status !== "checked") throw new Error(report.reason);
  expect(report.pairs[5]).not.toHaveProperty("via");

  // With roomSeparatorCountsAsConnection: false, B -> C -> D is no longer connected via C.
  const noSep = await check(
    [{ a: "B", b: "D", relation: "required_via_one" }],
    ALL_KINDS,
    withDoor.model,
    { roomSeparatorCountsAsConnection: false },
  );
  expect(noSep).toMatchObject({ status: "checked", requiredNotMet: 1, pairs: [{ connected: false, via: [], outcome: "not_met" }] });

  // Restricting viaSpaceIds filters candidate intermediate spaces and validates inputs.
  const narrowed = await check(
    [
      { a: "A", b: "C", relation: "required_via_one", viaSpaceIds: ["B"] },
      { a: "A", b: "C", relation: "required_via_one", viaSpaceIds: ["D"] },
    ],
    ALL_KINDS,
    withDoor.model,
  );
  expect(narrowed).toMatchObject({
    status: "checked",
    requiredNotMet: 1,
    pairs: [
      { connected: true, outcome: "met", via: [{ spaceId: "B" }] },
      { connected: false, outcome: "not_met", via: [], blocker: expect.stringContaining("through any of D") },
    ],
  });
  await expect(check([{ a: "A", b: "C", relation: "required", viaSpaceIds: ["B"] }], ALL_KINDS, withDoor.model)).rejects.toThrow("viaSpaceIds");
  await expect(check([{ a: "A", b: "C", relation: "required_via_one", viaSpaceIds: ["A"] }], ALL_KINDS, withDoor.model)).rejects.toThrow("endpoint space");
  await expect(check([{ a: "A", b: "C", relation: "required_via_one", viaSpaceIds: [] }], ALL_KINDS, withDoor.model)).rejects.toThrow("1 to 64");
});

it("returns not_checked for 1-hop adjacency when a candidate intermediate space has an open outline", async () => {
  const b = model.elements.B;
  if (b?.kind !== "space" || b.bounds.kind !== "bounded") throw new Error("Expected wall-bounded B.");
  const openB: ModelState = {
    ...model,
    elements: { ...model.elements, B: { ...b, bounds: { ...b.bounds, boundary: [], open: { near: { x: 4500, y: 2000 } } } } },
  };
  expect(await check([{ a: "A", b: "C", relation: "required_via_one" }], ALL_KINDS, openB)).toMatchObject({
    status: "not_checked",
    missing: ["B"],
    reason: expect.stringContaining("intermediate candidate"),
  });
  // Explicitly scoping viaSpaceIds to closed space D avoids the broken space B.
  expect(await check([{ a: "A", b: "C", relation: "required_via_one", viaSpaceIds: ["D"] }], ALL_KINDS, openB)).toMatchObject({
    status: "checked",
    requiredNotMet: 1,
    pairs: [{ connected: false, via: [], outcome: "not_met" }],
  });
  // Partial reads still return not_checked.
  expect(await check([{ a: "A", b: "C", relation: "required_via_one" }], ["level", "space"], model)).toMatchObject({
    status: "not_checked",
    reason: expect.stringContaining("reads.kinds"),
  });
});
