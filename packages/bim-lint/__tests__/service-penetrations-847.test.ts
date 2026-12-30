// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * #847 service penetrations:
 * - pipe/duct through solid wall (no opening/sleeve) -> clash-hard
 * - pipe/duct through door or window opening -> STILL clash-hard (filled voids)
 * - pipe/duct through explicit wall opening (open void) -> NO clash-hard, listed as penetration
 * - pipe/duct too large or offset outside wall opening -> clash-hard
 * - pipe through cast-in wall sleeve -> NO clash-hard, listed as penetration naming sleeve
 * - pipe too large or offset outside cast-in wall sleeve -> clash-hard
 * - vertical riser through solid floor slab (no hole/sleeve) -> reported as penetration (info), no clash-hard
 * - vertical riser through floor slab opening -> clear (no clash-hard, no penetration)
 * - vertical riser clipping floor slab opening rim -> clash-hard
 * - vertical riser through cast-in floor sleeve -> NO clash-hard, listed as penetration naming sleeve
 * - sloped pipe/duct through solid floor slab -> clash-hard; through floor slab opening -> clear
 */
import { OPENING_SHAPE_KEY, OPENING_SILL_KEY, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { config, engineFor, FT, IN, Model, SUPPLY } from "./fixtures";

const CW = { id: "sys-sp-cw", kind: "domestic_cold_water", name: "Cold water" } as const;
const PIPE_1 = { shape: "pipe", nominalMm: 1 * IN, material: "copper" } as const;
const PIPE_2 = { shape: "pipe", nominalMm: 2 * IN, material: "copper" } as const;
const PIPE_6 = { shape: "pipe", nominalMm: 6 * IN, material: "copper" } as const;

const basePart = {
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "test" },
} as const;

const circleSketch = (id: string, radius: number) => ({
  id,
  name: id,
  plane: "base",
  points: [{ id: `${id}_c`, u: 0, v: 0 }],
  entities: [{ kind: "circle", id: `${id}_loop`, center: `${id}_c`, radius }],
  constraints: [{ kind: "fix", point: `${id}_c`, u: 0, v: 0 }],
});

const sleeveTube = (outerMm: number, innerMm: number, lengthMm: number): PartTypeDefinition =>
  ({
    ...basePart,
    familyName: "Service sleeve",
    typeName: `${Math.round(outerMm)}x${Math.round(innerMm)}x${Math.round(lengthMm)}`,
    category: "generic",
    geometry: [],
    model: {
      id: "sleeve-tube",
      referencePlanes: [],
      planDisplay: "model",
      types: [],
      sketches: [circleSketch("outer", outerMm / 2), circleSketch("inner", innerMm / 2)],
      features: [
        { kind: "extrude", id: "stock", name: "Stock", operation: "join", sketch: "outer", start: -lengthMm / 2, end: lengthMm / 2 },
        { kind: "extrude", id: "cut", name: "Cut", operation: "cut", sketch: "inner", start: -lengthMm / 2 - 1, end: lengthMm / 2 + 1 },
      ],
    },
  }) as unknown as PartTypeDefinition;

const ring = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

function buildRoom(setup: (m: Model) => void): ModelState {
  return withUpgradePolicy(() => true, () => {
    const m = new Model();
    m.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 12 * FT });
    m.ok({
      type: "create_element",
      elementId: "w-south",
      kind: "wall",
      levelId: "lvl-1",
      size: { thicknessMm: 8 * IN, heightMm: 12 * FT },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 30 * FT, y: 0 } },
    });
    m.ok({
      type: "create_hosted",
      elementId: "d-1",
      kind: "opening",
      openingType: "door",
      mark: "D1",
      hostId: "w-south",
      s: 20 * FT,
      side: 1,
      size: { widthMm: 3 * FT, heightMm: 7 * FT },
    });
    m.ok({
      type: "create_hosted",
      elementId: "win-1",
      kind: "opening",
      openingType: "window",
      mark: "W1",
      hostId: "w-south",
      s: 26 * FT,
      side: 1,
      size: { widthMm: 3 * FT, heightMm: 4 * FT },
      values: { [OPENING_SILL_KEY]: 3 * FT },
    });
    setup(m);
    return m.head;
  });
}

function findingsFor(model: ModelState, prefix: string) {
  return engineFor(model)
    .check({ config: config({ ruleset: "coordination" }) })
    .filter((f) => f.elementIds.some((id) => id.startsWith(prefix)))
    .map((f) => ({ rule: f.rule, severity: f.severity, elementIds: f.elementIds, message: f.message, hint: f.fix?.hint ?? "" }));
}

describe("#847 service penetrations (walls, doors/windows, sleeves, and floor slabs)", () => {
  it("flags a pipe through a solid wall with no opening or sleeve as clash-hard", () => {
    const model = buildRoom((m) => {
      m.ok({
        type: "route_run",
        idPrefix: "solid-pipe",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_1,
        elevationMm: 4 * FT,
        system: CW,
        points: [{ x: 10 * FT, y: -3 * FT }, { x: 10 * FT, y: 3 * FT }],
      });
    });
    const got = findingsFor(model, "solid-pipe");
    expect(got.filter((f) => f.rule === "clash-hard")).toHaveLength(1);
    expect(got[0]!.hint).toMatch(/wallOpening|penetration/);
    expect(got.filter((f) => f.rule === "penetration")).toEqual([]);
  });

  it("keeps a pipe through a door or window opening as clash-hard (filled voids are never pass-throughs)", () => {
    const model = buildRoom((m) => {
      m.ok({
        type: "route_run",
        idPrefix: "door-pipe",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_1,
        elevationMm: 3 * FT,
        system: CW,
        points: [{ x: 20 * FT, y: -3 * FT }, { x: 20 * FT, y: 3 * FT }],
      });
      m.ok({
        type: "route_run",
        idPrefix: "win-pipe",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_1,
        elevationMm: 5 * FT,
        system: CW,
        points: [{ x: 26 * FT, y: -3 * FT }, { x: 26 * FT, y: 3 * FT }],
      });
    });
    for (const prefix of ["door-pipe", "win-pipe"]) {
      const got = findingsFor(model, prefix);
      expect(got.filter((f) => f.rule === "clash-hard")).toHaveLength(1);
      expect(got.filter((f) => f.rule === "penetration")).toEqual([]);
    }
  });

  it("clears clash-hard for a pipe passing cleanly through an explicit round wall opening, and flags oversized or offset crossings", () => {
    const model = buildRoom((m) => {
      m.ok({
        type: "create_hosted",
        elementId: "sl-open",
        kind: "opening",
        openingType: "opening",
        mark: "SL-1",
        hostId: "w-south",
        s: 5 * FT,
        side: 1,
        size: { widthMm: 4 * IN, heightMm: 4 * IN },
        values: { [OPENING_SHAPE_KEY]: "round", [OPENING_SILL_KEY]: 4 * FT - 2 * IN },
      });
      m.ok({
        type: "create_hosted",
        elementId: "sl-small",
        kind: "opening",
        openingType: "opening",
        mark: "SL-2",
        hostId: "w-south",
        s: 12 * FT,
        side: 1,
        size: { widthMm: 4 * IN, heightMm: 4 * IN },
        values: { [OPENING_SHAPE_KEY]: "round", [OPENING_SILL_KEY]: 4 * FT - 2 * IN },
      });
      m.ok({
        type: "create_hosted",
        elementId: "sl-off",
        kind: "opening",
        openingType: "opening",
        mark: "SL-3",
        hostId: "w-south",
        s: 15 * FT,
        side: 1,
        size: { widthMm: 4 * IN, heightMm: 4 * IN },
        values: { [OPENING_SHAPE_KEY]: "round", [OPENING_SILL_KEY]: 4 * FT - 2 * IN },
      });
      // Fits inside SL-1 (1 in pipe inside 4 in round bore)
      m.ok({
        type: "route_run",
        idPrefix: "fit-pipe",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_1,
        elevationMm: 4 * FT,
        system: CW,
        points: [{ x: 5 * FT, y: -3 * FT }, { x: 5 * FT, y: 3 * FT }],
      });
      // Too large for SL-2 (6 in pipe inside 4 in bore)
      m.ok({
        type: "route_run",
        idPrefix: "oversize-pipe",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_6,
        elevationMm: 4 * FT,
        system: CW,
        points: [{ x: 12 * FT, y: -3 * FT }, { x: 12 * FT, y: 3 * FT }],
      });
      // Offset outside SL-3 by 2 in.
      m.ok({
        type: "route_run",
        idPrefix: "offset-pipe",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_1,
        elevationMm: 4 * FT,
        system: CW,
        points: [{ x: 15 * FT + 2 * IN, y: -3 * FT }, { x: 15 * FT + 2 * IN, y: 3 * FT }],
      });
    });

    const fit = findingsFor(model, "fit-pipe");
    expect(fit.filter((f) => f.rule === "clash-hard")).toEqual([]);
    expect(fit.filter((f) => f.rule === "penetration")).toHaveLength(1);
    expect(fit.find((f) => f.rule === "penetration")!.message).toMatch(/at opening SL-1/);

    const oversize = findingsFor(model, "oversize-pipe");
    expect(oversize.filter((f) => f.rule === "clash-hard")).toHaveLength(1);
    expect(oversize[0]!.message).toMatch(/too small/);

    const offset = findingsFor(model, "offset-pipe");
    expect(offset.filter((f) => f.rule === "clash-hard")).toHaveLength(1);
    expect(offset[0]!.message).toMatch(/off-centre/);
  });

  it("clears clash-hard for a pipe in a cast-in wall sleeve and flags one exceeding the sleeve bore", () => {
    const model = buildRoom((m) => {
      m.ok({
        type: "place_part",
        partId: "wall-sl",
        typeId: "wall-sl-type",
        levelId: "lvl-1",
        mark: "WSL-1",
        position: { x: 6 * FT, y: 0 },
        offsetMm: 4 * FT,
        mount: "on_side",
        rotationDeg: 90,
        partType: sleeveTube(5 * IN, 4.5 * IN, 10 * IN),
      } as Command);
      m.ok({ type: "set_cast_in", partIds: ["wall-sl"], hostId: "w-south" } as Command);
      m.ok({
        type: "route_run",
        idPrefix: "sleeved-pipe",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_2,
        elevationMm: 4 * FT,
        system: CW,
        points: [{ x: 6 * FT, y: -3 * FT }, { x: 6 * FT, y: 3 * FT }],
      });
    });

    const fit = findingsFor(model, "sleeved-pipe");
    expect(fit.filter((f) => f.rule === "clash-hard")).toEqual([]);
    expect(fit.filter((f) => f.rule === "penetration")).toHaveLength(1);
    expect(fit[0]!.message).toMatch(/at .*WSL-1/);

    // Oversized pipe through the same 4.5 in bore still clashes hard with wall & sleeve
    const oversizeModel = buildRoom((m) => {
      m.ok({
        type: "place_part",
        partId: "wall-sl",
        typeId: "wall-sl-type",
        levelId: "lvl-1",
        mark: "WSL-1",
        position: { x: 6 * FT, y: 0 },
        offsetMm: 4 * FT,
        mount: "on_side",
        rotationDeg: 90,
        partType: sleeveTube(5 * IN, 4.5 * IN, 10 * IN),
      } as Command);
      m.ok({ type: "set_cast_in", partIds: ["wall-sl"], hostId: "w-south" } as Command);
      m.ok({
        type: "route_run",
        idPrefix: "big-sleeved",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_6,
        elevationMm: 4 * FT,
        system: CW,
        points: [{ x: 6 * FT, y: -3 * FT }, { x: 6 * FT, y: 3 * FT }],
      });
    });
    expect(findingsFor(oversizeModel, "big-sleeved").filter((f) => f.rule === "clash-hard").length).toBeGreaterThanOrEqual(1);
  });

  it("reports a vertical riser through a solid floor slab, clears one through a slab hole, and names a cast-in floor sleeve", () => {
    const model = buildRoom((m) => {
      m.ok({
        type: "create_element",
        elementId: "slab-l2",
        kind: "slab",
        levelId: "lvl-2",
        size: { thicknessMm: 8 * IN },
        placement: {
          kind: "area",
          outline: ring(0, 0, 30 * FT, 20 * FT),
          holes: [ring(15 * FT - 3 * IN, 10 * FT - 3 * IN, 15 * FT + 3 * IN, 10 * FT + 3 * IN)],
        },
      });
      // Cast-in floor sleeve at (22 ft, 10 ft), centered on the 8 in. slab hanging below 12 ft (11'4" .. 12'0")
      m.ok({
        type: "place_part",
        partId: "floor-sl",
        typeId: "floor-sl-type",
        levelId: "lvl-2",
        mark: "FSL-1",
        position: { x: 22 * FT, y: 10 * FT },
        offsetMm: -4 * IN,
        partType: sleeveTube(5 * IN, 4.5 * IN, 10 * IN),
      } as Command);
      m.ok({ type: "set_cast_in", partIds: ["floor-sl"], hostId: "slab-l2" } as Command);

      // 1. Uncoordinated riser through solid slab at (5 ft, 10 ft)
      m.ok({
        type: "route_run",
        idPrefix: "riser-solid",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_1,
        elevationMm: 4 * FT,
        system: CW,
        points: [{ x: 5 * FT, y: 10 * FT, elevationMm: 4 * FT }, { x: 5 * FT, y: 10 * FT, elevationMm: 16 * FT }],
      });
      // 2. Riser cleanly through the 6 in x 6 in floor opening at (15 ft, 10 ft)
      m.ok({
        type: "route_run",
        idPrefix: "riser-hole",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_1,
        elevationMm: 4 * FT,
        system: CW,
        points: [{ x: 15 * FT, y: 10 * FT, elevationMm: 4 * FT }, { x: 15 * FT, y: 10 * FT, elevationMm: 16 * FT }],
      });
      // 3. Riser through cast-in floor sleeve FSL-1 at (22 ft, 10 ft)
      m.ok({
        type: "route_run",
        idPrefix: "riser-sleeved",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_2,
        elevationMm: 4 * FT,
        system: CW,
        points: [{ x: 22 * FT, y: 10 * FT, elevationMm: 4 * FT }, { x: 22 * FT, y: 10 * FT, elevationMm: 16 * FT }],
      });
    });

    const solid = findingsFor(model, "riser-solid");
    expect(solid.filter((f) => f.rule === "clash-hard")).toEqual([]);
    expect(solid.filter((f) => f.rule === "penetration")).toHaveLength(1);
    expect(solid[0]!.message).toMatch(/passes through floor/);
    expect(solid[0]!.hint).toMatch(/building\.penetration|floorOpening/);

    const holed = findingsFor(model, "riser-hole");
    expect(holed.filter((f) => f.rule === "clash-hard" || f.rule === "penetration")).toEqual([]);

    const sleeved = findingsFor(model, "riser-sleeved");
    expect(sleeved.filter((f) => f.rule === "clash-hard")).toEqual([]);
    expect(sleeved.filter((f) => f.rule === "penetration")).toHaveLength(1);
    expect(sleeved[0]!.message).toMatch(/passes through floor .* at .*FSL-1/);
    expect(sleeved[0]!.hint).toMatch(/seal .* in .*FSL-1/);
  });

  it("reports a sloped duct through a solid floor slab as clash-hard and clears it when a floor opening encloses it", () => {
    const model = buildRoom((m) => {
      m.ok({
        type: "create_element",
        elementId: "slab-l2",
        kind: "slab",
        levelId: "lvl-2",
        size: { thicknessMm: 8 * IN },
        placement: {
          kind: "area",
          outline: ring(0, 0, 30 * FT, 20 * FT),
          holes: [ring(18 * FT, 8 * FT, 22 * FT, 12 * FT)],
        },
      });
      // 45-degree sloped duct piercing solid slab around (8 ft, 10 ft)
      m.ok({
        type: "route_run",
        idPrefix: "sloped-solid",
        levelId: "lvl-1",
        domain: "duct",
        size: { shape: "round", diameter: 6 * IN },
        elevationMm: 10 * FT,
        riseStyle: "vertices",
        system: SUPPLY,
        points: [{ x: 6 * FT, y: 10 * FT, elevationMm: 10 * FT }, { x: 10 * FT, y: 10 * FT, elevationMm: 14 * FT }],
      });
      // Same 45-degree sloped duct passing cleanly through the 4 ft x 4 ft slab opening centered at (20 ft, 10 ft)
      m.ok({
        type: "route_run",
        idPrefix: "sloped-open",
        levelId: "lvl-1",
        domain: "duct",
        size: { shape: "round", diameter: 6 * IN },
        elevationMm: 10 * FT,
        riseStyle: "vertices",
        system: SUPPLY,
        points: [{ x: 18 * FT, y: 10 * FT, elevationMm: 10 * FT }, { x: 22 * FT, y: 10 * FT, elevationMm: 14 * FT }],
      });
    });

    expect(findingsFor(model, "sloped-solid").filter((f) => f.rule === "clash-hard")).toHaveLength(1);
    expect(findingsFor(model, "sloped-open").filter((f) => f.rule === "clash-hard" || f.rule === "penetration")).toEqual([]);
  });
});
