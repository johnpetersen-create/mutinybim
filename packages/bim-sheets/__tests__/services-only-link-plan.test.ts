/**
 * @jest-environment node
 *
 * A linked file with no wall, slab or column (services, site work, or walls
 * drawn as faces) is placed from its length unit and checked against its own
 * shapes, so it draws behind a plan exactly where the file puts it.
 */
import * as WebIFC from "web-ifc";
import type { ReferencePlan } from "@permitzip/bim-kernel";
import { cutIfcPlan, deriveModelFrame, IfcFrameError, listStoreys, type PlanCutResult } from "../src/ifc-plan";
import { IDENTITY4 } from "../src/plan-geometry";
import { FIRST_PARTY_LINKED_DISPLAY } from "./fixtures/linked-display";
import { shiftMeshes as shift } from "./fixtures/shift-meshes";
import { DUCT_MM, servicesIfc, type ServicesBody, type ServicesIfcOptions } from "./fixtures/services-link-ifc";

const BOX = { min: { x: DUCT_MM.minX, y: DUCT_MM.minY }, max: { x: DUCT_MM.maxX, y: DUCT_MM.maxY } };

let api: WebIFC.IfcAPI;
beforeAll(async () => {
  api = new WebIFC.IfcAPI();
  await api.Init();
});
afterEach(() => jest.restoreAllMocks());

function open<T>(opts: ServicesIfcOptions, use: (id: number, bytes: Uint8Array) => T, recentre = false): T {
  const bytes = servicesIfc(opts);
  const id = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: recentre });
  try {
    return use(id, bytes);
  } finally {
    api.CloseModel(id);
  }
}

const cut = (opts: ServicesIfcOptions): PlanCutResult => open(opts, (id, bytes) => cutIfcPlan(api, id, {
  id: "services", file: "services.ifc", bytes, discipline: "mechanical", ifcToHostMetres: IDENTITY4,
  storeyName: "Level 1", cutAboveLevelMm: 1200, display: FIRST_PARTY_LINKED_DISPLAY,
}));

const lines = (plan: ReferencePlan) => plan.layers.reduce((n, l) => n + l.segments.length / 4, 0);

/** Every mesh, or the first few read, this far from where the file puts it. */
function shiftMeshes(byMetres: number, only = Infinity): void {
  let read = 0;
  shift(api, byMetres, () => read++ < only);
}

function refusal(opts: ServicesIfcOptions, recentre = false): IfcFrameError {
  let error: unknown;
  try {
    open(opts, (id) => deriveModelFrame(api, id), recentre);
  } catch (e) {
    error = e;
  }
  if (!(error instanceof IfcFrameError)) throw new Error(`Expected a refused placement, got ${String(error)}`);
  return error;
}

describe("a linked file with only services", () => {
  it.each<[string, ServicesIfcOptions]>([
    ["IFC2x3 flow segment", {}],
    ["IFC4 duct", { schema: "IFC4", kind: "IFCDUCTSEGMENT", bodies: ["faceted"] }],
    ["IFC4 pipe", { schema: "IFC4", kind: "IFCPIPESEGMENT", bodies: ["tessellated"] }],
    ["millimetres", { unit: "MILLIMETRE" }],
    ["feet", { unit: "FOOT" }],
    ["faces, in feet", { unit: "FOOT", bodies: ["faceted"] }],
    ["a profile drawn away from its origin", { bodies: ["offset"] }],
    ["a clipped profile drawn away from its origin", { bodies: ["clipped-offset"] }],
    ["a copy at double scale", { bodies: ["scaled-copy"] }],
  ])("draws it where the file puts it: %s", (_, opts) => {
    const { plan, stats, frame } = cut(opts);
    expect(stats.cut).toBe(1);
    expect(plan.bounds).toEqual(BOX);
    expect(frame.derivation).toMatchObject({ method: "length unit" });
  });

  it("accepts walls whose profiles are drawn away from their extrusion origins", () => {
    const { plan, frame } = cut({ kind: "IFCWALLSTANDARDCASE", bodies: ["offset", "clipped-offset"] });
    expect(plan.bounds).toEqual(BOX);
    expect(frame.derivation).toMatchObject({ method: "length unit", bodyChecks: 2, bodiesInPlace: 2 });
  });

  it("keeps a turned building far from its origin in place", () => {
    const { plan } = cut({ unit: "MILLIMETRE", site: { x: 500_000, y: 4_500_000, z: 120, rotationDeg: 90 } });
    expect(plan.level.elevationMm).toBe(120_000);
    // A quarter turn takes x,y to -y,x.
    expect(plan.bounds.min.x).toBeCloseTo(500_000_000 - DUCT_MM.maxY, 0);
    expect(plan.bounds.max.x).toBeCloseTo(500_000_000 - DUCT_MM.minY, 0);
    expect(plan.bounds.min.y).toBeCloseTo(4_500_000_000 + DUCT_MM.minX, 0);
    expect(plan.bounds.max.y).toBeCloseTo(4_500_000_000 + DUCT_MM.maxX, 0);
  });

  it("says which shapes it checked", () => {
    expect(cut({ bodies: ["extruded", "round", "faceted", "tessellated", "unmeasured"] }).frame.derivation)
      .toEqual({ method: "length unit", samples: 5, agreeing: 4, originChecks: 0, originsContained: 0, meshScale: 1, bodyChecks: 4, bodiesInPlace: 4 });
  });

  it("draws a file whose only shape it can't measure, unless the reader moved it", () => {
    expect(cut({ bodies: ["unmeasured"] }).frame.derivation).toMatchObject({ samples: 1, bodyChecks: 0 });
    expect(refusal({ bodies: ["unmeasured"] }, true).reason).toBe("moved");
  });

  it("gives an empty plan when nothing in the file has a shape", () => {
    for (const bodies of [[], ["none"]] as const) {
      const { plan, stats } = cut({ bodies });
      expect(stats.elementsWithGeometry).toBe(0);
      expect(lines(plan)).toBe(0);
    }
  });

  it("refuses when the file has shapes and none can be read", () => {
    expect(refusal({ bodies: ["unreadable"] }).reason).toBe("no geometry");
  });

  it("lists storeys without checking shapes, and lists none when the file has none", () => {
    open({ unit: "FOOT", bodies: ["none"] }, (id) => expect(listStoreys(api, id, IDENTITY4)).toEqual([{ name: "Level 1", elevationMm: 0 }]));
    open({ storeys: false }, (id) => expect(listStoreys(api, id, IDENTITY4)).toEqual([]));
  });
});

describe("a linked file the reader puts in the wrong place", () => {
  const measured: ServicesBody[] = ["extruded", "offset", "clipped-offset", "round", "faceted", "tessellated", "scaled-copy"];
  it.each(measured.flatMap((body) => [0.01, -0.01, 1].map((by) => [body, by] as const)))("refuses %s moved by %s m", (body, by) => {
    shiftMeshes(by);
    expect(refusal({ bodies: [body] }).reason).toBe("moved");
  });

  it.each(measured)("refuses %s opened with recentring on", (body) => {
    expect(refusal({ bodies: [body] }, true).reason).toBe("moved");
  });

  it("refuses when more than one shape in five is out of place", () => {
    const run = (wrong: number) => {
      jest.restoreAllMocks();
      shiftMeshes(1, wrong);
      return open({ bodies: Array.from({ length: 10 }, () => "extruded" as const) }, (id) => deriveModelFrame(api, id).derivation);
    };
    expect(run(2)).toMatchObject({ bodyChecks: 10, bodiesInPlace: 8 });
    expect(() => run(3)).toThrow(/7 of 10 shapes/);
  });
});

describe("a large file", () => {
  it("reads a fixed number of objects", () => {
    const meshes = jest.spyOn(api, "GetFlatMesh");
    open({ bodies: Array.from({ length: 500 }, () => "faceted" as const) }, (id) => deriveModelFrame(api, id));
    expect(meshes.mock.calls.length).toBeLessThanOrEqual(60);
  });

  it("passes over ports without looking at them, and stops at a fixed number of openings", () => {
    const lookups = jest.spyOn(api, "GetLineType");
    open({ bodies: ["extruded"], shapeless: { kind: "IFCDISTRIBUTIONPORT", count: 60_000 } }, (id) => {
      expect(deriveModelFrame(api, id).derivation).toMatchObject({ bodyChecks: 1, bodiesInPlace: 1 });
    });
    expect(lookups.mock.calls.length).toBeLessThan(100);
    lookups.mockClear();
    open({ bodies: ["extruded"], shapeless: { kind: "IFCOPENINGELEMENT", count: 60_000 } }, (id) => {
      expect(deriveModelFrame(api, id).derivation).toMatchObject({ bodyChecks: 1, bodiesInPlace: 1 });
    });
    expect(lookups.mock.calls.length).toBeLessThan(50_100);
  });

  it("gives an empty plan when none of its objects has a shape, and refuses when it can't find the ones that do", () => {
    const shapeless = { kind: "IFCFLOWSEGMENT", count: 3000 } as const;
    expect(cut({ bodies: ["none"], shapeless }).stats.elementsWithGeometry).toBe(0);
    expect(refusal({ bodies: ["unreadable"], shapeless }).reason).toBe("no geometry");
  });
});
