// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * An opening in a roof, in the energy model. What fills it decides:
 * - A part that states an SHGC is glass, and one that states only a U-value is
 *   opaque: a sub-surface of the roof, as a wall's window or door is.
 * - Nothing in it: roof and a warning, as an empty wall opening is wall.
 * - Anything else (a duct, a curb with no values): roof, as before, and one
 *   notice that says so.
 *
 * Each case reads the roof surface, the quick estimate, the envelope table and
 * the EnergyPlus export together, so none of them can disagree. With an
 * EnergyPlus binary (`MUTINYBIM_ENERGYPLUS_BIN`) the export is also run.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { extractModelAnalyticalBoundaries, type AnalyticalSurface, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import * as uncoveredPlan from "../../bim-kernel/src/spaces/uncovered-plan";
import { compileModelToEpJson, evaluateAnalyticalDesignDaySpaces, extractThermalEnvelopeAndAssumptions, validateEpJsonDocument } from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
});

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const ROOM = rect(0, 0, 10_000, 10_000);
/** The roof's underside and top, mm. */
const UNDER = 2743, TOP = UNDER + 200;
/** A 2 x 2 m opening off the room's middle. */
const HOLE = rect(1000, 1000, 3000, 3000);
const GLASS = { shgc: 0.4, u_value: 2.5 };
const INSULATED = { u_value: 0.8 };

interface Over { readonly rooms?: readonly (readonly Vec2[])[]; readonly kind?: "roof" | "slab"; readonly values?: Readonly<Record<string, unknown>> }

/** Rooms with walls round them and one roof, R-7, with these openings. */
function building(holes: readonly (readonly Vec2[])[], more: (m: Log) => void = () => {}, { rooms = [ROOM], kind = "roof", values = {} }: Over = {}): ModelState {
  const m = twoLevels("roof-opening-energy");
  rooms.forEach((outline, r) => {
    outline.forEach((start, i) => m.ok({
      type: "create_element", kind: "wall", elementId: `w${r}-${i}`, levelId: "L1",
      placement: { kind: "line", start, end: outline[(i + 1) % outline.length]! }, size: { thicknessMm: 200, heightMm: 2500 },
    }));
    m.ok({ type: "create_space", spaces: [{ spaceId: `room${r}`, levelId: "L1", outline: [...outline], number: `10${r + 1}`, name: "Studio" }] });
  });
  const xs = rooms.flat().map((p) => p.x);
  const placement = { kind: "area", outline: rect(Math.min(...xs), 0, Math.max(...xs), 10_000), holes: holes.map((h) => [...h]) };
  if (kind === "slab") m.ok({ type: "create_level", levelId: "T", name: "Level 1 top", elevationMm: TOP });
  m.ok(kind === "roof"
    ? { type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L1", size: { thicknessMm: 200 }, placement, values: { "architecture.base_offset_mm": UNDER, "thermal.r_value": 7, ...values } }
    : { type: "create_element", kind: "slab", elementId: "roof", levelId: "T", size: { thicknessMm: 200 }, placement, values: { "architecture.slab_function": "ROOF", "thermal.r_value": 7, ...values } });
  more(m);
  return m.head;
}

interface Box { readonly x: number; readonly y: number; readonly w: number; readonly d?: number; readonly from?: number; readonly to?: number; readonly values?: Readonly<Record<string, unknown>>; readonly own?: boolean; readonly rotationDeg?: number }

/** A box-shaped part by its plan middle, sides and heights; by default from 100 mm under the roof to 500 mm over it. */
const part = (id: string, { x, y, w, d = w, from = UNDER - 100, to = TOP + 500, values = {}, own = false, rotationDeg = 0 }: Box) => (m: Log): void => {
  const params = Object.keys(values).map((name) => ({ name, label: name, kind: "number" }));
  m.ok({
    type: "place_part", partId: id, typeId: `type-${id}`, levelId: "L1", position: { x, y }, offsetMm: from, rotationDeg, mark: id.toUpperCase(), values: own ? values : {},
    partType: {
      familyName: "Box", typeName: `Box ${id}`, category: "generic", typeParams: own ? [] : params, typeValues: own ? {} : values,
      instanceParams: own ? params : [], connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [w, d] }], tagFields: ["mark"],
      geometry: [{ kind: "box", center: [0, 0, (to - from) / 2], size: [w, d, to - from] }], source: { kind: "builtin", libraryVersion: "test" },
    },
  });
};
const riser = (id: string, x: number, y: number, widthMm: number, from = UNDER - 1000, to = TOP + 1000) => (m: Log): void => {
  m.ok({
    type: "route_run", idPrefix: id, levelId: "L1", domain: "duct", system: { id: `sys-${id}`, kind: "exhaust_air", name: "Exhaust" },
    size: { shape: "rect", width: widthMm, height: widthMm }, elevationMm: from, points: [{ x, y }, { x, y, elevationMm: to }],
  });
};
const all = (...steps: readonly ((m: Log) => void)[]) => (m: Log): void => steps.forEach((s) => s(m));

const round2 = (v: number) => Math.round(v * 100) / 100;

type Fenestration = Readonly<Record<`vertex_${1 | 2 | 3 | 4}_${"x" | "y" | "z"}_coordinate`, number | undefined>> & { readonly surface_type: string; readonly building_surface_name: string; readonly construction_name: string };

/** A written sub-surface's area from its own corners, m². */
function writtenAreaM2(f: Fenestration): number {
  const corners = ([1, 2, 3, 4] as const).flatMap((n) => {
    const x = f[`vertex_${n}_x_coordinate`], y = f[`vertex_${n}_y_coordinate`], z = f[`vertex_${n}_z_coordinate`];
    return x === undefined || y === undefined || z === undefined ? [] : [[x, y, z] as const];
  });
  const sum = [0, 0, 0];
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    sum[0]! += a[1] * b[2] - a[2] * b[1];
    sum[1]! += a[2] * b[0] - a[0] * b[2];
    sum[2]! += a[0] * b[1] - a[1] * b[0];
  });
  return Math.hypot(sum[0]!, sum[1]!, sum[2]!) / 2;
}

/** What the roof surfaces, the quick estimate, the envelope table and the export each make of it. */
function read(model: ModelState, spaceId = "room0") {
  const boundaries = extractModelAnalyticalBoundaries(model);
  const roofs = boundaries.spaces.filter((s) => s.spaceId === spaceId).flatMap((s) => s.surfaces).filter((s) => s.category === "roof");
  const subs = roofs.flatMap((s) => s.subSurfaces);
  const compiled = compileModelToEpJson(model);
  const checked = validateEpJsonDocument(compiled.epJson);
  expect([...checked.errors, ...checked.warnings].filter((i) => i.code.startsWith("polygon_"))).toEqual([]);
  const zone = compiled.spaceToZoneName.get(roofs[0]!.spaceId!)!;
  const surfaces = compiled.epJson["BuildingSurface:Detailed"] as Record<string, { surface_type: string; zone_name: string }>;
  const written = Object.values((compiled.epJson["FenestrationSurface:Detailed"] ?? {}) as Record<string, Fenestration>)
    .filter((f) => surfaces[f.building_surface_name]!.zone_name === zone);
  const estimate = evaluateAnalyticalDesignDaySpaces({ model, boundaries: compiled.boundaries, designConditions: compiled.designConditions, spaceToZoneName: compiled.spaceToZoneName })
    .spaces.find((s) => s.spaceId === spaceId)!;
  const envelope = extractThermalEnvelopeAndAssumptions(model);
  return {
    net: round2(roofs.reduce((sum, s) => sum + s.netAreaM2, 0)),
    subs: subs.map((s) => [s.elementId, s.openingType, s.role, round2(s.grossAreaM2)]).sort(),
    roofed: roofs.flatMap((s) => s.roofedOpenings ?? []).map((o) => [o.elementId, o.reason, round2(o.areaM2)]),
    written: written.map((f) => [f.surface_type, f.construction_name]).sort(),
    writtenGlassM2: round2(written.filter((f) => f.surface_type === "Window").reduce((sum, f) => sum + writtenAreaM2(f), 0)),
    notices: compiled.warnings.filter((w) => /counted as roof|counts as the roof/.test(w)),
    solar: estimate.components.glazingSolarW,
    glazingLoss: estimate.heatingComponents.glazingW,
    roofLoss: estimate.heatingComponents.envelopeW,
    table: envelope.assemblies.filter((a) => a.category === "Skylight" || a.category === "Exterior Door" || a.category === "Roof").map((a) => [a.category, a.assemblyName, round2(a.netAreaM2), round2(a.uValueSi)]).sort(),
    wwr: envelope.totals.overallWwrPct,
  };
}

describe("a roof opening in the energy model", () => {
  const plain = () => read(building([]));

  it("is glass when the part in it states an SHGC, on its type or its own", () => {
    const uncut = plain();
    for (const own of [false, true]) {
      const r = read(building([HOLE], part("sk", { x: 2000, y: 2000, w: 2100, values: GLASS, own })));
      expect(r).toMatchObject({ net: 96, subs: [["sk", "skylight", "fill", 4]], roofed: [], notices: [], wwr: 0 });
      expect(r.written).toEqual([["Window", "Const_Window_U2_5_S0_4"]]);
      expect(r.table).toEqual([["Roof", expect.any(String), 96, expect.any(Number)], ["Skylight", "Box sk", 4, 2.5]]);
      expect(r.solar).toBeGreaterThan(500);
      expect(r.glazingLoss).toBeGreaterThan(0);
      expect(r.roofLoss).toBeLessThan(uncut.roofLoss);
    }
  });

  it("is opaque when the part in it states only a U-value", () => {
    const r = read(building([HOLE], part("rh", { x: 2000, y: 2000, w: 2100, values: INSULATED })));
    expect(r).toMatchObject({ net: 96, subs: [["rh", "door", "fill", 4]], roofed: [], notices: [], solar: 0 });
    expect(r.written).toEqual([["Door", "Const_Door_R1_08"]]);
    expect(r.table).toEqual([["Exterior Door", "Box rh", 4, 0.8], ["Roof", expect.any(String), 96, expect.any(Number)]]);
  });

  it("stays the roof around it when what is in it states neither, and says so once", () => {
    const uncut = plain();
    const cases: readonly [string, (m: Log) => void][] = [["x", part("x", { x: 2000, y: 2000, w: 2100 })], ["d-s1", riser("d", 2000, 2000, 600)]];
    for (const [id, more] of cases) {
      const { roofed, notices, ...rest } = read(building([HOLE], more));
      const { roofed: _, notices: __, ...before } = uncut;
      expect(rest).toEqual(before);
      expect(roofed).toEqual([[id, "unstated", 4]]);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain("4 m² is counted as roof");
      expect(notices[0]!.includes("SHGC")).toBe(id === "x");
    }
  });

  it("stays roof when nothing is in it, as an empty hole in a wall is wall, and says so", () => {
    const { roofed, notices, ...rest } = read(building([HOLE]));
    const { roofed: _, notices: __, ...before } = plain();
    expect(rest).toEqual(before);
    expect(roofed).toEqual([["roof", "empty", 4]]);
    expect(notices).toEqual([expect.stringMatching(/^Roof roof has 4 m² of opening with nothing in it, .* counts as the roof around it/)]);
  });

  it("reads a roof slab the same way, also with the opening over the room's middle", () => {
    const middle = rect(4000, 4000, 6000, 6000);
    const uncut = read(building([], undefined, { kind: "slab" }));
    const r = read(building([middle], part("sk", { x: 5000, y: 5000, w: 2100, values: GLASS }), { kind: "slab" }));
    expect(r).toMatchObject({ net: 96, subs: [["sk", "skylight", "fill", 4]], notices: [] });
    expect(r.table[0]).toEqual([uncut.table[0]![0], uncut.table[0]![1], 96, uncut.table[0]![3]]);
    expect(read(building([middle], undefined, { kind: "slab" })).roofed).toEqual([["roof", "empty", 4]]);
  });

  it("leaves a floor slab's opening alone", () => {
    const r = read(building([HOLE], undefined, { kind: "slab", values: { "architecture.slab_function": "FLOOR" } }));
    expect(r).toMatchObject({ net: 100, subs: [], roofed: [] });
  });

  it("is written as four corners or fewer of the same area when it is round", () => {
    const circle = Array.from({ length: 24 }, (_, i) => ({ x: 3000 + 1000 * Math.cos((i * Math.PI) / 12), y: 3000 + 1000 * Math.sin((i * Math.PI) / 12) }));
    const model = building([circle], part("sk", { x: 3000, y: 3000, w: 2200, values: GLASS }));
    const areaM2 = round2(12 * Math.sin(Math.PI / 12));
    expect(read(model).subs).toEqual([["sk", "skylight", "fill", areaM2]]);
    expect(roofsOf(model)[0]!.subSurfaces[0]!.verticesMm).toHaveLength(4);
  });

  it("is shared by the two slopes it crosses, along each", () => {
    // A 6 in 12 gable with its ridge at y = 5000. The room's ends are gables, so both slopes are its top.
    const gable = { "architecture.roof_form": "gable", "architecture.slope_rise": 0.5, "architecture.slope_direction_deg": 90 };
    const pentagon = [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 5000 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }, { x: 0, y: 5000 }];
    const model = building([rect(4000, 4000, 6000, 6000)], part("sk", { x: 5000, y: 5000, w: 2100, from: UNDER, to: UNDER + 4000, values: GLASS }), { rooms: [pentagon], values: gable });
    const roofs = roofsOf(model);
    expect(roofs).toHaveLength(2);
    const slope = Math.sqrt(1.25);
    for (const s of roofs) {
      expect(s.subSurfaces.map((sub) => round2(sub.grossAreaM2))).toEqual([round2(2 * slope)]);
      expect(s.netAreaM2).toBeCloseTo((50 - 2) * slope, 3);
      for (const [x, y, z] of s.subSurfaces[0]!.verticesMm) {
        expect(z).toBeCloseTo(UNDER + Math.min(y, 10_000 - y) / 2, 1);
        expect(x).toBeGreaterThan(3999);
      }
    }
  });

  it("is shared by the two rooms it crosses, and by no room twice", () => {
    const rooms = [rect(0, 0, 5000, 10_000), rect(5000, 0, 10_000, 10_000)];
    const model = building([rect(4000, 4000, 7000, 6000)], part("sk", { x: 5500, y: 5000, w: 3100, d: 2100, values: GLASS }), { rooms });
    expect(read(model, "room0")).toMatchObject({ net: 48, subs: [["sk", "skylight", "fill", 2]] });
    expect(read(model, "room1")).toMatchObject({ net: 46, subs: [["sk", "skylight", "fill", 4]] });
  });

  it("isn't in a room it laps by a few millimetres, too narrow for EnergyPlus to take", () => {
    const rooms = [rect(0, 0, 5000, 10_000), rect(5000, 0, 10_000, 10_000)];
    const model = building([rect(4000, 4000, 5008, 6000)], part("sk", { x: 4504, y: 5000, w: 1108, d: 2100, values: GLASS }), { rooms });
    expect(read(model, "room0")).toMatchObject({ net: 48, subs: [["sk", "skylight", "fill", 2]] });
    expect(read(model, "room1")).toMatchObject({ net: 50, subs: [], roofed: [] });
  });

  describe("over a ceiling", () => {
    const ceiling = (holes: readonly (readonly Vec2[])[], outline: readonly Vec2[] = ROOM, more: Readonly<Record<string, unknown>> = {}, id = "act") => (m: Log): void => {
      m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: id, levelId: "L1", outline: [...outline], heightMm: 2400, holes: holes.map((h) => [...h]), ...more }] });
    };
    it("keeps a roof-function slab as the assembly above a suspended ceiling", () => {
      const model = building([], ceiling([]), { kind: "slab" });
      const space = extractModelAnalyticalBoundaries(model).spaces[0]!;
      expect(space.verticalBounds).toMatchObject({ hasRoofAbove: true, heightMm: 2400 });
      expect(space.surfaces.find(s => s.category === "roof")?.sourceElementId).toBe("roof");
    });

    it("keeps outdoor ceiling defaults consistent with the roof in the export, estimate and envelope", () => {
      const original = building([], ceiling([]));
      const elements = { ...original.elements };
      delete elements.roof;
      const model = { ...original, elements };
      const compiled = compileModelToEpJson(model);
      const { boundaries, designConditions, spaceToZoneName } = compiled;
      const top = boundaries.spaces[0]!.surfaces.find(s => s.category === "ceiling")!;
      expect(top.adjacency.kind).toBe("outside");
      expect(Object.values(compiled.epJson["BuildingSurface:Detailed"]!)).toContainEqual(expect.objectContaining({
        surface_type: "Roof", outside_boundary_condition: "Outdoors", construction_name: "Const_Roof_Default",
      }));
      const loss = (input: typeof boundaries) => evaluateAnalyticalDesignDaySpaces({
        model, boundaries: input, designConditions, spaceToZoneName,
      }).spaces[0]!.heatingComponents.envelopeW;
      const asRoof = boundaries.spaces.map(space => ({
        ...space, surfaces: space.surfaces.map(s => s.id === top.id ? { ...s, category: "roof" as const } : s),
      }));
      expect(loss(boundaries)).toBeCloseTo(loss({ ...boundaries, spaces: asRoof }), 5);
      expect(extractThermalEnvelopeAndAssumptions(model).assemblies).toContainEqual(expect.objectContaining({
        category: "Roof", netAreaM2: 100, uValueSi: expect.closeTo(1 / (5.1 + 0.17), 3),
      }));
    });

    const skylight = part("sk", { x: 2000, y: 2000, w: 2100, values: GLASS });

    /** The glass is this much everywhere: on the roof, in the export and the envelope table, and in the estimate, which has the sun and heat loss of an opening just this size with no cut under it. */
    function expectExposed(r: ReturnType<typeof read>, areaM2: number): void {
      const side = Math.sqrt(areaM2) * 1000;
      const alone = read(building([rect(1000, 1000, 1000 + side, 1000 + side)], all(part("sk", { x: 1000 + side / 2, y: 1000 + side / 2, w: side, values: GLASS }), ceiling([HOLE]))));
      expect(round2(r.subs.reduce((sum, s) => sum + (s[3] as number), 0))).toBe(areaM2);
      expect(r.net).toBe(round2(100 - areaM2));
      expect(r.writtenGlassM2).toBe(areaM2);
      expect(Math.abs(r.solar - alone.solar)).toBeLessThan(1);
      expect(Math.abs(r.glazingLoss - alone.glazingLoss)).toBeLessThan(1);
      expect(r.table).toContainEqual(["Skylight", "Box sk", areaM2, 2.5]);
    }

    it("is roof where the ceiling is whole, and open where the ceiling is cut to match", () => {
      const closed = read(building([HOLE], all(skylight, ceiling([]))));
      expect(closed).toMatchObject({ net: 100, subs: [], roofed: [["act", "ceiling", 4]], solar: 0, writtenGlassM2: 0 });
      expect(closed.notices).toEqual([expect.stringContaining("over ceiling act")]);
      const cut = read(building([HOLE], all(skylight, ceiling([HOLE]))));
      expect(cut).toMatchObject({ subs: [["sk", "skylight", "fill", 4]], roofed: [], notices: [] });
      expectExposed(cut, 4);
    });

    it("counts only what a small cut under the middle of a large skylight exposes", () => {
      const r = read(building([HOLE], all(skylight, ceiling([rect(1750, 1750, 2250, 2250)]))));
      expect(r).toMatchObject({ subs: [["sk", "skylight", "fill", 0.25]], roofed: [["act", "ceiling", 3.75]] });
      expect(r.notices).toEqual([expect.stringMatching(/^3\.75 m² of opening in roof is over ceiling act/)]);
      expectExposed(r, 0.25);
    });

    it("counts a cut that misses the opening's middle, a ceiling over part of the room, and two cuts", () => {
      const corner = read(building([HOLE], all(skylight, ceiling([rect(500, 500, 1500, 1500)]))));
      expect(corner.roofed).toEqual([["act", "ceiling", 3.75]]);
      expectExposed(corner, 0.25);
      const half = read(building([HOLE], all(skylight, ceiling([], rect(1500, 0, 10_000, 10_000)))));
      expect(half.roofed).toEqual([["act", "ceiling", 3]]);
      expectExposed(half, 1);
      const two = read(building([HOLE], all(skylight, ceiling([rect(1200, 1200, 1700, 1700), rect(2000, 2000, 3000, 2500)]))));
      expectExposed(two, 0.75);
    });

    it("counts a round cut as its own area, in four corners", () => {
      const round = Array.from({ length: 24 }, (_, i) => ({ x: 2000 + 150 * Math.cos((i * Math.PI) / 12), y: 2000 + 150 * Math.sin((i * Math.PI) / 12) }));
      const model = building([HOLE], all(skylight, ceiling([round])));
      expectExposed(read(model), round2(12 * Math.sin(Math.PI / 12) * 0.15 ** 2));
      expect(roofsOf(model)[0]!.subSurfaces).toHaveLength(1);
    });

    it("counts a lower ceiling and the one above it once, and an area open to structure as open", () => {
      const both = read(building([HOLE], all(skylight, ceiling([HOLE]), ceiling([], rect(1000, 1000, 2000, 3000), { heightMm: 2200, form: "cloud" }, "cloud"))));
      expect(both.roofed).toEqual([["cloud", "ceiling", 2]]);
      expectExposed(both, 2);
      const layered = building([HOLE], all(skylight, ceiling([rect(1000, 1000, 2000, 3000)]), ceiling([], rect(1500, 1000, 3000, 3000), { heightMm: 2200, form: "cloud" }, "cloud")));
      const lap = read(layered);
      expect(lap.roofed).toEqual([["cloud", "ceiling", 3]]);
      expectExposed(lap, 1);
      // Behind the cloud, the upper solid ceiling still covers half the opening.
      expect(roofsOf(layered)[0]?.behindPartialCeilings).toMatchObject({
        netAreaM2: 98,
        subSurfaces: [{ elementId: "sk", grossAreaM2: 2 }],
        roofedOpenings: [{ elementId: "act", reason: "ceiling", areaM2: 2 }],
      });
      expectExposed(read(building([HOLE], all(skylight, ceiling([], ROOM, { form: "open_to_structure" })))), 4);
    });

    it("reads what is over the cut, not what is beside it", () => {
      const beside = part("sk", { x: 1500, y: 2000, w: 1000, d: 2000, values: GLASS });
      const r = read(building([HOLE], all(beside, ceiling([rect(2000, 1000, 3000, 3000)]))));
      expect(r).toMatchObject({ net: 100, subs: [], roofed: [["act", "ceiling", 2], ["roof", "empty", 2]], solar: 0 });
    });
  });

  describe("of another shape", () => {
    // 2 x 2 m less its 1 x 1 m corner: 3 m². And half of a 2 x 2 m square: 2 m².
    const L = [{ x: 1000, y: 1000 }, { x: 3000, y: 1000 }, { x: 3000, y: 2000 }, { x: 2000, y: 2000 }, { x: 2000, y: 3000 }, { x: 1000, y: 3000 }];
    const TRIANGLE = [{ x: 1000, y: 1000 }, { x: 3000, y: 1000 }, { x: 1000, y: 3000 }];
    const glass = (r: ReturnType<typeof read>) => round2(r.subs.reduce((sum, s) => sum + (s[3] as number), 0));
    const skylight = part("sk", { x: 2000, y: 2000, w: 2100, values: GLASS });
    const ceiling = (cut: readonly Vec2[]) => (m: Log): void => { m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "act", levelId: "L1", outline: ROOM, heightMm: 2400, holes: [[...cut]] }] }); };
    /** The sun and heat loss of a square skylight this size over the same cut ceiling. */
    const alone = (areaM2: number, cut: readonly Vec2[] | null) => {
      const side = Math.sqrt(areaM2) * 1000;
      const unit = part("sk", { x: 5000 + side / 2, y: 5000 + side / 2, w: side, values: GLASS });
      const under = rect(5000, 5000, 5000 + side, 5000 + side);
      return read(building([under], cut ? all(unit, ceiling(under)) : unit));
    };
    function expectGlass(r: ReturnType<typeof read>, areaM2: number, cut: readonly Vec2[] | null = null): void {
      const same = alone(areaM2, cut);
      expect({ glass: glass(r), written: r.writtenGlassM2, net: r.net }).toEqual({ glass: areaM2, written: areaM2, net: 100 - areaM2 });
      expect(Math.abs(r.solar - same.solar)).toBeLessThan(1);
      expect(Math.abs(r.glazingLoss - same.glazingLoss)).toBeLessThan(1);
    }

    it("gives each patch of an L or a triangle to one of two skylights that overlap", () => {
      const panels = all(part("a", { x: 1375, y: 2000, w: 850, d: 2100, values: GLASS }), part("b", { x: 2275, y: 2000, w: 1550, d: 2100, values: GLASS }));
      expectGlass(read(building([L], panels)), 3);
      expectGlass(read(building([TRIANGLE], panels)), 2);
    });

    it("counts only what a ceiling leaves open of an L or a triangle", () => {
      const cut = rect(1500, 1500, 2500, 2500);
      const l = read(building([L], all(skylight, ceiling(cut))));
      expect(l.roofed).toEqual([["act", "ceiling", 2.25]]);
      expectGlass(l, 0.75, cut);
      const triangle = read(building([TRIANGLE], all(skylight, ceiling(cut))));
      expect(triangle.roofed).toEqual([["act", "ceiling", 1.5]]);
      expectGlass(triangle, 0.5, cut);
    });

    it("counts a square skylight through an L-shaped cut as the L", () => {
      const r = read(building([HOLE], all(skylight, ceiling(L))));
      expect(r.roofed).toEqual([["act", "ceiling", 1]]);
      expectGlass(r, 3, L);
    });
  });

  describe("what counts as in the opening", () => {
    const roofed = (more: (m: Log) => void) => read(building([HOLE], more)).roofed;
    const EMPTY = [["roof", "empty", 4]];

    it.each([50, 600, 1200, 1900])("a %i mm riser anywhere in it, whatever share of it that is", (width) => {
      for (const [x, y] of [[2000, 2000], [1100, 1100], [2900, 1500]] as const) expect(roofed(riser("d", x, y, width))).toEqual([["d-s1", "unstated", 4]]);
    });

    it("not a riser beside it, or one that stops under the roof", () => {
      expect(roofed(riser("d", 3200, 2000, 600))).toEqual(EMPTY);
      expect(roofed(riser("d", 2000, 2000, 600, 500, UNDER))).toEqual(EMPTY);
    });

    it("a small part in it, a frame round it, and a wide unit that covers half of it", () => {
      expect(roofed(part("x", { x: 1500, y: 1500, w: 300 }))).toEqual([["x", "unstated", 4]]);
      expect(roofed(part("x", { x: 2000, y: 2000, w: 2300, from: TOP, to: TOP + 350, rotationDeg: 45 }))).toEqual([["x", "unstated", 4]]);
      expect(roofed(part("x", { x: 4000, y: 2000, w: 4100, from: TOP }))).toEqual([["x", "unstated", 4]]);
    });

    it("not a part whose corner reaches over its edge, one that hangs under it, or one far over it", () => {
      expect(roofed(part("x", { x: 3500, y: 3500, w: 1400 }))).toEqual(EMPTY);
      expect(roofed(part("x", { x: 2000, y: 2000, w: 600, from: 2000, to: 2600 }))).toEqual(EMPTY);
      expect(roofed(part("x", { x: 2000, y: 2000, w: 2100, from: TOP + 2000, to: TOP + 2500 }))).toEqual(EMPTY);
    });

    it("the unit on a frame round it, whose values are then the opening's", () => {
      const frame = part("frame", { x: 2000, y: 2000, w: 2300, from: TOP, to: TOP + 350 });
      const r = read(building([HOLE], all(frame, part("sk", { x: 2000, y: 2000, w: 2300, from: TOP + 360, to: TOP + 600, values: GLASS }))));
      expect(r).toMatchObject({ net: 96, subs: [["sk", "skylight", "fill", 4]], roofed: [] });
    });

    it("assigns each patch to one fill when a skylight overlaps an insulated panel", () => {
      const glass = part("sk", { x: 1600, y: 2000, w: 1200, d: 2000, values: GLASS });
      // The panel overlaps 1/3 or 3/5 of its own area with glass. Both leave the same 0.8 m strip exposed.
      for (const panel of [
        part("rh", { x: 2400, y: 2000, w: 1200, d: 2000, values: INSULATED }),
        part("rh", { x: 2000, y: 2000, w: 2000, d: 2000, values: INSULATED }),
      ]) {
        const r = read(building([HOLE], all(panel, glass)));
        expect(r).toMatchObject({ net: 96, subs: [["rh", "door", "fill", 1.6], ["sk", "skylight", "fill", 2.4]], roofed: [] });
        expect(r.written).toEqual([["Door", "Const_Door_R1_08"], ["Window", "Const_Window_U2_5_S0_4"]]);
      }
    });

    it("never counts more glass than the opening when two skylights overlap", () => {
      const one = read(building([rect(1000, 1000, 2000, 2000)], part("sk", { x: 1500, y: 1500, w: 1100, values: GLASS })));
      const panels = all(part("a", { x: 1300, y: 1500, w: 600, d: 1000, values: GLASS }), part("b", { x: 1700, y: 1500, w: 600, d: 1000, values: GLASS }));
      const r = read(building([rect(1000, 1000, 2000, 2000)], panels));
      expect(r).toMatchObject({ net: 99, subs: [["a", "skylight", "fill", 0.6], ["b", "skylight", "fill", 0.4]], roofed: [], notices: [], writtenGlassM2: 1 });
      expect(r.solar).toBeCloseTo(one.solar, 0);
      expect(r.glazingLoss).toBeCloseTo(one.glazingLoss, 0);
    });

    it("never loses a panel sized in whole inches that laps another", () => {
      // A 48 x 48 in opening. Each panel: its middle from the opening's corner, its width and its depth, in.
      const cases = [
        [[9, 9, 16, 41], [31, 5, 30, 26]], [[28, 42, 16, 38], [39, 37, 32, 16]],
        [[21, 43, 36, 39], [30, 15, 25, 47]], [[29, 27, 30, 30], [32, 16, 26, 40]],
      ] as const;
      const mm = (inches: number) => inches * 25.4;
      const opening = rect(mm(48), mm(48), mm(96), mm(96));
      for (const [a, b] of cases) {
        const box = ([x, y, w, d]: (typeof cases)[number][number]) => ({ x: mm(48 + x), y: mm(48 + y), w: mm(w), d: mm(d), values: GLASS });
        const sides = ([x, y, w, d]: (typeof cases)[number][number]) => [Math.max(0, x - w / 2), Math.max(0, y - d / 2), Math.min(48, x + w / 2), Math.min(48, y + d / 2)] as const;
        const [p, q] = [sides(a), sides(b)];
        const area = (x0: number, y0: number, x1: number, y1: number) => Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
        const covered = area(...p) + area(...q) - area(Math.max(p[0], q[0]), Math.max(p[1], q[1]), Math.min(p[2], q[2]), Math.min(p[3], q[3]));
        const r = read(building([opening], all(part("a", box(a)), part("b", box(b)))));
        expect(Math.abs(r.writtenGlassM2 - (covered * 25.4 ** 2) / 1e6)).toBeLessThan(0.01);
        expect(r.roofed.map(([, reason]) => reason)).toEqual(["partly"]);
      }
    });

    it("names a panel whose share can't be worked out, and counts that share as roof", () => {
      const subtract = jest.spyOn(uncoveredPlan, "planPiecesOutside").mockReturnValue([]);
      try {
        const r = read(building([HOLE], all(part("a", { x: 1900, y: 2000, w: 1800, d: 2000, values: GLASS }), part("b", { x: 2700, y: 2000, w: 600, d: 2000, values: GLASS }))));
        expect(r).toMatchObject({ net: 96.4, subs: [["a", "skylight", "fill", 3.6]], roofed: [["b", "unresolved", 0.4]], writtenGlassM2: 3.6 });
        expect(r.notices).toEqual([expect.stringMatching(/^B \(Box b\) overlaps another part in its opening in roof, .* so 0\.4 m² of the opening is counted as roof/)]);
      } finally {
        subtract.mockRestore();
      }
    });

    it("counts what a smaller skylight leaves of it as roof, and says so", () => {
      const r = read(building([HOLE], part("sk", { x: 1500, y: 2000, w: 1000, d: 2000, values: GLASS })));
      expect(r).toMatchObject({ net: 98, subs: [["sk", "skylight", "fill", 2]], roofed: [["sk", "partly", 2]] });
      expect(r.notices).toEqual([expect.stringContaining("The other 2 m² is counted as roof")]);
    });
  });

  const BIN = process.env.MUTINYBIM_ENERGYPLUS_BIN || "energyplus";
  const found = spawnSync(BIN, ["--version"], { encoding: "utf8" }).stdout?.includes("26.1") ?? false;
  (found ? it : it.skip)("is a skylight and a hatch EnergyPlus runs, on a flat roof, across a ridge and through a cut ceiling", () => {
    const gable = { "architecture.roof_form": "gable", "architecture.slope_rise": 0.5, "architecture.slope_direction_deg": 90 };
    const pentagon = [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 5000 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }, { x: 0, y: 5000 }];
    const holes = [rect(4000, 4000, 6000, 6000), rect(1000, 1000, 2000, 2000), rect(7000, 1000, 8000, 2000)];
    const fill = all(part("sk", { x: 5000, y: 5000, w: 2100, from: UNDER, to: UNDER + 4000, values: GLASS }), part("rh", { x: 1500, y: 1500, w: 1100, from: UNDER, to: UNDER + 2000, values: INSULATED }));
    // Two skylights that overlap, over a ceiling with a round cut and a square one.
    const round = Array.from({ length: 24 }, (_, i) => ({ x: 4600 + 400 * Math.cos((i * Math.PI) / 12), y: 4600 + 400 * Math.sin((i * Math.PI) / 12) }));
    const lapped = all(
      part("a", { x: 4600, y: 5000, w: 1200, d: 2000, values: GLASS }), part("b", { x: 5200, y: 5000, w: 1600, d: 2000, values: GLASS, rotationDeg: 10 }),
      (m) => m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "act", levelId: "L1", outline: ROOM, heightMm: 2400, holes: [round, rect(5200, 5200, 5800, 5800)] }] }),
    );
    for (const model of [building(holes, fill), building(holes, fill, { rooms: [pentagon], values: gable }), building(holes, lapped)]) {
      const dir = mkdtempSync(join(tmpdir(), "roof-opening-"));
      try {
        const input = join(dir, "in.epJSON");
        writeFileSync(input, JSON.stringify(compileModelToEpJson(model).epJson));
        const run = spawnSync(BIN, ["--design-day", "-d", join(dir, "out"), input], { encoding: "utf8", timeout: 300_000 });
        const err = readFileSync(join(dir, "out", "eplusout.err"), "utf8").split("\n");
        expect({ status: run.status, severe: err.filter((l) => /\*\* (Severe|\s*Fatal)/.test(l)), outside: err.filter((l) => /surround|not in same plane|outside of/i.test(l)) }).toEqual({ status: 0, severe: [], outside: [] });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

function roofsOf(model: ModelState): readonly AnalyticalSurface[] {
  return extractModelAnalyticalBoundaries(model).spaces.flatMap((s) => s.surfaces).filter((s) => s.category === "roof");
}
