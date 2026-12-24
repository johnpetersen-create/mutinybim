// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * `clash-hard` and `clash-soft` between a wall that states its layers and what
 * stands in its studs. A riser, a pipe along the wall or a device box between
 * the studs is no clash. One that stands out of them says how far and into
 * which layer. What crosses the wall, and every wall that states no studs,
 * reads as before.
 */
import type { ModelState, WallBodyPoint } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../src";

const IN = 25.4, FT = 304.8;
const GYP = 5 / 8, PLY = 1 / 2;
type Layer = readonly [materialId: string, inches: number, extra?: { readonly function?: string; readonly studSpace?: boolean }];
const STUDS_2X4: Layer = ["project.stud", 3.5, { function: "structure", studSpace: true }];
const BOTH_SIDES: readonly Layer[] = [["project.gyp", GYP], STUDS_2X4, ["project.gyp", GYP]];
const MATERIALS = [["project.gyp", "gypsum board", "finish"], ["project.stud", "stud layer", "wood"], ["project.framing", "wood studs at 16 in.", "framing"], ["project.ply", "sheathing", "framing"], ["project.brick", "face brick", "masonry"], ["project.cmu", "concrete block", "masonry"]] as const;

interface Setup {
  readonly layers?: readonly Layer[];
  readonly side?: "left" | "right";
  readonly profile?: readonly WallBodyPoint[];
  /** Turns the whole test about the wall's start, degrees. */
  readonly turn?: number;
  /** The wall's own thickness, mm. Absent: its layers' total. */
  readonly thicknessMm?: number;
}

/** A 20 ft wall along x from the origin, centred on y = 0, and what the tests put in it. */
function wall({ layers = BOTH_SIDES, side, profile, turn = 0, thicknessMm: stated }: Setup = {}) {
  const m = twoLevels("stud-space");
  const c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180);
  const at = (x: number, y: number) => ({ x: x * c - y * s, y: x * s + y * c });
  for (const [id, name, category] of MATERIALS) m.ok({ type: "save_catalog_entry", entry: { type: "material", id, name, category, color: "#cccccc" } });
  if (layers.length) m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.w", name: "W", layers: layers.map(([materialId, inches, extra]) => ({ materialId, thicknessMm: inches * IN, ...extra })) } });
  const thicknessMm = stated ?? Math.round((layers.length ? layers : BOTH_SIDES).reduce((t, [, inches]) => t + inches * IN, 0));
  const height = profile ? Math.max(...profile.map((p) => p.topMm - p.baseMm)) : 10 * FT;
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", values: { ...(layers.length ? { "material.layer_set": "project.w" } : {}), ...(side ? { "material.exterior_side": side } : {}) }, placement: { kind: "line", start: { x: 0, y: 0 }, end: at(20 * FT, 0) }, size: { thicknessMm, heightMm: height } });
  const pipe = (id: string, points: readonly (readonly [x: number, y: number, z: number])[], inches = 1) =>
    m.ok({ type: "route_run", idPrefix: id, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: inches * IN, material: "copper" }, elevationMm: (points[0]?.[2] ?? 0) * FT, system: { id: `sys-${id}`, kind: "domestic_cold_water", name: "Cold water" }, points: points.map(([x, y, z]) => ({ ...at(x * FT, y * IN), elevationMm: z * FT })) });
  /** A box `depthIn` deep on the wall's left face, its plate on the face. `pocketIn`: the width and depth of the pocket its type declares, as high as the box. */
  const device = (depthIn: number, host: "left" | "none" = "left", heightIn = 4, pocketIn?: readonly [width: number, depth: number]) => {
    const depth = depthIn * IN;
    m.ok({
      type: "place_part", partId: "box", typeId: "box-type", levelId: "L1", mark: "BOX", position: at(10 * FT, thicknessMm / 2), offsetMm: 4 * FT,
      partType: { familyName: "Box", typeName: "Box", category: "electrical_device", hosting: "wall_face", typeParams: (pocketIn ? ["width", "height", "depth"] : []).map((name) => ({ name: `wall_recess_${name}`, label: name, kind: "length" as const, unit: "mm" as const })), typeValues: pocketIn ? { wall_recess_width: pocketIn[0] * IN, wall_recess_height: heightIn * IN, wall_recess_depth: pocketIn[1] * IN } : {}, instanceParams: [], connectors: [], tagFields: ["mark"], geometry: [{ kind: "box", center: [0, -depth / 2, 0], size: [3 * IN, depth, heightIn * IN] }, { kind: "box", center: [0, 2, 0], size: [4 * IN, 4, 5 * IN] }], symbol: [{ kind: "rect", center: [0, 0], size: [76, 76] }], source: { kind: "script" } },
      ...(host === "left" ? { host: { kind: "wall_face", elementId: "wall", stationMm: 10 * FT, side: 1, faceOffsetMm: 0 } } : { rotationDeg: 0 }),
    });
  };
  const found = (rules = ["clash-hard", "clash-soft"]) => {
    const w = m.head.elements["wall"];
    if (w?.kind !== "wall") throw new Error("Missing wall");
    const model: ModelState = profile ? { ...m.head, elements: { ...m.head.elements, wall: { ...w, bodyProfile: profile } } } : m.head;
    const engine = new LintEngine();
    engine.build(model);
    return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: rules }).filter((f) => f.elementIds.some((id) => id === "wall")).map((f) => `${f.rule} ${f.severity}: ${f.message} | ${f.fix?.hint ?? ""}`);
  };
  return { m, pipe, device, found };
}

const SOLID = /^clash-hard error: .* passes .* into wall/;
const NOT_FIT = /^clash-hard error: .* doesn't fit in the studs of wall/;

describe("a pipe in a stud wall", () => {
  it.each([0, 22.5, 45, 90])("is no clash up or along the studs of a wall turned %d degrees", (turn) => {
    const w = wall({ turn });
    w.pipe("riser", [[5, 0, 1], [5, 0, 8]]);
    w.pipe("along", [[7, 0.5, 3], [12, 0.5, 3]]);
    expect(w.found()).toEqual([]);
  });

  it("may leave by the wall's top and base", () => {
    const w = wall();
    w.pipe("riser", [[5, 0, -2], [5, 0, 13]]);
    expect(w.found()).toEqual([]);
  });

  it("is an error that says how far it stands into which layer when it doesn't fit", () => {
    const off = wall();
    off.pipe("riser", [[5, 1.5, 1], [5, 1.5, 8]]);
    // 1 1/8 in. across, 1 1/2 in. off the middle of 3 1/2 in. studs.
    expect(off.found()).toEqual([expect.stringMatching(NOT_FIT)]);
    expect(off.found()[0]).toMatch(/stands 0\.31\d*" into gypsum board \| move it .* toward the middle of the studs/);
    const deep = wall();
    deep.pipe("along", [[5, 0, 3], [9, 0, 3]], 4);
    // 4 1/8 in. across: 5/16 in. past the studs each side.
    expect(deep.found()[0]).toMatch(/stands 0\.31\d*" into gypsum board \| it needs .* and the studs are .* deep/);
  });

  it("reads a turned pipe at its whole diameter", () => {
    const w = wall({ turn: 45 });
    w.pipe("along", [[5, 0, 3], [9, 0, 3]], 4);
    expect(w.found()[0]).toMatch(/stands 0\.3\d*" into gypsum board/);
  });

  it("stays the same error across the wall, out through a face, or out of a free end", () => {
    const paths = [[[5, -30, 3], [5, 30, 3]], [[5, 0, 3], [5, 30, 3]], [[5, 0, 3], [8, 36, 3]], [[15, 0, 3], [23, 0, 3]]] as const;
    for (const path of paths) {
      const layered = wall(), plain = wall({ layers: [] });
      layered.pipe("p", path);
      plain.pipe("p", path);
      expect(plain.found()).toEqual([expect.stringMatching(SOLID)]);
      expect(layered.found()).toEqual(plain.found());
    }
  });

  it("may turn into a wall that meets the end", () => {
    const w = wall();
    w.m.ok({ type: "create_element", kind: "wall", elementId: "next", levelId: "L1", values: { "material.layer_set": "project.w" }, placement: { kind: "line", start: { x: 20 * FT, y: 0 }, end: { x: 20 * FT, y: 10 * FT } }, size: { thicknessMm: 121, heightMm: 10 * FT } });
    w.pipe("p", [[15, 0, 3], [20, 0, 3]]);
    expect(w.found()).toEqual([]);
  });

  it("is the same error where it meets an opening", () => {
    const w = wall();
    w.m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "wall", s: 10 * FT, side: 1, size: { widthMm: 914, heightMm: 2134 } });
    w.pipe("p", [[8, 0, 3], [12, 0, 3]]);
    expect(w.found()).toEqual([expect.stringMatching(SOLID)]);
  });

  it("runs past an opening that a demolished door leaves once it is gone", () => {
    const gone = (demolished: boolean) => {
      const w = wall();
      w.m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "wall", s: 10 * FT, side: 1, size: { widthMm: 914, heightMm: 2134 } });
      w.pipe("p", [[8, 0, 3], [12, 0, 3]]);
      const had = (kinds: readonly string[]) => Object.values(w.m.head.elements).flatMap((e) => (kinds.includes(e.kind) ? [e.id] : []));
      w.m.ok({ type: "set_element_phases", ids: had(["wall", "opening"]), phaseCreated: "phase-existing" });
      if (demolished) w.m.ok({ type: "set_element_phases", ids: ["d"], phaseDemolished: "phase-new" });
      w.m.ok({ type: "set_element_phases", ids: had(["run_segment"]), phaseCreated: "phase-new" });
      return w.found();
    };
    expect(gone(false)).toEqual([expect.stringMatching(SOLID)]);
    expect(gone(true)).toEqual([]);
  });

  it("follows a sloped and a stepped top", () => {
    const sloped: readonly WallBodyPoint[] = [{ atMm: 0, baseMm: 0, topMm: 8 * FT }, { atMm: 20 * FT, baseMm: 0, topMm: 14 * FT }];
    const stepped: readonly WallBodyPoint[] = [{ atMm: 0, baseMm: 0, topMm: 8 * FT }, { atMm: 10 * FT, baseMm: 0, topMm: 8 * FT }, { atMm: 10 * FT, baseMm: 0, topMm: 12 * FT }, { atMm: 20 * FT, baseMm: 0, topMm: 12 * FT }];
    for (const profile of [sloped, stepped]) {
      const inside = wall({ profile });
      inside.pipe("riser", [[5, 0, 1], [5, 0, 13]]);
      inside.pipe("along", [[3, 0, 4], [18, 0, 4]]);
      expect(inside.found()).toEqual([]);
      const over = wall({ profile });
      over.pipe("along", [[3, 0, 9], [18, 0, 9]]);
      expect(over.found()).toEqual([expect.stringMatching(SOLID)]);
      const off = wall({ profile });
      off.pipe("along", [[3, 1.5, 4], [18, 1.5, 4]]);
      expect(off.found()).toEqual([expect.stringMatching(NOT_FIT)]);
    }
  });
});

describe("what counts as stud space", () => {
  const riser = (setup: Setup, y = 0) => {
    const w = wall(setup);
    w.pipe("riser", [[5, y, 1], [5, y, 8]]);
    return w.found();
  };
  const between = (layer: Layer): readonly Layer[] => [["project.gyp", GYP], layer, ["project.gyp", GYP]];

  it.each<[string, Setup]>([
    ["no layer set", { layers: [] }],
    ["a layer of function structure alone", { layers: between(["project.stud", 3.5, { function: "structure" }]) }],
    ["block", { layers: between(["project.cmu", 7.625, { function: "structure" }]) }],
    ["framing said to be solid", { layers: between(["project.framing", 3.5, { studSpace: false }]) }],
    ["a side that isn't stated", { layers: [["project.brick", 3.625], STUDS_2X4, ["project.gyp", GYP]] }],
  ])("leaves %s solid", (_, setup) => {
    expect(riser(setup)).toEqual([expect.stringMatching(SOLID)]);
  });

  it("reads a material of category framing, but not a sheet of it", () => {
    expect(riser({ layers: between(["project.framing", 3.5]) })).toEqual([]);
    const sheathed: readonly Layer[] = [["project.ply", PLY], ["project.framing", 3.5], ["project.gyp", GYP]];
    // The studs run from 1 13/16 to -1 11/16 in. The pipe is 1/4 in. into the sheathing.
    expect(riser({ layers: sheathed, side: "left" }, 1.5)).toEqual([expect.stringMatching(/stands 0\.2\d*" into sheathing/)]);
  });

  it("finds the studs on the right side of brick, whichever way the wall was drawn", () => {
    const layers: readonly Layer[] = [["project.brick", 3.625], ["project.ply", PLY], STUDS_2X4, ["project.gyp", GYP]];
    // The studs' middle is 1 3/4 in. from the centre line, away from the brick.
    expect(riser({ layers, side: "left" }, -1.75)).toEqual([]);
    expect(riser({ layers, side: "right" }, 1.75)).toEqual([]);
    expect(riser({ layers, side: "left" }, 2.5)).toEqual([expect.stringMatching(SOLID)]);
    expect(riser({ layers, side: "right" }, -2.5)).toEqual([expect.stringMatching(SOLID)]);
  });
});

describe("layers that don't add up to the wall's own thickness", () => {
  const riser = (setup: Setup, yMm: number) => {
    const w = wall(setup);
    w.pipe("riser", [[5, yMm / IN, 1], [5, yMm / IN, 8]]);
    return w.found();
  };
  const studs = (mm: number): Layer => ["project.stud", mm / IN, { studSpace: true }];

  it("keep the stud space within the wall's faces", () => {
    // 100 mm of studs in a 90 mm wall. The pipe is 28.575 mm across.
    const thin: Setup = { layers: [studs(100)], thicknessMm: 90 };
    expect(riser(thin, 0)).toEqual([]);
    for (const side of [1, -1]) expect(riser(thin, side * 34)).toEqual([expect.stringMatching(/doesn't fit in the studs of wall Wall: it stands 0\.129" out of the wall's face/)]);
  });

  it("do so at the far face of a wall that states its side", () => {
    // 15 mm of board and 90 mm of studs in a 96 mm wall: the studs would end 9 mm past the face away from the board.
    const thin = (side: "left" | "right"): Setup => ({ layers: [["project.gyp", 15 / IN], studs(90)], side, thicknessMm: 96 });
    for (const [side, away] of [["left", -1], ["right", 1]] as const) {
      expect(riser(thin(side), away * 8)).toEqual([]);
      expect(riser(thin(side), away * 38)).toEqual([expect.stringMatching(/it stands 0\.169" out of the wall's face/)]);
    }
  });

  it("leave the wall solid when the studs would lie wholly outside it", () => {
    const outside: Setup = { layers: [["project.brick", 96 / IN], studs(8)], side: "left", thicknessMm: 96 };
    expect(riser(outside, 0)).toEqual([expect.stringMatching(SOLID)]);
  });
});

describe("the hint for a pipe beside the studs' centre", () => {
  it("points to the middle of the studs, not of the wall", () => {
    const layers: readonly Layer[] = [["project.brick", 3.625], ["project.ply", PLY], STUDS_2X4, ["project.gyp", GYP]];
    const w = wall({ layers, side: "left" });
    // The wall's middle is on the brick side of the studs. This pipe is on that side of them already.
    w.pipe("riser", [[5, -0.2, 1], [5, -0.2, 8]]);
    expect(w.found()).toEqual([expect.stringMatching(/stands .* into sheathing \| move it .* toward the middle of the studs$/)]);
  });
});

describe("a device box in a stud wall", () => {
  it("is no clash with the wall it is mounted on while it stays in the studs", () => {
    const w = wall();
    w.device(3);
    expect(w.found()).toEqual([]);
  });

  it("is an error when it reaches the far board", () => {
    const w = wall();
    w.device(4.5);
    expect(w.found()).toEqual([expect.stringMatching(NOT_FIT)]);
    // 5/8 in. of its own board and 3 1/2 in. of studs.
    expect(w.found()[0]).toMatch(/stands 0\.3\d*" into gypsum board \| it needs/);
  });

  it("stays the same error in a plain wall, in block, and through brick", () => {
    for (const setup of [{ layers: [] }, { layers: [["project.gyp", GYP], ["project.cmu", 3.625], ["project.gyp", GYP]] }, { layers: [["project.brick", 3.625], STUDS_2X4, ["project.gyp", GYP]], side: "left" }] satisfies Setup[]) {
      const w = wall(setup);
      w.device(3);
      expect(w.found()).toEqual([expect.stringMatching(SOLID)]);
    }
  });

  it("isn't let through a board it isn't mounted on", () => {
    const w = wall();
    w.device(3, "none");
    expect(w.found()).toEqual([expect.stringMatching(/^clash-hard error: BOX/)]);
  });

  it("may stand past the pocket its type declares while it stays in the studs", () => {
    const w = wall();
    w.device(3, "left", 4, [3, 2]);
    expect(w.found()).toEqual([]);
    const far = wall();
    far.device(4.5, "left", 4, [3, 2]);
    expect(far.found()).toEqual([expect.stringMatching(NOT_FIT)]);
  });

  it("says how far it stands past its pocket in block, in brick and in a plain wall", () => {
    for (const setup of [{ layers: [] }, { layers: [["project.gyp", GYP], ["project.cmu", 3.625], ["project.gyp", GYP]] }, { layers: [["project.brick", 3.625], STUDS_2X4, ["project.gyp", GYP]], side: "left" }] satisfies Setup[]) {
      const w = wall(setup);
      w.device(3, "left", 4, [3, 2.5]);
      expect(w.found()).toEqual([expect.stringMatching(/^clash-hard error: BOX stands 0\.5" past its .* pocket in wall/)]);
    }
  });

  it("still reports a pocket that meets an opening, though the box itself is in the studs", () => {
    const w = wall();
    w.m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", mark: "D1", hostId: "wall", s: 11.75 * FT, side: 1, size: { widthMm: 3 * FT, heightMm: 7 * FT } });
    w.device(3, "left", 4, [8, 2]);
    expect(w.found()).toEqual([expect.stringMatching(SOLID)]);
  });
});
