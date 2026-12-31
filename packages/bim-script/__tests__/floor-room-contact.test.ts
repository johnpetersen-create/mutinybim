/** @jest-environment node */
import { DEFAULT_SETTINGS, floorRoomCoverage, type Level, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, runScript, sliceModel, units, type FloorRoomCoverage, type ScriptDefinition } from "../src";

/**
 * building.floorRoomCoverage in "horizontal_contact" mode (#2322): a room
 * counts when its modeled floor is at the slab's flat top, on any level.
 * A mezzanine deck hosted on the ground level 2.7 m up shows the difference:
 * plan mode counts the workshop under it, contact mode counts the office on it.
 */
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

const ring = (points: readonly (readonly [number, number])[]) => points.map(([x, y]) => ({ x: units.mm(x), y: units.mm(y) }));
const rect = (x0: number, x1: number, y0: number, y1: number) => ring([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const nativeRect = (x0: number, x1: number, y0: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

async function seed(): Promise<ModelState> {
  const empty: ModelState = { modelId: "contact", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const ground = building.level(ctx, { id: "ground", name: "Ground", elevation: units.mm(0) });
      const mezz = building.level(ctx, { id: "mezz", name: "Mezzanine", elevation: units.mm(2700) });
      building.floor(ctx, { id: "ground-slab", level: ground, points: rect(0, 10000, 0, 8000), thickness: units.mm(200) });
      // Hosted on the ground level, its top 2.7 m up: at the mezzanine floor.
      building.floor(ctx, { id: "deck", level: ground, points: rect(0, 6000, 0, 5000), thickness: units.mm(200), baseOffset: units.mm(2700) });
      building.floor(ctx, { id: "ramp", level: ground, points: rect(20000, 30000, 0, 5000), thickness: units.mm(200), slope: { directionDeg: 0, pitch: 0.05 } });
      building.room(ctx, { id: "workshop", level: ground, name: "Workshop", number: "101", outline: rect(0, 10000, 0, 8000) });
      building.room(ctx, { id: "office", level: mezz, name: "Mezzanine office", number: "M01", outline: rect(0, 4000, 0, 5000) });
      building.space(ctx, { id: "store", level: mezz, name: "Mezzanine store", number: "M02", outline: rect(4000, 6000, 0, 2000) });
      // A raised platform on the mezzanine: its floor 450 mm above the deck.
      building.room(ctx, { id: "stage", level: mezz, name: "Stage", number: "M03", outline: rect(4000, 6000, 2000, 5000) });
      ctx.edit({ type: "set_element_placement", elementId: "stage", placement: {
        kind: "area", levelId: mezz, outline: nativeRect(4000, 6000, 2000, 5000), offsetMm: 450, vertical: "bottom",
      } });
      building.room(ctx, { id: "ramp-room", level: ground, name: "Ramp", number: "102", outline: rect(20000, 30000, 0, 5000) });
      // Matching sloped room covering the lower half of the 5% ramp (x: 20..26 m -> 30 m² plan).
      building.room(ctx, { id: "ramp-match", level: ground, name: "Ramp bay", number: "103", outline: rect(20000, 26000, 0, 5000) });
      ctx.edit({ type: "set_element_placement", elementId: "ramp-match", placement: {
        kind: "area", levelId: ground, outline: nativeRect(20000, 26000, 0, 5000), offsetMm: 0, vertical: "bottom",
        slope: { directionDeg: 0, rise: 0.05 },
      } });
      // Matching sloped room covering the upper half of the ramp (x: 26..30 m -> low edge is at +300 mm).
      building.room(ctx, { id: "ramp-upper", level: ground, name: "Upper ramp bay", number: "104", outline: rect(26000, 30000, 0, 5000) });
      ctx.edit({ type: "set_element_placement", elementId: "ramp-upper", placement: {
        kind: "area", levelId: ground, outline: nativeRect(26000, 30000, 0, 5000), offsetMm: 300, vertical: "bottom",
        slope: { directionDeg: 180, rise: -0.05 },
      } });
      // Parallel-offset sloped room 350 mm above the ramp.
      building.room(ctx, { id: "ramp-above", level: ground, name: "Over ramp", number: "105", outline: rect(20000, 26000, 0, 5000) });
      ctx.edit({ type: "set_element_placement", elementId: "ramp-above", placement: {
        kind: "area", levelId: ground, outline: nativeRect(20000, 26000, 0, 5000), offsetMm: 350, vertical: "bottom",
        slope: { directionDeg: 0, rise: 0.05 },
      } });
      // Flat room at +250 mm crossing the 0..500 mm ramp (250 mm above at low end, 250 mm below at high end).
      building.room(ctx, { id: "ramp-crossing", level: ground, name: "Crossing flat", number: "106", outline: rect(20000, 30000, 0, 5000) });
      ctx.edit({ type: "set_element_placement", elementId: "ramp-crossing", placement: {
        kind: "area", levelId: ground, outline: nativeRect(20000, 30000, 0, 5000), offsetMm: 250, vertical: "bottom",
      } });
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: SERVER_FEATURES, pictures: false, onAfterEdits(model) { built = model; } });
  if (!checked.ok || !built) throw new Error("The contact fixture didn't build.");
  return built;
}

async function run(model: ModelState, slabId: string, roomIds: readonly string[], options?: Parameters<typeof building.floorRoomCoverage>[3]): Promise<FloorRoomCoverage> {
  const script = defineScript({
    kind: "layout",
    reads: { ids: [slabId, ...roomIds], levels: true },
    parameters: {},
    run(ctx) {
      ctx.report("Floor coverage", building.floorRoomCoverage(ctx, slabId, roomIds, options));
    },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected a report.");
  expect(output.batches).toEqual([]);
  return output.report?.[0]?.value as FloorRoomCoverage;
}

let model: ModelState;
beforeAll(async () => { model = await seed(); });
const ALL = ["workshop", "office", "store", "stage"] as const;

it("plan mode, the default, counts the workshop under the mezzanine deck and leaves the deck's own rooms out as another level", async () => {
  const plan = await run(model, "deck", ALL);
  expect(plan).toMatchObject({
    status: "checked", mode: "plan", levelId: "ground", checkedRoomIds: ["workshop"],
    floorArea: { value: 30 }, coveredArea: { value: 30 },
    excluded: [{ roomId: "office", code: "other_level" }, { roomId: "stage", code: "other_level" }, { roomId: "store", code: "other_level" }],
  });
  expect(plan).not.toHaveProperty("contactElevation");
  expect(await run(model, "deck", ALL, "plan")).toEqual(plan);
});

it("contact mode counts the rooms standing on the deck and gives each other room its vertical gap", async () => {
  const contact = await run(model, "deck", ALL, "horizontal_contact");
  expect(contact).toMatchObject({
    status: "checked", mode: "horizontal_contact", levelId: "ground", contactElevation: { kind: "length", value: 2.7 },
    checkedRoomIds: ["office", "store"], floorArea: { value: 30 }, coveredArea: { value: 24 },
    unclaimed: { area: { value: 6 } }, overlap: { area: { value: 0 } },
    excluded: [
      { roomId: "stage", code: "vertical_separation", verticalGap: { kind: "length", value: 0.45 } },
      { roomId: "workshop", code: "vertical_separation", verticalGap: { kind: "length", value: -2.7 } },
    ],
  });
  if (contact.status !== "checked") throw new Error(contact.reason);
  expect(contact.excluded.map((e) => e.reason)).toEqual([
    // In the model's units: this model sets none, so the kernel's default, feet and inches.
    "The room's floor is 1'-5 11/16\" above the slab top, so it does not stand on this slab.",
    "The room's floor is 8'-10 5/16\" below the slab top, so it does not stand on this slab.",
  ]);
  expect(await run(model, "deck", ALL, { mode: "horizontal_contact" })).toEqual(contact);
});

it("contact mode on the ground slab counts the workshop and lifts the mezzanine rooms out", async () => {
  expect(await run(model, "ground-slab", ALL, "horizontal_contact")).toMatchObject({
    status: "checked", contactElevation: { value: 0 }, checkedRoomIds: ["workshop"], coveredArea: { value: 80 },
    excluded: [
      { roomId: "office", code: "vertical_separation", verticalGap: { value: 2.7 } },
      { roomId: "stage", code: "vertical_separation", verticalGap: { value: 3.15 } },
      { roomId: "store", code: "vertical_separation", verticalGap: { value: 2.7 } },
    ],
  });
});

it("contact mode on a sloped slab counts matching sloped rooms, excludes flat or offset rooms with vertical_separation, and populates slabSurface", async () => {
  const contact = await run(model, "ramp", ["ramp-match", "ramp-upper", "ramp-room", "ramp-above", "ramp-crossing"], "horizontal_contact");
  expect(contact).toMatchObject({
    status: "checked",
    mode: "horizontal_contact",
    levelId: "ground",
    checkedRoomIds: ["ramp-match", "ramp-upper"],
    floorArea: { value: 50 },
    coveredArea: { value: 50 },
    unclaimed: { area: { value: 0 }, regionCount: 0 },
    overlap: { area: { value: 0 }, regionCount: 0 },
  });
  expect(contact).not.toHaveProperty("contactElevation");
  if (contact.status !== "checked" || !contact.slabSurface) throw new Error("expected checked sloped slab contact");
  const factor = Math.sqrt(1 + 0.05 * 0.05);
  expect(contact.slabSurface.floorArea.value).toBeCloseTo(50 * factor, 9);
  expect(contact.slabSurface.coveredArea.value).toBeCloseTo(50 * factor, 9);
  expect(contact.slabSurface.unclaimedArea.value).toBeCloseTo(0, 9);
  expect(contact.excluded).toEqual([
    expect.objectContaining({
      roomId: "ramp-above",
      code: "vertical_separation",
      verticalGap: expect.objectContaining({ kind: "length" }),
      reason: expect.stringContaining("above the slab top"),
    }),
    expect.objectContaining({
      roomId: "ramp-crossing",
      code: "vertical_separation",
      verticalGap: expect.objectContaining({ kind: "length" }),
      reason: expect.stringMatching(/different slope.*below to.*above/),
    }),
    expect.objectContaining({
      roomId: "ramp-room",
      code: "vertical_separation",
      verticalGap: expect.objectContaining({ kind: "length" }),
      reason: expect.stringMatching(/different slope.*below the slab top/),
    }),
  ]);
  const gapOf = (id: string) => contact.excluded.find((e) => e.roomId === id)?.verticalGap?.value;
  expect(gapOf("ramp-above")).toBeCloseTo(0.35, 9);
  expect(Math.abs(gapOf("ramp-crossing") ?? 0)).toBeCloseTo(0.25, 9);
  expect(gapOf("ramp-room")).toBeCloseTo(-0.5, 9);
  // Plan mode still counts the flat room on the ramp's level.
  expect(await run(model, "ramp", ["ramp-room"])).toMatchObject({ status: "checked", mode: "plan", checkedRoomIds: ["ramp-room"] });
});

it("contact mode applies the 1 mm tolerance to bottom-justified sloped slabs and excludes sloped rooms on flat slabs", () => {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  const ramp = model.elements.ramp;
  const match = model.elements["ramp-match"];
  if (ramp?.kind !== "slab" || ramp.placement?.kind !== "area" || match?.kind !== "room" || match.placement?.kind !== "area") {
    throw new Error("expected sloped fixtures");
  }
  const bottomRamp = { ...ramp, placement: { ...ramp.placement, offsetMm: -ramp.thickness, vertical: "bottom" as const } };
  for (const gap of [-2, -1, 0, 1, 2]) {
    const shifted = { ...match, placement: { ...match.placement, offsetMm: gap } };
    const res = floorRoomCoverage({ ...model.elements, ramp: bottomRamp, "ramp-match": shifted }, "ramp", ["ramp-match"], levels, "horizontal_contact");
    expect(res).toMatchObject({
      status: "checked",
      checkedRoomIds: Math.abs(gap) <= 1 ? ["ramp-match"] : [],
      excluded: Math.abs(gap) <= 1 ? [] : [expect.objectContaining({ roomId: "ramp-match", code: "vertical_separation" })],
    });
  }
  // A sloped room placed over a flat slab is excluded with vertical_separation.
  const flatOverRamp = { ...ramp, placement: { ...ramp.placement, slope: undefined } };
  const flatCheck = floorRoomCoverage({ ...model.elements, ramp: flatOverRamp }, "ramp", ["ramp-match"], levels, "horizontal_contact");
  expect(flatCheck).toMatchObject({
    status: "checked",
    checkedRoomIds: [],
    excluded: [expect.objectContaining({ roomId: "ramp-match", code: "vertical_separation", reason: expect.stringContaining("different slope") })],
  });
});

it("contact mode still refuses non-planar, unreadable-slope and non-area slabs", () => {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  const ramp = model.elements.ramp;
  if (ramp?.kind !== "slab" || ramp.placement?.kind !== "area") throw new Error("expected ramp");
  const badSlope = { ...ramp, placement: { ...ramp.placement, slope: { directionDeg: 0, rise: Number.POSITIVE_INFINITY } } };
  expect(floorRoomCoverage({ ...model.elements, ramp: badSlope }, "ramp", ["ramp-match"], levels, "horizontal_contact"))
    .toMatchObject({ status: "not_checked", reason: expect.stringContaining("readable slope") });
  const curvedPath = { ...ramp, placement: { kind: "path" as const, levelId: ramp.placement.levelId, start: { x: 0, y: 0 }, segments: [], offsetMm: 0, lateral: "center" as const } };
  expect(floorRoomCoverage({ ...model.elements, ramp: curvedPath }, "ramp", ["ramp-match"], levels, "horizontal_contact"))
    .toMatchObject({ status: "not_checked", reason: expect.stringContaining("plan area") });
});

it("names an unknown option or mode instead of reading in plan mode", async () => {
  const script = (options: unknown) => defineScript({
    kind: "layout", reads: { ids: ["deck", "office"], levels: true }, parameters: {},
    run(ctx) { building.floorRoomCoverage(ctx, "deck", ["office"], options as never); },
  });
  await expect(execute(model, script({ mdoe: "horizontal_contact" }))).rejects.toThrow('did you mean "mode"');
  await expect(execute(model, script("contact"))).rejects.toThrow('mode must be "plan" or "horizontal_contact"');
});

it("the kernel read takes the mode directly and refuses one it does not know", () => {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  expect(floorRoomCoverage(model.elements, "deck", ["office"], levels, "horizontal_contact")).toMatchObject({ status: "checked", checkedRoomIds: ["office"] });
  expect(floorRoomCoverage(model.elements, "deck", ["office"], levels, "sideways" as never)).toMatchObject({ status: "not_checked" });
});

it.each([NaN, null])("does not turn an unreadable offset %p into contact at the level", (bad) => {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  for (const id of ["ground-slab", "stage"]) {
    const el = model.elements[id];
    if ((el?.kind !== "slab" && el?.kind !== "room") || el.placement?.kind !== "area") throw new Error("expected area placement");
    const damaged = { ...model.elements, [id]: { ...el, placement: { ...el.placement, offsetMm: bad as number } } };
    const [slab, room]: [string, string] = id === "stage" ? ["deck", "stage"] : ["ground-slab", "workshop"];
    expect(floorRoomCoverage(damaged, slab, [room], levels, "horizontal_contact")).toMatchObject({ status: "not_checked" });
    expect(floorRoomCoverage(damaged, slab, [room], levels)).toMatchObject({ status: "checked" });
  }
});

it.each([null, false, 0, [], { mode: null }])("refuses malformed contact options %p without falling back to plan", async (options) => {
  await expect(run(model, "deck", ALL, options as never)).rejects.toThrow("building.floorRoomCoverage");
});

it("compares the actual top of a bottom-justified slab including the 1 mm tolerance", () => {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  const deck = model.elements.deck;
  if (deck?.kind !== "slab" || deck.placement?.kind !== "area") throw new Error("expected a deck");
  for (const gap of [-2, -1, 0, 1, 2]) {
    const bottom = { ...deck, placement: { ...deck.placement, offsetMm: 2700 - deck.thickness - gap, vertical: "bottom" as const } };
    const contact = floorRoomCoverage({ ...model.elements, deck: bottom }, "deck", ["office"], levels, "horizontal_contact");
    expect(contact).toMatchObject({ status: "checked", checkedRoomIds: Math.abs(gap) <= 1 ? ["office"] : [] });
  }
});
