// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * What a line goes through, and what a round window in a surface shows. Every
 * depth is worked by hand from the elements below. The rule under test: only
 * what the model holds, and a plain reason for what it can't place.
 */
import { insideWords, lookInside, throughModel, type Point3 } from "../src";
import { twoLevels } from "./a13a-fixtures";

const SET = "project.w";
const BOARD = { materialId: "project.board", thicknessMm: 15 };
const STUDS = { materialId: "project.studs", thicknessMm: 90, studSpace: true };
const TILE = { materialId: "project.tile", thicknessMm: 10 };
type Log = ReturnType<typeof twoLevels>;

function start(layers: readonly Record<string, unknown>[] = [BOARD, STUDS, BOARD]): Log {
  const m = twoLevels("look-inside");
  for (const [id, name] of [["project.board", "Board"], ["project.studs", "Stud space"], ["project.tile", "Tile"]] as const) m.ok({ type: "save_catalog_entry", entry: { type: "material", id, name, category: "finish", color: "#cccccc" } });
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: SET, name: "W", layers } });
  return m;
}
/** Along x at y = 0, its left face toward +y. */
const wall = (m: Log, thicknessMm: number, values: Record<string, unknown> = { "material.layer_set": SET }, id = "w", y = 0) =>
  m.ok({ type: "create_element", kind: "wall", elementId: id, levelId: "L1", values, placement: { kind: "line", start: { x: 0, y }, end: { x: 4000, y } }, size: { thicknessMm, heightMm: 3000 } });
const slab = (m: Log, id: string, levelId: string, thicknessMm: number, values: Record<string, unknown>) =>
  m.ok({ type: "create_element", kind: "slab", elementId: id, levelId, values, placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }] }, size: { thicknessMm } });
const slanting = (m: Log, id: string, z: number, from: readonly [number, number], to: readonly [number, number]) =>
  m.ok({ type: "route_run", idPrefix: id, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 25, material: "copper" }, elevationMm: z, system: { id: "sys", kind: "domestic_cold_water", name: "Secret name" }, points: [from, to].map(([x, y]) => ({ x, y })) });
const pipe = (m: Log, y: number, z: number) =>
  m.ok({ type: "route_run", idPrefix: "p", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 25, material: "copper" }, elevationMm: z, system: { id: "sys", kind: "domestic_cold_water", name: "Secret name" }, points: [{ x: 500, y }, { x: 3500, y }] });

/** Straight at the wall's left face, from 500 mm off its centre line. */
const AIM: { readonly from: Point3; readonly direction: Point3 } = { from: { x: 2000, y: 500, z: 1500 }, direction: { x: 0, y: -1, z: 0 } };
const layersOf = (steps: readonly { readonly name: string | null; readonly fromMm: number; readonly toMm: number }[]) => steps.map(({ name, fromMm, toMm }) => [name, Math.round(fromMm), Math.round(toMm)]);

describe("throughModel", () => {
  it("lists what a line goes through in order, with each layer where the line crosses it", () => {
    const m = start();
    wall(m, 120);
    wall(m, 100, {}, "back", -400);
    const crossed = throughModel(m.head, AIM);
    expect(crossed.map(({ elementId, fromMm, toMm, layersMissing }) => [elementId, Math.round(fromMm), Math.round(toMm ?? -1), layersMissing])).toEqual([["w", 440, 560, null], ["back", 850, 950, "none"]]);
    expect(layersOf(crossed[0]?.layers ?? [])).toEqual([["Board", 440, 455], ["Stud space", 455, 545], ["Board", 545, 560]]);
    expect(crossed[0]?.layers.map((l) => l.hollow)).toEqual([false, true, false]);
  });

  it("runs the layers from the stated face, whichever side the line comes from", () => {
    const m = start([TILE, STUDS, BOARD]);
    wall(m, 115, { "material.layer_set": SET, "material.exterior_side": "right" });
    const [from] = throughModel(m.head, AIM);
    const [back] = throughModel(m.head, { from: { x: 2000, y: -500, z: 1500 }, direction: { x: 0, y: 1, z: 0 } });
    expect(from?.layers.map((l) => l.name)).toEqual(["Board", "Stud space", "Tile"]);
    expect(back?.layers.map((l) => l.name)).toEqual(["Tile", "Stud space", "Board"]);
  });

  it("crosses a layer at a slant for longer, by 1 over the cosine", () => {
    const m = start();
    wall(m, 120);
    const [one] = throughModel(m.head, { from: { x: 1000, y: 500, z: 1500 }, direction: { x: 1, y: -1, z: 0 } });
    expect(one?.layers.map((l) => Math.round(l.toMm - l.fromMm))).toEqual([15, 90, 15].map((t) => Math.round(t * Math.SQRT2)));
  });

  it("says why layers aren't placed, and never puts them in a guessed order", () => {
    const side = start([TILE, STUDS, BOARD]);
    wall(side, 115);
    expect(throughModel(side.head, AIM)[0]).toMatchObject({ layers: [], layersMissing: "side", statedLayers: [{ name: "Tile" }, { name: "Stud space" }, { name: "Board" }] });
    // As thick from both faces, but not alike.
    const swapped = start([{ ...TILE, thicknessMm: 15 }, STUDS, BOARD]);
    wall(swapped, 120);
    expect(throughModel(swapped.head, AIM)[0]?.layersMissing).toBe("side");
    const thick = start();
    wall(thick, 200);
    expect(throughModel(thick.head, AIM)[0]).toMatchObject({ layers: [], layersMissing: "thickness" });
  });

  it("runs a slab's layers down from its top", () => {
    const m = start([TILE, { ...BOARD, thicknessMm: 190 }]);
    slab(m, "s", "L2", 200, { "material.layer_set": SET });
    const below = throughModel(m.head, { from: { x: 2000, y: 2000, z: 2000 }, direction: { x: 0, y: 0, z: 1 }, reachMm: 4000 });
    expect(below.map((one) => one.layers.map((l) => l.name))).toEqual([["Board", "Tile"]]);
  });
});

describe("lookInside", () => {
  it("opens the wall down to its last layer, and names the pipe under the middle", () => {
    const m = start();
    wall(m, 120);
    pipe(m, 0, 1500);
    const seen = lookInside(m.head, AIM);
    expect(seen).toMatchObject({ axis: { y: -1 }, radiusMm: 600, through: false, members: [] });
    expect(seen?.depthMm).toBeCloseTo(120);
    expect(seen?.opened.map((o) => [o.elementId, o.layersMissing])).toEqual([["w", null]]);
    expect(layersOf(seen?.steps ?? [])).toEqual([["Board", 0, 15], ["Stud space", 15, 105], ["Board", 105, 120]]);
    expect(seen?.inside).toHaveLength(1);
    expect(seen?.under?.name).toMatch(/cold water pipe/i);
    expect(seen?.under?.size).toBeTruthy();
    expect(seen?.under?.behind).toBe(false);
    expect(seen && insideWords(seen, "metric")).toMatchObject({ within: expect.stringMatching(/^Wall/), behind: null });
  });

  it.each([["straight in", 0], ["at a slant", 200]])("says what stands behind the wall is behind it, not in it, %s", (_, aside) => {
    const m = start();
    wall(m, 120, {});
    // Its near face is 40 mm past the wall's far face.
    m.ok({ type: "create_element", kind: "wall", elementId: "other", levelId: "L1", values: { mark: "B" }, placement: { kind: "line", start: { x: 0, y: -150 }, end: { x: 4000, y: -150 } }, size: { thicknessMm: 100, heightMm: 3000 } });
    const seen = lookInside(m.head, { from: { x: 2000 - aside, y: 500, z: 1500 }, direction: { x: aside, y: -500, z: 0 } });
    expect(seen).toMatchObject({ opened: [{ elementId: "w" }], through: true, under: { elementId: "other", behind: true } });
    expect(seen && insideWords(seen, "metric")).toMatchObject({ name: "Wall B", within: null, behind: expect.stringMatching(/^Wall/) });
  });

  it("names what is in the wall, not the pipes hung in front of it", () => {
    const m = start();
    wall(m, 120);
    pipe(m, 0, 1500);
    for (const y of [100, 160]) {
      m.ok({ type: "route_run", idPrefix: `front-${y}`, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 25, material: "copper" }, elevationMm: 1500, system: { id: "front", kind: "domestic_hot_water", name: "HW" }, points: [{ x: 500, y }, { x: 3500, y }] });
    }
    const seen = lookInside(m.head, AIM);
    expect(seen?.opened.map((o) => o.elementId)).toEqual(["w"]);
    expect(seen?.under).toMatchObject({ name: expect.stringMatching(/cold water pipe/i), behind: false });
  });

  it("shows a wall with layers and nothing in it as that, with nothing added", () => {
    const m = start();
    wall(m, 120);
    expect(lookInside(m.head, AIM)).toMatchObject({ under: null, inside: [], members: [] });
  });

  it("has one step and a reason for a wall whose layers the model doesn't state", () => {
    const m = start();
    wall(m, 120, {});
    const seen = lookInside(m.head, AIM);
    expect(seen?.opened[0]?.layersMissing).toBe("none");
    expect(seen?.steps).toMatchObject([{ layer: false, materialId: null }]);
  });

  it.each<[number, boolean]>([[1200, false], [2150, true], [2250, true]])("clips a diagonal pipe crossing the wall at x=%i to the actual window depth", (crossingX, included) => {
    const m = start();
    wall(m, 120);
    m.ok({
      type: "route_run", idPrefix: "p", levelId: "L1", domain: "pipe",
      size: { shape: "pipe", nominalMm: 25, material: "copper" }, elevationMm: 1500,
      system: { id: "sys", kind: "domestic_cold_water", name: "Water" },
      points: [500, 3500].map((x) => ({ x, y: x - crossingX })),
    });
    expect(lookInside(m.head, AIM)?.inside).toEqual(included ? ["p-s1"] : []);
  });

  it("includes a pipe 450 mm above the aim in the walk, but leaves it out of a smaller requested window", () => {
    const m = start();
    wall(m, 120);
    pipe(m, 0, 1950);
    expect(lookInside(m.head, AIM)).toMatchObject({ inside: ["p-s1"], under: null });
    expect(lookInside(m.head, { ...AIM, radiusMm: 300 })).toMatchObject({ inside: [], under: null });
  });

  it("leaves out a pipe that passes beside the window, and one behind the wall's far face", () => {
    const m = start();
    wall(m, 120);
    pipe(m, 0, 2130);
    expect(lookInside(m.head, AIM)?.inside).toEqual([]);
    const behind = start();
    wall(behind, 120);
    pipe(behind, -300, 1500);
    const seen = lookInside(behind.head, AIM);
    // It stands in the space behind, so the window opens through to it.
    expect(seen).toMatchObject({ through: true, inside: [] });
    expect(seen?.under?.name).toMatch(/pipe/i);
    expect(seen?.under?.fromMm).toBeGreaterThan(340);
    expect(seen?.under?.fromMm).toBeLessThan(360);
  });

  it("counts a slanting pipe only where it crosses the wall inside the window", () => {
    const inside = (from: readonly [number, number], to: readonly [number, number], z = 1500) => {
      const m = start();
      wall(m, 120);
      slanting(m, "slant", z, from, to);
      return lookInside(m.head, { ...AIM, radiusMm: 300 })?.inside.length;
    };
    // Through the wall at x = 1200, 800 mm to the side. Straight ahead it is on the far side of the wall.
    expect(inside([500, -700], [3500, 2300])).toBe(0);
    // Through it in the middle, and 100 mm above the middle.
    expect(inside([1300, -700], [4300, 2300])).toBe(1);
    expect(inside([1300, -700], [4300, 2300], 1600)).toBe(1);
    // It is in the wall from x = 1640 to 1760, give or take its own width. The window begins at 1700.
    expect(inside([1000, 700], [4000, -2300])).toBe(1);
    // In the wall up to x = 1660 and its own width: 25 mm short of the window.
    expect(inside([900, 700], [3900, -2300])).toBe(0);
    // Across the window, but over it.
    expect(inside([1300, -700], [4300, 2300], 1830)).toBe(0);
  });

  it("finds what is far larger than the window, though none of its edges is near", () => {
    const m = start();
    wall(m, 120);
    // As long and high as the wall, inside it.
    wall(m, 40, {}, "core");
    expect(lookInside(m.head, AIM)?.inside).toEqual(["core"]);
  });

  it("opens a ceiling right through, onto the duct over it", () => {
    const m = start();
    m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "c", levelId: "L1", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }], heightMm: 2700 }] });
    m.ok({ type: "route_run", idPrefix: "d", levelId: "L1", domain: "duct", size: { shape: "rect", width: 600, height: 300 }, elevationMm: 3300, system: { id: "sa", kind: "supply_air", name: "SA" }, points: [{ x: 0, y: 2000 }, { x: 4000, y: 2000 }] });
    const seen = lookInside(m.head, { from: { x: 2000, y: 2000, z: 1500 }, direction: { x: 0, y: 0, z: 1 } });
    expect(seen?.opened.map((o) => o.elementId)).toEqual(["c"]);
    expect(seen).toMatchObject({ through: true, axis: { z: 1 }, radiusMm: 600 });
    expect(seen?.depthMm).toBeCloseTo(20);
    expect(seen?.under).toMatchObject({ name: expect.stringMatching(/duct/i), behind: true });
  });

  it("says a pipe is in there that the view hides, without naming it under the middle", () => {
    const m = start();
    wall(m, 120);
    pipe(m, 0, 1500);
    const [hidden] = lookInside(m.head, AIM)?.inside ?? [];
    expect(lookInside(m.head, { ...AIM, unseen: [hidden ?? ""] })).toMatchObject({ under: null, inside: [hidden], unseen: [hidden] });
    // A hidden wall in front is looked past, not opened.
    wall(m, 100, {}, "front", 300);
    expect(lookInside(m.head, { ...AIM, unseen: ["front"] })?.opened.map((o) => o.elementId)).toEqual(["w"]);
  });

  it("tells of what a group hides by default, and not of what is demolished by now", () => {
    const m = start();
    wall(m, 120);
    pipe(m, 0, 1500);
    const [run] = lookInside(m.head, AIM)?.inside ?? [];
    if (!run) throw new Error("no pipe");
    m.ok({ type: "create_group", groupId: "g", name: "Option B", defaultVisibility: "hide" });
    m.ok({ type: "assign_elements_to_group", groupId: "g", ids: ["w", run] });
    expect(lookInside(m.head, AIM)).toMatchObject({ opened: [{ elementId: "w" }], inside: [run] });
    m.ok({ type: "create_phase", phaseId: "gone", name: "Demolition" });
    m.ok({ type: "create_phase", phaseId: "after", name: "After", after: "gone" });
    m.ok({ type: "set_element_phases", ids: [run], phaseDemolished: "gone" });
    m.ok({ type: "set_active_phase", phaseId: "after" });
    expect(lookInside(m.head, AIM)?.inside).toEqual([]);
  });

  it("gives the same window with only the near elements to look at, and none where nothing is", () => {
    const m = start();
    wall(m, 120);
    pipe(m, 0, 1500);
    expect(lookInside(m.head, { ...AIM, ids: Object.keys(m.head.elements) })).toEqual(lookInside(m.head, AIM));
    expect(lookInside(m.head, { ...AIM, direction: { x: 0, y: 1, z: 0 } })).toBeNull();
  });
});
