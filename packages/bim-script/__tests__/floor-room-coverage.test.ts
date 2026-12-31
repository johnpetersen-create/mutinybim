/** @jest-environment node */
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { DEFAULT_SETTINGS, HOST_VOID_POINT, asElementId, floorRoomCoverage, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, runScript, sliceModel, units, type FloorRoomCoverage, type ScriptDefinition } from "../src";

const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

const ring = (points: readonly (readonly [number, number])[]) => points.map(([x, y]) => ({ x: units.mm(x), y: units.mm(y) }));
const rect = (x0: number, x1: number, y0 = 0, y1 = 2000) => ring([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const nativeRect = (x0: number, x1: number, y0: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

async function seed(): Promise<ModelState> {
  const empty: ModelState = { modelId: "coverage", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "ground", name: "Ground", elevation: units.mm(0) });
      const above = building.level(ctx, { id: "above", name: "Above", elevation: units.mm(4000) });
      building.floor(ctx, { id: "floor", level, points: rect(0, 10000), thickness: units.mm(200) });
      building.floor(ctx, { id: "with-hole", level, points: rect(0, 10000), holes: [rect(8000, 9000, 450, 1600)], thickness: units.mm(200) });
      building.room(ctx, { id: "room-a", level, name: "Office", number: "101", outline: rect(-2000, 6000) });
      building.room(ctx, { id: "room-b", level, name: "Library", number: "102", outline: rect(4000, 8000) });
      building.room(ctx, { id: "on-other-level", level: above, name: "Upstairs", number: "201", outline: rect(0, 10000) });
      building.room(ctx, { id: "only-touches", level, name: "Outside", number: "103", outline: rect(10000, 12000) });
      building.room(ctx, { id: "triangle", level, name: "Triangle", number: "104", outline: rect(0, 4000).slice(0, 3) });
      building.space(ctx, { id: "space-c", level, name: "Zone", number: "105", outline: rect(4500, 5500) });
      building.floor(ctx, { id: "l-floor", level, points: ring([[0, 0], [10000, 0], [10000, 2000], [6000, 2000], [6000, 4000], [0, 4000]]),
        holes: [rect(4500, 5500, 500, 1500)], thickness: units.mm(200) });
      building.room(ctx, { id: "l-a", level, name: "Full depth", number: "106", outline: rect(0, 6000, 0, 4000) });
      building.space(ctx, { id: "l-b", level, name: "South bar", number: "107", outline: rect(4000, 8000) });
      building.room(ctx, { id: "in-notch", level, name: "In notch", number: "108", outline: rect(7000, 9000, 2500, 3500) });
      building.room(ctx, { id: "in-hole", level, name: "In opening", number: "109", outline: rect(4650, 5350, 650, 1350) });
      building.room(ctx, { id: "l-room", level, name: "L room", number: "110", outline: ring([[0, 0], [4000, 0], [4000, 2000], [2000, 2000], [2000, 4000], [0, 4000]]) });
      const rotate = (points: readonly (readonly [number, number])[]) => ring(points.map(([x, y]) =>
        [900_000_000 + (3 * x - 4 * y) / 5, -900_000_000 + (4 * x + 3 * y) / 5] as const,
      ));
      const floorSquare = [[0, 0], [10000, 0], [10000, 10000], [0, 10000]] as const;
      const triangleA = [[0, 0], [10000, 0], [10000, 10000]] as const;
      const triangleB = [[0, 0], [10000, 0], [0, 10000]] as const;
      const triangleC = [[0, 0], [10000, 10000], [0, 10000]] as const;
      building.floor(ctx, { id: "diagonal-square", level, points: ring(floorSquare), thickness: units.mm(200) });
      building.floor(ctx, { id: "rotated-floor", level, points: rotate(floorSquare), thickness: units.mm(200),
        holes: [rotate([[4000, 1000], [6000, 1000], [6000, 2000], [4000, 2000]])] });
      building.room(ctx, { id: "triangle-a", level, name: "Triangle A", number: "111", outline: ring(triangleA) });
      building.room(ctx, { id: "triangle-b", level, name: "Triangle B", number: "112", outline: ring(triangleB) });
      building.room(ctx, { id: "triangle-c", level, name: "Triangle C", number: "113", outline: ring(triangleC) });
      building.room(ctx, { id: "rotated-a", level, name: "Rotated A", number: "114", outline: rotate(triangleA) });
      building.space(ctx, { id: "rotated-b", level, name: "Rotated B", number: "115", outline: rotate([...triangleB].reverse()) });
      // The native placement command a saved project uses. The flat room mirror
      // has no holes and must not be what this read uses.
      building.floor(ctx, { id: "sloped-floor", level, points: rect(0, 10000, 0, 10000), thickness: units.mm(200) });
      ctx.edit({ type: "set_element_placement", elementId: "sloped-floor", placement: {
        kind: "area", levelId: level, outline: nativeRect(0, 10000, 0, 10000), holes: [nativeRect(7000, 8000, 2000, 3000).reverse()],
        offsetMm: 0, vertical: "top", slope: { directionDeg: 31, rise: -0.75 },
      } });
      building.room(ctx, { id: "perforated-a", level, name: "Perforated A", number: "116", outline: rect(0, 6000, 0, 10000) });
      ctx.edit({ type: "set_element_placement", elementId: "perforated-a", placement: {
        kind: "area", levelId: level, outline: nativeRect(0, 6000, 0, 10000),
        holes: [nativeRect(4000, 5000, 2000, 4000).reverse(), nativeRect(1000, 2000, 5000, 7000).reverse()], offsetMm: 0, vertical: "top",
      } });
      building.room(ctx, { id: "perforated-neighbour", level, name: "Neighbour B", number: "117", outline: rect(4000, 8000, 0, 10000) });
      building.room(ctx, { id: "diagonal-room-hole", level, name: "Triangle with a void", number: "118", outline: ring(triangleA) });
      ctx.edit({ type: "set_element_placement", elementId: "diagonal-room-hole", placement: {
        kind: "area", levelId: level, outline: triangleA.map(([x, y]) => ({ x, y })),
        holes: [[{ x: 4000, y: 1000 }, { x: 5000, y: 2000 }, { x: 6000, y: 1000 }]], offsetMm: 0, vertical: "top",
      } });
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: SERVER_FEATURES, pictures: false, onAfterEdits(model) { built = model; } });
  if (!checked.ok || !built) throw new Error("The coverage fixture didn't build.");
  return built;
}

async function run(model: ModelState, slabId: string, roomIds: string[], ids = [slabId, ...roomIds], levels = true): Promise<FloorRoomCoverage> {
  const script = defineScript({
    kind: "layout",
    reads: { ids, levels },
    parameters: {},
    run(ctx) {
      ctx.report("Floor coverage for the supplied rooms", building.floorRoomCoverage(ctx, slabId, roomIds));
    },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected an edit-capable script's report.");
  expect(output.batches).toEqual([]);
  const result = output.report?.[0]?.value;
  if (!result) throw new Error("No coverage report.");
  return result as FloorRoomCoverage;
}

let model: ModelState;
beforeAll(async () => { model = await seed(); });

it("reports scoped unclaimed and multiply claimed areas, clipping at the floor edge and not repeating a room ID", async () => {
  const result = await run(model, "floor", ["room-b", "room-a", "room-a", "on-other-level", "only-touches"]);
  expect(result).toMatchObject({
    status: "checked", scope: "supplied_rooms_only", slabId: "floor", levelId: "ground",
    checkedRoomIds: ["room-a", "room-b"],
    excluded: [{ roomId: "on-other-level", code: "other_level" }, { roomId: "only-touches", code: "outside" }],
    floorArea: { kind: "area", value: 20 }, coveredArea: { kind: "area", value: 16 },
    unclaimed: { area: { kind: "area", value: 4 }, regionCount: 1, regions: [{ min: { x: { kind: "length", value: 8 } }, max: { x: { kind: "length", value: 10 } }, roomIds: [] }] },
    overlap: { area: { kind: "area", value: 4 }, regionCount: 1, regions: [{ min: { x: { kind: "length", value: 4 } }, max: { x: { kind: "length", value: 6 } }, roomIds: ["room-a", "room-b"] }] },
  });
  expect(result).not.toHaveProperty("slabSurface");
});

it("counts a triply claimed region once and identifies the three owners", async () => {
  const result = await run(model, "floor", ["space-c", "room-b", "room-a"]);
  expect(result).toMatchObject({
    status: "checked", coveredArea: { value: 16 },
    overlap: { area: { value: 4 }, regionCount: 3, regions: [{ roomIds: ["room-a", "room-b"] }, { roomIds: ["room-a", "room-b", "space-c"] }, { roomIds: ["room-a", "room-b"] }] },
  });
});

it("only reports full unclaimed area when all named rooms can be ruled out", async () => {
  expect(await run(model, "floor", ["on-other-level", "only-touches"])).toMatchObject({
    status: "checked", coveredArea: { value: 0 }, unclaimed: { area: { value: 20 } }, overlap: { area: { value: 0 } },
  });
  const missing = await run(model, "floor", ["room-a", "room-b"], ["floor", "room-a"]);
  expect(missing).toMatchObject({ status: "not_checked", excluded: [{ roomId: "room-b", code: "missing" }] });
  expect(missing).not.toHaveProperty("unclaimed");
});

it("uses the net L-shaped slab footprint less its opening for coverage, overlap and exclusions", async () => {
  const result = await run(model, "l-floor", ["l-b", "in-notch", "l-a", "in-hole"]);
  expect(result).toMatchObject({
    status: "checked", checkedRoomIds: ["l-a", "l-b"], excluded: [
      { roomId: "in-hole", code: "outside" }, { roomId: "in-notch", code: "outside" },
    ],
    floorArea: { kind: "area", value: 31 }, coveredArea: { kind: "area", value: 27 },
    unclaimed: { area: { kind: "area", value: 4 } }, overlap: { area: { kind: "area", value: 3 } },
  });
  if (result.status !== "checked") throw new Error(result.reason);
  const overlaps = result.overlap.regions;
  expect(overlaps.every((r) => r.roomIds.join() === "l-a,l-b" && r.max.y.value <= 2)).toBe(true);
  expect(overlaps.some((r) => r.min.x.value < 5.5 && r.max.x.value > 4.5 && r.min.y.value < 1.5 && r.max.y.value > 0.5)).toBe(false);
  expect(overlaps.reduce((sum, r) => sum + r.area.value, 0)).toBe(3);
  const holeOnly = await run(model, "with-hole", ["room-a"]);
  if (holeOnly.status !== "checked") throw new Error(holeOnly.reason);
  expect(holeOnly.floorArea.value).toBeCloseTo(18.85);
  expect(holeOnly.unclaimed.area.value).toBeCloseTo(6.85);
});

it("uses a concave room outline without filling its notch, and reads a triangular room as a triangle", async () => {
  expect(await run(model, "l-floor", ["l-room"])).toMatchObject({
    status: "checked", floorArea: { value: 31 }, coveredArea: { value: 12 }, unclaimed: { area: { value: 19 } },
  });
  expect(await run(model, "floor", ["room-a", "triangle"])).toMatchObject({
    status: "checked", checkedRoomIds: ["room-a", "triangle"],
    coveredArea: { value: 12 }, unclaimed: { area: { value: 8 } }, overlap: { area: { value: 4 } },
  });
});

it("splits a crossing of diagonal edges even though no corner is at the intersection", async () => {
  const result = await run(model, "diagonal-square", ["triangle-b", "triangle-a"]);
  expect(result).toMatchObject({
    status: "checked", checkedRoomIds: ["triangle-a", "triangle-b"],
    floorArea: { value: 100 }, coveredArea: { value: 75 },
    unclaimed: { area: { value: 25 }, regionCount: 2 },
    overlap: { area: { value: 25 }, regionCount: 2 },
  });
  if (result.status !== "checked") throw new Error(result.reason);
  const checkCells = (cells: typeof result.overlap.regions) => {
    for (const cell of cells) {
      const outline = cell.outline ?? [];
      expect(outline).toHaveLength(3);
      expect(cell.area.value).toBe(12.5);
      const [a, b, c] = outline;
      if (!a || !b || !c) throw new Error("Missing cell outline.");
      expect(Math.abs((b.x.value - a.x.value) * (c.y.value - a.y.value) - (c.x.value - a.x.value) * (b.y.value - a.y.value)) / 2).toBe(12.5);
      expect(cell.min.x.value).toBe(Math.min(...outline.map((p) => p.x.value)));
      expect(cell.max.y.value).toBe(Math.max(...outline.map((p) => p.y.value)));
    }
  };
  checkCells(result.unclaimed.regions);
  checkCells(result.overlap.regions);
  expect(result.overlap.regions.map(({ roomIds }) => roomIds)).toEqual([["triangle-a", "triangle-b"], ["triangle-a", "triangle-b"]]);
});

it("does not mistake rooms that share only a diagonal edge for overlapping area", async () => {
  expect(await run(model, "diagonal-square", ["triangle-c", "triangle-a"])).toMatchObject({
    status: "checked", checkedRoomIds: ["triangle-a", "triangle-c"], coveredArea: { value: 100 },
    unclaimed: { area: { value: 0 }, regionCount: 0 }, overlap: { area: { value: 0 }, regionCount: 0 },
  });
});

it("keeps true area under rotation and a far origin while taking out a diagonal slab opening", async () => {
  const result = await run(model, "rotated-floor", ["rotated-b", "rotated-a"]);
  expect(result).toMatchObject({ status: "checked", checkedRoomIds: ["rotated-a", "rotated-b"], excluded: [] });
  if (result.status !== "checked") throw new Error(result.reason);
  // A 3-4-5 rotation keeps the square's areas. The 2 m² opening is inside the 25 m² overlap.
  expect(result.floorArea.value).toBeCloseTo(98, 10);
  expect(result.coveredArea.value).toBeCloseTo(73, 10);
  expect(result.unclaimed.area.value).toBeCloseTo(25, 10);
  expect(result.overlap.area.value).toBeCloseTo(23, 10);
  expect(result.coveredArea.value + result.unclaimed.area.value).toBeCloseTo(result.floorArea.value, 10);
  expect(result.overlap.regions.reduce((sum, cell) => sum + cell.area.value, 0)).toBeCloseTo(23, 10);
});

it("keeps a nearly horizontal edge and refuses unreadable slopes or invalid slab rings", async () => {
  const slab = model.elements["l-floor"];
  if (slab?.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("Missing L-shaped slab.");
  const placement = slab.placement;
  const variant = (patch: Partial<typeof placement>): ModelState => ({
    ...model, elements: { ...model.elements, [slab.id]: { ...slab, placement: { ...placement, ...patch } } },
  });
  const unreadable = await run(variant({ slope: { directionDeg: 0, rise: Number.POSITIVE_INFINITY } }), slab.id, ["l-a"]);
  expect(unreadable).toMatchObject({ status: "not_checked", reason: expect.stringContaining("readable slope") });
  expect(unreadable).not.toHaveProperty("coveredArea");
  const nudged = placement.outline.map((p, i) => i === 1 ? { ...p, y: p.y + 0.001 } : p);
  const nearAxis = await run(variant({ outline: nudged }), slab.id, ["l-a"]);
  if (nearAxis.status !== "checked") throw new Error(nearAxis.reason);
  expect(nearAxis.floorArea.value).toBeCloseTo(30.999995, 10);
  expect(nearAxis.coveredArea.value).toBeCloseTo(22.9999982, 10);
  const crossed = [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 1000, y: 3000 }, { x: 0, y: 1000 }, { x: 10000, y: 3000 }];
  expect(await run(variant({ outline: crossed, holes: [] }), slab.id, ["l-a"])).toMatchObject({ status: "not_checked", reason: expect.stringContaining("slab plan") });
  const holeAtEdge = [[{ x: 0, y: 200 }, { x: 1000, y: 200 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }]];
  expect(await run(variant({ holes: holeAtEdge }), slab.id, ["l-a"])).toMatchObject({ status: "not_checked", reason: expect.stringContaining("strictly inside") });
});

it("gives sloped-face areas on a sloped slab and takes each room's own holes out of that room alone", async () => {
  const room = model.elements["perforated-a"];
  expect(room).toMatchObject({ kind: "room", placement: { kind: "area", holes: expect.arrayContaining([expect.any(Array)]) }, areaSqM: 56 });
  const result = await run(model, "sloped-floor", ["perforated-neighbour", "perforated-a", "perforated-a"]);
  expect(result).toMatchObject({
    status: "checked", checkedRoomIds: ["perforated-a", "perforated-neighbour"], excluded: [],
    floorArea: { kind: "area", value: 99 }, coveredArea: { value: 77 },
    unclaimed: { area: { value: 22 } }, overlap: { area: { value: 18 } },
    slabSurface: { floorArea: { value: 123.75 }, coveredArea: { value: 96.25 }, unclaimedArea: { value: 27.5 }, overlapArea: { value: 22.5 } },
  });
  if (result.status !== "checked" || !result.slabSurface) throw new Error("Expected a sloped slab report.");
  const surfaceSum = (regions: typeof result.unclaimed.regions) =>
    regions.reduce((total, region) => total + (region.surfaceArea?.value ?? NaN), 0);
  expect(surfaceSum(result.unclaimed.regions)).toBeCloseTo(27.5);
  expect(surfaceSum(result.overlap.regions)).toBeCloseTo(22.5);
  expect(result.slabSurface.coveredArea.value + result.slabSurface.unclaimedArea.value).toBeCloseTo(result.slabSurface.floorArea.value);
  const onlyA = await run(model, "sloped-floor", ["perforated-a"]);
  expect(onlyA).toMatchObject({ status: "checked", coveredArea: { value: 56 }, unclaimed: { area: { value: 43 } }, overlap: { area: { value: 0 } } });
  // Neighbour B still claims the patch inside A's opening. That is cover, not overlap, and not a slab opening.
  if (onlyA.status !== "checked") throw new Error(onlyA.reason);
  expect(result.coveredArea.value - onlyA.coveredArea.value).toBe(21);
  expect(result.overlap.regions.some(({ min, max }) => min.x.value < 5 && max.x.value > 4 && min.y.value < 4 && max.y.value > 2)).toBe(false);
});

it("keeps a diagonal room opening scoped to that room alone", async () => {
  const result = await run(model, "diagonal-square", ["diagonal-room-hole", "triangle-b"]);
  expect(result).toMatchObject({ status: "checked", floorArea: { value: 100 }, coveredArea: { value: 75 },
    unclaimed: { area: { value: 25 } }, overlap: { area: { value: 24 } } });
  expect(result).not.toHaveProperty("slabSurface");
  if (result.status !== "checked") throw new Error(result.reason);
  expect(result.overlap.regions.reduce((total, cell) => total + cell.area.value, 0)).toBeCloseTo(24);
});

it("does not turn a bad room hole into a misleading area total", async () => {
  const room = model.elements["perforated-a"];
  if (room?.kind !== "room" || room.placement?.kind !== "area") throw new Error("Missing perforated room.");
  const invalid = { ...model, elements: {
    ...model.elements,
    [room.id]: { ...room, placement: { ...room.placement, holes: [nativeRect(0, 1000, 2000, 3000)] } },
  } };
  const result = await run(invalid, "sloped-floor", ["perforated-neighbour", room.id]);
  expect(result).toMatchObject({ status: "not_checked", excluded: [{ roomId: room.id, code: "unsupported", reason: expect.stringContaining("strictly inside") }] });
  expect(result).not.toHaveProperty("coveredArea");
  expect(result).not.toHaveProperty("slabSurface");
});

it("keeps the same net areas when ring winding and model origin change", () => {
  const slab = model.elements["l-floor"];
  const room = model.elements["l-a"];
  const space = model.elements["l-b"];
  if (slab?.kind !== "slab" || slab.placement?.kind !== "area" || room?.kind !== "room" ||
    space?.kind !== "space" || space.bounds.kind !== "outline") throw new Error("Missing floor fixture.");
  const shift = (points: readonly { readonly x: number; readonly y: number }[]) =>
    [...points].reverse().map(({ x, y }) => ({ x: x + 1_000_000_000, y: y - 2_000_000_000 }));
  const elements = {
    ...model.elements,
    [slab.id]: { ...slab, outline: shift(slab.outline), placement: { ...slab.placement, outline: shift(slab.placement.outline), holes: slab.placement.holes?.map(shift) } },
    [room.id]: { ...room, outline: shift(room.outline), ...(room.placement?.kind === "area" ? { placement: { ...room.placement, outline: shift(room.placement.outline) } } : {}) },
    [space.id]: { ...space, bounds: { kind: "outline" as const, outline: shift(space.bounds.outline) } },
  };
  const levels = Object.values(elements).filter((el) => el.kind === "level");
  expect(floorRoomCoverage((id) => elements[id], slab.id, [space.id, room.id], levels)).toMatchObject({
    status: "checked", floorArea: { value: 31 }, coveredArea: { value: 27 },
    unclaimed: { area: { value: 4 } }, overlap: { area: { value: 3 } },
  });
});

it("does not silently match a missing or ambiguous legacy room level", async () => {
  expect(await run(model, "floor", ["room-a"], undefined, false)).toMatchObject({
    status: "not_checked", reason: expect.stringContaining("reads.levels"),
  });
  const ground = model.elements.ground;
  if (ground?.kind !== "level") throw new Error("Missing level.");
  const duplicate = { ...ground, id: asElementId("duplicate-ground") };
  const ambiguous = { ...model, elements: { ...model.elements, [duplicate.id]: duplicate } };
  expect(await run(ambiguous, "floor", ["room-a"])).toMatchObject({
    status: "not_checked", excluded: [{ roomId: "room-a", code: "unsupported", reason: expect.stringContaining("ambiguous") }],
  });
});

it("leaves an opened room's last known outline out of coverage evidence", async () => {
  const prior = model.elements["space-c"];
  if (prior?.kind !== "space" || prior.bounds.kind !== "outline" || !prior.levelId) throw new Error("No space fixture.");
  const stale: ModelState = { ...model, elements: {
    ...model.elements,
    [prior.id]: {
      ...prior,
      bounds: { kind: "bounded", outline: prior.bounds.outline, boundary: [], seed: { x: 5000, y: 1000 }, levelId: prior.levelId, open: { near: { x: 4500, y: 0 } } },
    },
  } };
  const result = await run(stale, "floor", ["room-a", prior.id]);
  expect(result).toMatchObject({ status: "not_checked", excluded: [{ roomId: prior.id, code: "open" }] });
  expect(result).not.toHaveProperty("overlap");
});

it("keeps totals beyond the region sample limit and refuses an oversized read", () => {
  const slab = model.elements.floor;
  const room = model.elements["room-a"];
  if (slab?.kind !== "slab" || room?.kind !== "room") throw new Error("No coverage fixture.");
  const ids = Array.from({ length: 64 }, (_, i) => `room-${i}`);
  const rooms = new Map(ids.map((id, i) => {
    const minX = 100 + 150 * i, maxX = minX + 50;
    return [id, { ...room, id: asElementId(id), placement: undefined, outline: nativeRect(minX, maxX, 0, 2000) }];
  }));
  const find = (id: string) => id === "floor" ? slab : rooms.get(id);
  const levels = Object.values(model.elements).filter((el) => el.kind === "level");
  const result = floorRoomCoverage(find, "floor", ids, levels);
  expect(result).toMatchObject({ status: "checked", unclaimed: { regionCount: 65 }, overlap: { regionCount: 0 } });
  if (result.status !== "checked") throw new Error(result.reason);
  expect(result.unclaimed.regions).toHaveLength(64);
  expect(result.unclaimed.area.value).toBeCloseTo(13.6);
  expect(floorRoomCoverage(find, "floor", [...ids, "one-too-many"], levels)).toMatchObject({ status: "not_checked", reason: expect.stringContaining("64") });
  const oversized = { ...room, placement: undefined, outline: Array.from({ length: 510 }, (_, i) => ({ x: i * 10, y: i % 2 })) };
  expect(floorRoomCoverage((id) => id === slab.id ? slab : oversized, slab.id, [room.id], levels))
    .toMatchObject({ status: "not_checked", reason: expect.stringContaining("512") });
});

it("bounds diagonal region samples without dropping area or regions from the counts", () => {
  const slab = model.elements.floor;
  const room = model.elements["room-a"];
  if (slab?.kind !== "slab" || room?.kind !== "room") throw new Error("No coverage fixture.");
  const ids = Array.from({ length: 64 }, (_, i) => `small-triangle-${i}`);
  const rooms = new Map(ids.map((id, i) => {
    const x = 100 + 150 * i;
    return [id, { ...room, id: asElementId(id), placement: undefined, outline: [{ x, y: 0 }, { x: x + 50, y: 0 }, { x: x + 25, y: 500 }] }];
  }));
  const levels = Object.values(model.elements).filter((el) => el.kind === "level");
  const result = floorRoomCoverage((id) => id === slab.id ? slab : rooms.get(id), slab.id, ids, levels);
  expect(result).toMatchObject({ status: "checked", unclaimed: { regionCount: 193 }, overlap: { regionCount: 0 } });
  if (result.status !== "checked") throw new Error(result.reason);
  expect(result.unclaimed.regions).toHaveLength(24);
  expect(result.checkedRoomIds).toHaveLength(64);
  expect(result.unclaimed.area.value).toBeCloseTo(19.2, 10);
  expect(result.coveredArea.value).toBeCloseTo(0.8, 10);
});

it("refuses a selection whose diagonal edges cross too many times", () => {
  const slab = model.elements.floor;
  const room = model.elements["room-a"];
  if (slab?.kind !== "slab" || room?.kind !== "room") throw new Error("No coverage fixture.");
  const ids = Array.from({ length: 64 }, (_, i) => `crossing-${i}`);
  const rooms = new Map(ids.map((id, i) => {
    const startY = 50 + 20 * i, endY = 53 + 20 * (63 - i) + i * i / 16;
    return [id, { ...room, id: asElementId(id), placement: undefined, outline: [
      { x: 0, y: startY }, { x: 10000, y: endY }, { x: 10000, y: endY + 10 }, { x: 0, y: startY + 10 },
    ] }];
  }));
  const find = (id: string) => id === slab.id ? slab : rooms.get(id);
  const levels = Object.values(model.elements).filter((el) => el.kind === "level");
  expect(floorRoomCoverage(find, slab.id, ids.slice(0, 5), levels)).toMatchObject({ status: "checked" });
  const result = floorRoomCoverage(find, slab.id, ids, levels);
  expect(result).toMatchObject({ status: "not_checked", reason: expect.stringContaining("too many times") });
  expect(result).not.toHaveProperty("coveredArea");
});

it("refuses a lookup function when slab cutters are registered, and allows surface-mounted elements that cut no void", () => {
  const levels = Object.values(model.elements).filter((e) => e.kind === "level");
  const shaft = { id: asElementId("shaft"), kind: "zz.shaft", version: 1, authoredRev: {}, hostId: "l-floor" } as unknown as BimElement;
  const elements: ModelState["elements"] = { ...model.elements, shaft };
  const voidOf = jest.fn(() => null);
  const pack = definePack({ id: "zz", name: "Shaft fixture", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
    contribute(HOST_VOID_POINT, [{ kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"], voidOf }]),
  ]);
  withPackSet(PackSet.create([pack]), () => {
    expect(floorRoomCoverage((id) => elements[id], "l-floor", ["l-a"], levels)).toMatchObject({ status: "not_checked", reason: expect.stringContaining("hosted cut") });
    expect(voidOf).not.toHaveBeenCalled();
    expect(floorRoomCoverage(elements, "floor", ["room-a"], levels)).toMatchObject({ status: "checked" });
    expect(voidOf).not.toHaveBeenCalled();
    // Explicit null from voidOf means the hosted element cuts no void (e.g. surface-mounted).
    expect(floorRoomCoverage(elements, "l-floor", ["l-a"], levels)).toMatchObject({ status: "checked", floorArea: { value: 31 }, coveredArea: { value: 23 } });
    expect(voidOf).toHaveBeenCalledTimes(1);
  });
});

it("measures orthogonal, overlapping, edge-crossing and diagonal hosted cuts without double-subtracting", async () => {
  const levels = Object.values(model.elements).filter((e) => e.kind === "level");
  type ShaftEl = BimElement & { readonly hostId: string; readonly profile: readonly { readonly x: number; readonly y: number }[]; readonly role?: "open" | "fill"; readonly depthMm?: number; readonly deleted?: boolean };
  const makeShaft = (id: string, hostId: string, profile: readonly { readonly x: number; readonly y: number }[], extra: Partial<Pick<ShaftEl, "role" | "depthMm" | "deleted">> = {}): ShaftEl =>
    ({ id: asElementId(id), kind: "zz.shaft", version: 1, authoredRev: {}, hostId, profile, ...extra }) as unknown as ShaftEl;
  const pack = definePack({ id: "zz", name: "Shaft fixture", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
    contribute(HOST_VOID_POINT, [{
      kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"],
      voidOf: (el, host) => {
        const s = el as ShaftEl;
        return { elementId: el.id, hostId: host.id, role: s.role ?? "open", profile: s.profile, ...(s.depthMm === undefined ? {} : { depthMm: s.depthMm }) };
      },
    }]),
  ]);

  const set = PackSet.create([pack]);
  const elements: ModelState["elements"] = {
    ...model.elements,
    "cut-a": makeShaft("cut-a", "floor", nativeRect(1000, 3000, 0, 1000)),
    "cut-b": makeShaft("cut-b", "floor", nativeRect(2000, 4000, 500, 1500), { role: "fill", depthMm: 200 }),
    "cut-edge": makeShaft("cut-edge", "floor", nativeRect(8000, 11000, -500, 1000)),
    "cut-outside": makeShaft("cut-outside", "floor", nativeRect(20000, 22000, 0, 2000)),
    "cut-deleted": makeShaft("cut-deleted", "floor", nativeRect(5000, 6000, 0, 2000), { deleted: true }),
  };

  withPackSet(set, () => {
    // 1. Orthogonal interior cut + overlapping second cut + cut overhanging slab edge + cut completely outside slab.
    // "floor" is [0,10000]x[0,2000] (20 m²); room-a covers [0,6000]x[0,2000] (12 m²); room-b covers [4000,8000]x[0,2000] (8 m²).
    // cut-a: [1000,3000]x[0,1000] (2 m² inside room-a, touches bottom edge)
    // cut-b: [2000,4000]x[500,1500] (2 m², overlaps cut-a by 0.5 m² -> union of a & b is 3.5 m² inside room-a)
    // cut-edge: [8000,11000]x[-500,1000] (overhangs right & bottom edges -> removes [8000,10000]x[0,1000] = 2 m² of unclaimed floor)
    // cut-outside: [20000,22000]x[0,2000] (completely outside -> removes 0 m²)
    // cut-deleted: [5000,6000]x[0,2000] marked deleted -> ignored
    const res = floorRoomCoverage(elements, "floor", ["room-a", "room-b"], levels);
    expect(res).toMatchObject({ status: "checked", checkedRoomIds: ["room-a", "room-b"], excluded: [] });
    if (res.status !== "checked") throw new Error(res.reason);
    // Net floor = 20 - 3.5 - 2 = 14.5 m²; covered = 16 - 3.5 = 12.5 m²; unclaimed = 4 - 2 = 2 m²; overlap = 4 m².
    expect(res.floorArea.value).toBeCloseTo(14.5, 9);
    expect(res.coveredArea.value).toBeCloseTo(12.5, 9);
    expect(res.unclaimed.area.value).toBeCloseTo(2, 9);
    expect(res.overlap.area.value).toBeCloseTo(4, 9);

    // 2. Hosted cut overlapping a native slab opening on l-floor (31 m² net: 32 m² minus native hole [4500,5500]x[500,1500]).
    // Adding hosted cut [4500,6500]x[500,1500] (2 m²) overlaps the 1 m² native hole, so only 1 extra m² is removed -> 30 m² net.
    // Also a room sitting wholly inside the hosted cut is excluded as "outside".
    const overlapHoleElements: ModelState["elements"] = {
      ...model.elements,
      "cut-hole": makeShaft("cut-hole", "l-floor", nativeRect(4500, 6500, 500, 1500)),
      "in-hosted-cut": { ...model.elements["in-hole"]!, id: asElementId("in-hosted-cut"), outline: nativeRect(5600, 6400, 600, 1400), placement: undefined } as BimElement,
    };
    const holeRes = floorRoomCoverage(overlapHoleElements, "l-floor", ["l-a", "l-b", "in-hosted-cut"], levels);
    expect(holeRes).toMatchObject({ status: "checked", checkedRoomIds: ["l-a", "l-b"], excluded: [{ roomId: "in-hosted-cut", code: "outside" }] });
    if (holeRes.status !== "checked") throw new Error(holeRes.reason);
    expect(holeRes.floorArea.value).toBeCloseTo(30, 9);
    expect(holeRes.coveredArea.value).toBeCloseTo(26, 9);
    expect(holeRes.overlap.area.value).toBeCloseTo(2.5, 9);

    // 3. Diagonal hosted cut on diagonal-square (100 m²), triangle-a covers lower-right 50 m², triangle-b covers lower-left 50 m².
    // Cut triangle [(0,0), (4000,0), (0,4000)] has area 8 m²: 4 m² in overlap (x+y<=4000, y<=x), 4 m² in triangle-b only (x+y<=4000, y>=x).
    const diagElements: ModelState["elements"] = {
      ...model.elements,
      "diag-cut": makeShaft("diag-cut", "diagonal-square", [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 0, y: 4000 }]),
    };
    const diagRes = floorRoomCoverage(diagElements, "diagonal-square", ["triangle-a", "triangle-b"], levels);
    if (diagRes.status !== "checked") throw new Error(diagRes.reason);
    expect(diagRes.floorArea.value).toBeCloseTo(92, 9);
    expect(diagRes.coveredArea.value).toBeCloseTo(67, 9);
    expect(diagRes.unclaimed.area.value).toBeCloseTo(25, 9);
    expect(diagRes.overlap.area.value).toBeCloseTo(21, 9);

    // 4. Hosted cut on a sloped slab scales slabSurface areas consistently.
    // sloped-floor is 100 m² less 1 m² native hole = 99 m², rise = -0.75 (surface factor = 1.25).
    // Adding a 3 m² hosted cut at [0,3000]x[0,1000] leaves 96 m² plan and 120 m² sloped surface.
    const slopedElements: ModelState["elements"] = {
      ...model.elements,
      "sloped-cut": makeShaft("sloped-cut", "sloped-floor", nativeRect(0, 3000, 0, 1000)),
    };
    const slopedRes = floorRoomCoverage(slopedElements, "sloped-floor", ["perforated-a"], levels);
    if (slopedRes.status !== "checked" || !slopedRes.slabSurface) throw new Error("Expected checked sloped slab with cut.");
    expect(slopedRes.floorArea.value).toBeCloseTo(96, 9);
    expect(slopedRes.coveredArea.value).toBeCloseTo(53, 9);
    expect(slopedRes.slabSurface.floorArea.value).toBeCloseTo(120, 9);
    expect(slopedRes.slabSurface.coveredArea.value).toBeCloseTo(66.25, 9);

    // 5. Hosted cut removing 100% of the slab refuses cleanly (no positive net area).
    const fullCut = floorRoomCoverage({ ...model.elements, "all": makeShaft("all", "floor", nativeRect(-500, 10500, -500, 2500)) }, "floor", ["room-a"], levels);
    expect(fullCut).toMatchObject({ status: "not_checked", reason: expect.stringContaining("positive net plan area") });
  });

  // 6. Script-level read: refuses when reads.kinds omits zz.shaft, succeeds when included.
  const modelWithCut: ModelState = { ...model, elements };
  const runWithPack = (script: ScriptDefinition) =>
    runScript(script, { slice: sliceModel(modelWithCut, script.manifest.reads, [], SERVER_FEATURES), packs: set, values: {}, scriptHash: "sample" });
  const omitCuts = defineScript({
    kind: "layout",
    reads: { ids: ["floor", "room-a"], levels: true },
    parameters: {},
    run(ctx) { ctx.report("Missing cut kind", building.floorRoomCoverage(ctx, "floor", ["room-a"])); },
  });
  const missingOut = await runWithPack(omitCuts);
  if (missingOut.kind !== "edits") throw new Error("Expected report.");
  expect(missingOut.report?.[0]?.value).toMatchObject({ status: "not_checked", reason: expect.stringContaining("zz.shaft") });
  const withAll = defineScript({
    kind: "layout",
    reads: { all: true },
    parameters: {},
    run(ctx) { ctx.report("Cut coverage", building.floorRoomCoverage(ctx, "floor", ["room-a", "room-b"])); },
  });
  const out = await runWithPack(withAll);
  if (out.kind !== "edits") throw new Error("Expected report.");
  expect(out.report?.[0]?.value).toMatchObject({ status: "checked", floorArea: { value: 14.5 }, coveredArea: { value: 12.5 } });
});

it("fails closed when a hosted cut has unreadable, self-intersecting, partial-depth or throwing geometry", () => {
  const levels = Object.values(model.elements).filter((e) => e.kind === "level");
  const shaft = { id: asElementId("bad-shaft"), kind: "zz.shaft", version: 1, authoredRev: {}, hostId: "floor" } as unknown as BimElement;
  const elements: ModelState["elements"] = { ...model.elements, "bad-shaft": shaft };

  const cases: readonly [string, () => unknown][] = [
    ["throws", () => { throw new Error("boom"); }],
    ["undefined", () => undefined],
    ["wrong host", () => ({ elementId: "bad-shaft", hostId: "l-floor", role: "open", profile: nativeRect(1000, 2000, 500, 1500) })],
    ["invalid role", () => ({ elementId: "bad-shaft", hostId: "floor", role: "mystery", profile: nativeRect(1000, 2000, 500, 1500) })],
    ["too few corners", () => ({ elementId: "bad-shaft", hostId: "floor", role: "open", profile: [{ x: 1000, y: 500 }, { x: 2000, y: 500 }] })],
    ["non-finite coord", () => ({ elementId: "bad-shaft", hostId: "floor", role: "open", profile: [{ x: 1000, y: 500 }, { x: NaN, y: 500 }, { x: 2000, y: 1500 }] })],
    ["self-intersecting", () => ({ elementId: "bad-shaft", hostId: "floor", role: "open", profile: [{ x: 1000, y: 500 }, { x: 3000, y: 1500 }, { x: 3000, y: 500 }, { x: 1000, y: 1500 }] })],
    ["partial depth", () => ({ elementId: "bad-shaft", hostId: "floor", role: "open", depthMm: 80, profile: nativeRect(1000, 2000, 500, 1500) })],
    ["non-positive depth", () => ({ elementId: "bad-shaft", hostId: "floor", role: "open", depthMm: 0, profile: nativeRect(1000, 2000, 500, 1500) })],
    ["too many corners", () => ({ elementId: "bad-shaft", hostId: "floor", role: "open", profile: Array.from({ length: 510 }, (_, i) => ({ x: 1000 + i, y: 500 + (i % 2) * 100 })) })],
  ];

  for (const [label, makeVoid] of cases) {
    const pack = definePack({ id: "zz", name: `Bad ${label}`, version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(HOST_VOID_POINT, [{ kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"], voidOf: makeVoid as never }]),
    ]);
    withPackSet(PackSet.create([pack]), () => {
      const res = floorRoomCoverage(elements, "floor", ["room-a"], levels);
      expect({ label, status: res.status }).toEqual({ label, status: "not_checked" });
      expect(res).not.toHaveProperty("coveredArea");
    });
  }
});
