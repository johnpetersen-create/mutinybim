// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A stud wall with a recess (issue #2365): what stands between the studs is no clash, but where a recess has taken the
 * studs away, what is left of the wall decides. No command writes a recess yet, so the wall is given its own directly.
 */
import type { BimElement, Wall, WallRecess } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../src";

const IN = 25.4, FT = 304.8, HALF = 60.5;
type Recess = Partial<WallRecess>;

/** A 20 ft wall along x, 121 thick and centred on y = 0: 3 1/2 in. studs between two boards. Recesses run from 2500 to 3600 along it and 600 to 2000 up. */
function wall(cuts: readonly Recess[], over: Partial<Wall> = {}) {
  const m = twoLevels("stud-space-recess");
  for (const id of ["gyp", "stud"]) m.ok({ type: "save_catalog_entry", entry: { type: "material", id: `project.${id}`, name: id === "gyp" ? "gypsum board" : "stud layer", category: "finish", color: "#cccccc" } });
  const gyp = { materialId: "project.gyp", thicknessMm: 0.625 * IN };
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.w", name: "W", layers: [gyp, { materialId: "project.stud", thicknessMm: 3.5 * IN, function: "structure", studSpace: true }, gyp] } });
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", values: { "material.layer_set": "project.w" }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } }, size: { thicknessMm: 2 * HALF, heightMm: 10 * FT } });
  /** A straight pipe, also a sloped one: routing would make that a level run and a drop, so its ends are set directly. */
  const pipe = (from: readonly [number, number, number], to: readonly [number, number, number]) => {
    const [a, b] = [from, to].map(([x, y, z]) => ({ x, y, z }));
    if (!a || !b) return;
    m.ok({ type: "route_run", idPrefix: "p", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: IN, material: "copper" }, elevationMm: 1000, system: { id: "sys", kind: "domestic_cold_water", name: "Cold water" }, points: [{ x: 1000, y: 0 }, { x: 5000, y: 0 }] });
    const run = Object.values(m.head.elements).find((e) => e.kind === "run_segment");
    if (!run) throw new Error("no pipe");
    m.head = { ...m.head, elements: { ...m.head.elements, [run.id]: { ...run, start: a, end: b } } };
  };
  /** A box, its middle in plan at (x, y) and its foot at z; or mounted on the wall's left face at x. */
  const box = ([w, d, h]: readonly [number, number, number], x: number, y: number | "face", z: number, more: readonly object[] = []) => {
    const mounted = y === "face";
    m.ok({
      type: "place_part", partId: "box", typeId: "box-type", levelId: "L1", mark: "BOX", position: { x, y: mounted ? HALF : y }, offsetMm: z,
      partType: { familyName: "Box", typeName: "Box", category: "electrical_device", hosting: mounted ? "wall_face" : "free", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"], geometry: [{ kind: "box", center: [0, mounted ? -d / 2 : 0, h / 2], size: [w, d, h] }, ...more], symbol: [{ kind: "rect", center: [0, 0], size: [76, 76] }], source: { kind: "script" } },
      ...(mounted ? { host: { kind: "wall_face", elementId: "wall", stationMm: x, side: 1, faceOffsetMm: 0 } } : { rotationDeg: 0 }),
    });
  };
  const hard = (): string[] => {
    const own = m.head.elements["wall"];
    const cut = { ...own, ...over, cuts: cuts.map((c, i) => ({ id: `r${i}`, kind: "recess", face: "left", fromMm: 2500, toMm: 3600, bottomMm: 600, topMm: 2000, depthMm: 90, ...c })) } as unknown as BimElement;
    if (!own) throw new Error("no wall");
    const engine = new LintEngine();
    engine.build({ ...m.head, elements: { ...m.head.elements, wall: cuts.length ? cut : ({ ...own, ...over } as BimElement) } });
    return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["clash-hard"] }).map((f) => f.message);
  };
  return { pipe, box, hard };
}
type Put = (w: ReturnType<typeof wall>) => void;
const behind: Recess = { face: "right", depthMm: 60 };

describe("a stud wall with a recess", () => {
  it.each<[string, Recess, Put]>([
    ["a riser half out through the back of a recess in the other face", behind, (w) => w.pipe([3000, 0, 300], [3000, 0, 2500])],
    ["a device box out through the back of one in the other face", behind, (w) => w.box([76, 89, 100], 3000, "face", 1200)],
    ["a riser half over its side", {}, (w) => w.pipe([2500, 0, 300], [2500, 0, 2500])],
    ["a riser half over its other side", {}, (w) => w.pipe([3600, 0, 700], [3600, 0, 1900])],
    ["a level pipe half over its top", {}, (w) => w.pipe([2600, 0, 2000], [3500, 0, 2000])],
    ["a level pipe half under its bottom", {}, (w) => w.pipe([1500, 0, 600], [4500, 0, 600])],
    ["a falling pipe that leaves by its top on the way", {}, (w) => w.pipe([1000, 0, 2040], [5000, 0, 1960])],
    ["a box half over its side", {}, (w) => w.box([200, 50, 200], 2500, 0, 900)],
    ["a box half over its top", {}, (w) => w.box([200, 50, 200], 3000, 0, 1900)],
    ["a cross with one arm over its top", {}, (w) => w.box([200, 50, 50], 3000, 0, 1915, [{ kind: "box", center: [0, 0, 25], size: [50, 50, 200] }])],
    ["a pipe that comes in through the other face and out through its back", { depthMm: 60 }, (w) => w.pipe([3000, -400, 1200], [3000, 20, 1200])],
    ["the same in the other face", behind, (w) => w.pipe([3000, 400, 1200], [3000, -20, 1200])],
    ["a pipe that comes in through the other face, half over its side", { depthMm: 60 }, (w) => w.pipe([2500, -400, 1200], [2500, 20, 1200])],
    ["a pipe that comes in through its own face, half over its side", { depthMm: 60 }, (w) => w.pipe([2500, 400, 1200], [2500, -20, 1200])],
    ["a pipe that comes in through its own face, half over its top", { depthMm: 60 }, (w) => w.pipe([3000, 400, 2000], [3000, -20, 2000])],
    ["a box larger than it is", { fromMm: 2950, toMm: 3000, bottomMm: 900, topMm: 950 }, (w) => w.box([200, 50, 200], 2975, 0, 850)],
  ])("clashes with %s, which fits in the studs of a whole wall", (_, cut, put) => {
    const whole = wall([]), cutWall = wall([cut]);
    put(whole);
    put(cutWall);
    expect(whole.hard()).toEqual([]);
    expect(cutWall.hard()).toEqual([expect.stringMatching(/ passes .* into wall/)]);
  });

  it.each<[string, Recess, Put]>([
    ["a riser that comes down in it and goes on between the studs", {}, (w) => w.pipe([3000, 0, 1200], [3000, 0, 2700])],
    ["a level pipe through both its sides", {}, (w) => w.pipe([1500, 0, 1200], [4500, 0, 1200])],
    ["a box wholly in it", {}, (w) => w.box([200, 50, 200], 3000, 0, 900)],
    ["a riser beside it", {}, (w) => w.pipe([2450, 0, 300], [2450, 0, 2700])],
    ["a box beside it", {}, (w) => w.box([200, 50, 200], 2390, 0, 900)],
    ["a level pipe over it", {}, (w) => w.pipe([1500, 0, 2040], [4500, 0, 2040])],
    ["a falling pipe that is over it all along it", {}, (w) => w.pipe([300, 0, 2150], [5700, 0, 2050])],
    ["a falling pipe that goes past just off its corner", {}, (w) => w.pipe([300, 0, 2120], [5700, 0, 1960])],
    ["a leaning pipe that leaves by its top and only then passes its side", {}, (w) => w.pipe([3200, 0, 300], [3700, 0, 2700])],
    ["a riser that comes down in one in the other face", { face: "right" }, (w) => w.pipe([3000, -20, 1200], [3000, -20, 2700])],
    ["a riser behind it", { depthMm: 40 }, (w) => w.pipe([3000, 0, 300], [3000, 0, 2700])],
    ["a pipe that comes in through it and ends between the studs", { depthMm: 60 }, (w) => w.pipe([3000, 400, 1200], [3000, -20, 1200])],
    ["a pipe that comes in through it at an angle and only then passes its side", { depthMm: 60 }, (w) => w.pipe([3235, 400, 1200], [3591, -25, 1200])],
    ["a pipe that comes in through the face beside it", { depthMm: 60 }, (w) => w.pipe([2400, 400, 1200], [2400, -20, 1200])],
    ["a pipe that comes in through the other face and ends short of its back", { depthMm: 60 }, (w) => w.pipe([3000, -400, 1200], [3000, -16, 1200])],
    ["a riser in front of one in the other face", behind, (w) => w.pipe([3000, 20, 300], [3000, 20, 2700])],
  ])("leaves %s alone", (_, cut, put) => {
    const w = wall([cut]);
    put(w);
    expect(w.hard()).toEqual([]);
  });

  it("reads its height from the wall's foot where that slopes", () => {
    // The foot rises 400 over the wall, so 200 at the recess: it runs from 800 to 2200.
    const slope = { bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 20 * FT, baseMm: 400, topMm: 3000 }] };
    for (const [z, count] of [[800, 1], [1000, 0], [2000, 0], [2200, 1]] as const) {
      const w = wall([{}], slope);
      w.pipe([1500, 0, z], [4500, 0, z]);
      expect(w.hard()).toHaveLength(count);
    }
  });

  it("doesn't name a board that a recess has taken away", () => {
    const put: Put = (w) => w.box([600, 80, 800], 3050, 20.5, 800);
    const whole = wall([]), cutWall = wall([{ depthMm: 40 }]);
    put(whole);
    put(cutWall);
    expect(whole.hard()).toEqual([expect.stringMatching(/into gypsum board/)]);
    expect(cutWall.hard()).toEqual([expect.stringMatching(/ passes .* into wall/)]);
  });
});
