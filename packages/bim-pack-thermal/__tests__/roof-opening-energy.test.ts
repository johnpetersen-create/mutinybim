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
  const written = Object.values((compiled.epJson["FenestrationSurface:Detailed"] ?? {}) as Record<string, { surface_type: string; building_surface_name: string; construction_name: string }>)
    .filter((f) => surfaces[f.building_surface_name]!.zone_name === zone);
  const estimate = evaluateAnalyticalDesignDaySpaces({ model, boundaries: compiled.boundaries, designConditions: compiled.designConditions, spaceToZoneName: compiled.spaceToZoneName })
    .spaces.find((s) => s.spaceId === spaceId)!;
  const envelope = extractThermalEnvelopeAndAssumptions(model);
  return {
    net: round2(roofs.reduce((sum, s) => sum + s.netAreaM2, 0)),
    subs: subs.map((s) => [s.elementId, s.openingType, s.role, round2(s.grossAreaM2)]).sort(),
    roofed: roofs.flatMap((s) => s.roofedOpenings ?? []).map((o) => [o.elementId, o.reason, round2(o.areaM2)]),
    written: written.map((f) => [f.surface_type, f.construction_name]).sort(),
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

  it("stays roof over a ceiling, and opens where the ceiling is cut too", () => {
    const ceiling = (holes: readonly (readonly Vec2[])[]) => (m: Log): void => { m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "act", levelId: "L1", outline: ROOM, heightMm: 2400, holes: holes.map((h) => [...h]) }] }); };
    const skylight = part("sk", { x: 2000, y: 2000, w: 2100, values: GLASS });
    const closed = read(building([HOLE], all(skylight, ceiling([]))));
    expect(closed).toMatchObject({ net: 100, subs: [], roofed: [["act", "ceiling", 4]] });
    expect(closed.notices).toEqual([expect.stringContaining("over ceiling act")]);
    expect(read(building([HOLE], all(skylight, ceiling([HOLE]))))).toMatchObject({ net: 96, subs: [["sk", "skylight", "fill", 4]] });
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

    it("counts what a smaller skylight leaves of it as roof, and says so", () => {
      const r = read(building([HOLE], part("sk", { x: 1500, y: 2000, w: 1000, d: 2000, values: GLASS })));
      expect(r).toMatchObject({ net: 98, subs: [["sk", "skylight", "fill", 2]], roofed: [["sk", "partly", 2]] });
      expect(r.notices).toEqual([expect.stringContaining("The other 2 m² is counted as roof")]);
    });
  });

  const BIN = process.env.MUTINYBIM_ENERGYPLUS_BIN || "energyplus";
  const found = spawnSync(BIN, ["--version"], { encoding: "utf8" }).stdout?.includes("26.1") ?? false;
  (found ? it : it.skip)("is a skylight and a hatch EnergyPlus runs, on a flat roof and across a ridge", () => {
    const gable = { "architecture.roof_form": "gable", "architecture.slope_rise": 0.5, "architecture.slope_direction_deg": 90 };
    const pentagon = [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 5000 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }, { x: 0, y: 5000 }];
    const holes = [rect(4000, 4000, 6000, 6000), rect(1000, 1000, 2000, 2000), rect(7000, 1000, 8000, 2000)];
    const fill = all(part("sk", { x: 5000, y: 5000, w: 2100, from: UNDER, to: UNDER + 4000, values: GLASS }), part("rh", { x: 1500, y: 1500, w: 1100, from: UNDER, to: UNDER + 2000, values: INSULATED }));
    for (const model of [building(holes, fill), building(holes, fill, { rooms: [pentagon], values: gable })]) {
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
