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
import { unitFrame } from "../src/ifc-unit-frame";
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

describe("a linked file whose shapes can't all be compared", () => {
  it.each<[string, ServicesIfcOptions, object]>([
    ["faces cut back by an opening, beside a duct", { bodies: ["opening-cut", "extruded"] }, { samples: 2, bodyChecks: 1, bodiesInPlace: 1 }],
    ["a plain copy and a mirrored one", { bodies: ["plain-and-mirrored"] }, { samples: 2, bodyChecks: 1, bodiesInPlace: 1 }],
    ["a plain copy and a stretched one", { bodies: ["plain-and-stretched"] }, { samples: 2, bodyChecks: 1, bodiesInPlace: 1 }],
    ["a copy mirrored by its Axis3 alone", { bodies: ["flipped-copy"] }, { samples: 1, bodyChecks: 0 }],
    ["a shape copied deeper than it is followed", { bodies: ["deep-copy"] }, { samples: 2, bodyChecks: 1, bodiesInPlace: 1 }],
    ["two solids joined", { bodies: ["union"] }, { samples: 1, bodyChecks: 0 }],
  ])("draws it, and counts nothing it can't compare as checked: %s", (_, opts, checked) => {
    const { plan, frame } = cut(opts);
    expect(plan.bounds).toEqual(BOX);
    expect(frame.derivation).toMatchObject(checked);
  });

  it("needs another shape beside faces cut back by an opening, and refuses them moved", () => {
    expect(refusal({ bodies: ["opening-cut"] }).message).toMatch(/None of the 1 cut shapes/);
    // What is left of the shape could slide 1 m along and still be inside it.
    shiftMeshes(1);
    expect(refusal({ bodies: ["opening-cut"] }).message).toMatch(/None of the 1 cut shapes/);
    jest.restoreAllMocks();
    shiftMeshes(-0.01);
    expect(refusal({ bodies: ["opening-cut"] }).message).toMatch(/Only 0 of 1 shapes/);
  });

  it.each([30, 45, 80, 90])("counts a copy the reader skews as out of place: turned %s degrees by Axis1 alone", (turnDeg) => {
    expect(refusal({ bodies: ["half-turned-copy"], turnDeg }).reason).toBe("moved");
    const good = Array.from({ length: 20 }, () => "extruded" as const);
    open({ bodies: [...good, "half-turned-copy"], turnDeg }, (id) => expect(deriveModelFrame(api, id).derivation).toMatchObject({ bodyChecks: 21, bodiesInPlace: 20 }));
  });

  it.each([[33, 0, 4], [33, 0, 3], [33, 20, 3], [71, 47, 3], [33, 20, 5]])("draws a copy turned %s and tipped %s degrees whose axes are written to %s decimals", (turnDeg, tiltDeg, decimals) => {
    const { stats, plan, frame } = cut({ bodies: ["rounded-copy"], turnDeg, tiltDeg, decimals });
    expect(stats.elementsWithGeometry).toBe(1);
    const turn = (turnDeg * Math.PI) / 180;
    // The 4 m edge along the ground is level however the copy is tipped.
    expect(plan.bounds.max.y).toBeGreaterThan(DUCT_MM.minY + 4000 * Math.sin(turn) - 5);
    expect(frame.derivation.bodiesInPlace).toBe(frame.derivation.bodyChecks);
  });

  it("counts a copy stretched by Scale2 at its written size", () => {
    expect(cut({ bodies: ["stretched-copy"] })).toMatchObject({ plan: { bounds: BOX }, frame: { derivation: { samples: 1, bodyChecks: 0 } } });
  });

  it.each([null, "", "Facetation"])("compares a copy whose representation isn't called Body: %s", (identifier) => {
    expect(cut({ identifier, bodies: ["scaled-copy"] })).toMatchObject({ plan: { bounds: BOX }, frame: { derivation: { bodyChecks: 1, bodiesInPlace: 1 } } });
    expect(refusal({ identifier, unit: "MILLIMETRE", projectUnits: false }).reason).toBe("wrong scale");
  });

  it("draws a solid pushed along a slope, and refuses it moved within the slope's own box", () => {
    expect(cut({ bodies: ["tilted"] })).toMatchObject({ frame: { derivation: { bodyChecks: 1, bodiesInPlace: 1 } }, plan: { bounds: { min: { x: 3333.3 }, max: { x: 7333.3 } } } });
    shiftMeshes(0.01);
    expect(refusal({ bodies: ["tilted"] }).reason).toBe("moved");
  });

  it.each<ServicesBody>(["extruded", "faceted", "unmeasured", "dense"])("refuses %s drawn at the wrong size because the project leaves its units out", (body) => {
    expect(refusal({ unit: "MILLIMETRE", projectUnits: false, bodies: [body], triangles: 5000 }).reason).toBe("wrong scale");
  });

  it.each(["MILLIMETRE", "FOOT"] as const)("refuses copies alone at the wrong size: %s", (unit) => {
    expect(refusal({ unit, projectUnits: false, bodies: ["flipped-copy", "flipped-copy"] }).message).toMatch(/Only 0 of 2 shapes/);
  });

  it("refuses a shape it can't measure when the reader turned it", () => {
    const real = api.GetFlatMesh.bind(api);
    jest.spyOn(api, "GetFlatMesh").mockImplementation((model, id) => {
      const mesh = real(model, id);
      const pg = mesh.geometries.get(0);
      // A quarter turn about the mesh's own first axis: x stays, y takes z.
      const [a, b, c, d, e, f, g, h, i, j, k, l, ...rest] = pg.flatTransformation;
      const flatTransformation = [a, b, c, d, i, j, k, l, -Number(e), -Number(f), -Number(g), h, ...rest].map(Number);
      return { ...mesh, geometries: new Proxy(mesh.geometries, { get: (all, key) => (key === "get" ? () => ({ ...pg, flatTransformation }) : key === "size" ? () => all.size() : undefined) }) };
    });
    expect(refusal({ bodies: ["unmeasured"] }).reason).toBe("moved");
  });
});

describe("a linked file the reader can't place", () => {
  it("refuses any file with something placed on a grid, sampled or not", () => {
    expect(refusal({ onGrid: 1 }).reason).toBe("grid placement");
    expect(refusal({ bodies: Array.from({ length: 200 }, () => "extruded" as const), onGrid: 1 }).reason).toBe("grid placement");
  });

  it("draws something placed along a polyline where the file puts it", () => {
    const { min, max } = cut({ along: "IFCPOLYLINE" }).plan.bounds;
    // The curve starts at 10, 20 m and the duct stands 30 m along it.
    expect([min.x, max.x, min.y, max.y]).toEqual([40_000, 44_000, 20_000, 20_400]);
  });

  it.each(["IFCLINE", "IFCOFFSETCURVEBYDISTANCES", "IFCINDEXEDPOLYCURVE", "IFCGRADIENTCURVE", "IFCCOMPOSITECURVE"] as const)("refuses any file with something placed along an %s, sampled or not", (along) => {
    expect(refusal({ along }).reason).toBe("linear placement");
    expect(refusal({ along, bodies: Array.from({ length: 200 }, () => "extruded" as const) }).reason).toBe("linear placement");
  });

  it.each(["HECTOMETRE", "DECAMETRE", "MICROMETRE", "NANOMETRE"] as const)("refuses a length unit it doesn't know: %s", (unit) => {
    expect(() => cut({ unit })).toThrow(`Unsupported length unit ${unit}`);
    expect(() => open({ unit }, (id) => listStoreys(api, id, IDENTITY4))).toThrow(`Unsupported length unit ${unit}`);
  });

  it("falls back only when the measurement had nothing sound to go on", () => {
    const walls: ServicesIfcOptions = { unit: "MILLIMETRE", kind: "IFCWALLSTANDARDCASE", projectUnits: false };
    expect(refusal(walls)).toMatchObject({ reason: "wrong scale", message: expect.stringMatching(/^web-ifc scaled meshes by/) as unknown });
  });
});

describe("a linked file the reader puts in the wrong place", () => {
  const measured: ServicesBody[] = ["extruded", "offset", "clipped-offset", "round", "faceted", "tessellated", "scaled-copy"];
  it.each(measured.flatMap((body) => [0.01, -0.01, 1].map((by) => [body, by] as const)))("refuses %s moved by %s m", (body, by) => {
    shiftMeshes(by);
    expect(refusal({ bodies: [body] }).reason).toBe("moved");
  });

  it.each([0.01, 1, 100])("refuses faces in many strips moved by %s m", (by) => {
    expect(cut({ bodies: ["dense-faces"], triangles: 600 })).toMatchObject({ plan: { bounds: BOX }, frame: { derivation: { bodyChecks: 1, bodiesInPlace: 1 } } });
    shiftMeshes(by);
    expect(refusal({ bodies: ["dense-faces"], triangles: 600 }).message).toMatch(/Only 0 of 1 shapes/);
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
  const many = (body: ServicesBody, length: number) => Array.from({ length }, () => body);

  it("checks a fixed number of shapes, spread over the file", () => {
    const meshes = jest.spyOn(api, "GetFlatMesh");
    const ids = open({ bodies: many("faceted", 500) }, (id) => {
      deriveModelFrame(api, id);
      return [...api.GetLineIDsWithType(id, WebIFC.IFCFLOWSEGMENT)];
    });
    const looked = meshes.mock.calls.map(([, id]) => ids.indexOf(id));
    expect(looked).toHaveLength(60);
    // Eight apart, so no stretch of the file goes unseen.
    expect(looked).toEqual(looked.map((_, i) => i * 8));
  });

  it("reads only sampled ids from the reader and checks the linear placement limit before copying ids", () => {
    const real = api.GetLineIDsWithType.bind(api);
    let reads = 0;
    let excess = false;
    jest.spyOn(api, "GetLineIDsWithType").mockImplementation((model, type, inherited) => {
      const ids = real(model, type, inherited);
      return new Proxy(ids, { get: (list, key) => {
        if (key === "size" && excess && type === WebIFC.IFCLINEARPLACEMENT) return () => 10_001;
        if (key === "get") return (i: number) => { reads++; return excess ? 0 : list.get(i); };
        const member: unknown = Reflect.get(list, key);
        return typeof member === "function" ? (...args: unknown[]) => Reflect.apply(member, list, args) : member;
      } });
    });
    const unit = { metres: 1, name: "METRE" };
    open({ bodies: many("faceted", 500) }, (id) => {
      expect(unitFrame(api, id, unit).derivation.samples).toBe(60);
      expect(reads).toBe(60);
      reads = 0;
      excess = true;
      expect(() => unitFrame(api, id, unit)).toThrow(/curve/);
      expect(reads).toBe(0);
    });
  });

  it("reads each shape once, however many copies there are", () => {
    const lines = jest.spyOn(api, "GetLine");
    const geometries = jest.spyOn(api, "GetGeometry");
    open({ bodies: many("dense-copies", 15), triangles: 200, copies: 50 }, (id) => {
      expect(deriveModelFrame(api, id).derivation).toMatchObject({ samples: 60, bodyChecks: 60, bodiesInPlace: 60 });
      const shapes = new Set(api.GetLineIDsWithType(id, WebIFC.IFCTRIANGULATEDFACESET));
      expect(lines.mock.calls.filter(([, line]) => shapes.has(line))).toHaveLength(15);
      expect(geometries).toHaveBeenCalledTimes(15);
    });
  });

  it("never reads the points of a mesh too big to compare, and never counts it as checked", () => {
    const lines = jest.spyOn(api, "GetLine");
    const vertices = jest.spyOn(api, "GetVertexArray");
    open({ bodies: ["dense", "extruded"], triangles: 5000 }, (id) => {
      expect(deriveModelFrame(api, id).derivation).toMatchObject({ samples: 2, bodyChecks: 1, bodiesInPlace: 1 });
      const [dense] = api.GetLineIDsWithType(id, WebIFC.IFCTRIANGULATEDFACESET);
      expect(lines.mock.calls.map(([, line]) => line)).not.toContain(dense);
      expect(vertices).toHaveBeenCalledTimes(1);
    });
  });

  it("stops after a few shapes when they are very heavy", () => {
    const meshes = jest.spyOn(api, "GetFlatMesh");
    const real = api.GetGeometry.bind(api);
    jest.spyOn(api, "GetGeometry").mockImplementation((model, id) => {
      const geometry = real(model, id);
      return new Proxy(geometry, { get: (g, key) => (key === "GetIndexDataSize" ? () => 600_000 : key === "delete" ? () => g.delete() : key === "GetVertexDataSize" ? () => g.GetVertexDataSize() : () => 0) });
    });
    open({ bodies: many("faceted", 60) }, (id) => deriveModelFrame(api, id));
    expect(meshes).toHaveBeenCalledTimes(10);
  });

  it("passes over ports without looking at them, and stops at a fixed number of openings", () => {
    const lookups = jest.spyOn(api, "GetLineType");
    const placed = { bodyChecks: 1, bodiesInPlace: 1 };
    open({ bodies: ["extruded"], shapeless: { kind: "IFCDISTRIBUTIONPORT", count: 60_000 } }, (id) => {
      expect(deriveModelFrame(api, id).derivation).toMatchObject(placed);
    });
    expect(lookups.mock.calls.length).toBeLessThan(100);
    lookups.mockClear();
    const lines = jest.spyOn(api, "GetLine");
    open({ bodies: ["extruded"], shapeless: { kind: "IFCOPENINGELEMENT", count: 60_000 } }, (id) => {
      expect(deriveModelFrame(api, id).derivation).toMatchObject(placed);
    });
    expect(lookups.mock.calls.length).toBeLessThan(50_100);
    // The openings themselves are never read.
    expect(lines.mock.calls.length).toBeLessThan(100);
  });

  it("reads a fixed number of objects that turn out to have no shape", () => {
    const lines = jest.spyOn(api, "GetLine");
    open({ bodies: ["extruded"], shapeless: { kind: "IFCFLOWSEGMENT", count: 10_000 } }, (id) => deriveModelFrame(api, id));
    expect(lines.mock.calls.length).toBeLessThan(2100);
  });

  it("gives an empty plan when none of its objects has a shape, and refuses when it can't find the ones that do", () => {
    const shapeless = { kind: "IFCFLOWSEGMENT", count: 3000 } as const;
    expect(cut({ bodies: ["none"], shapeless }).stats.elementsWithGeometry).toBe(0);
    expect(refusal({ bodies: ["unreadable"], shapeless }).reason).toBe("no geometry");
  });

  it.each(["site", "space"] as const)("finds a shape on the %s behind thousands of elements without one", (shapeOn) => {
    const shapeless = { kind: "IFCFLOWSEGMENT", count: 3000 } as const;
    const lines = jest.spyOn(api, "GetLine");
    open({ shapeOn, shapeless }, (id) => {
      expect(deriveModelFrame(api, id).derivation).toMatchObject({ bodyChecks: 1, bodiesInPlace: 1 });
      // Looking further doesn't read the same elements again.
      const elements = new Set(api.GetLineIDsWithType(id, WebIFC.IFCFLOWSEGMENT));
      const read = lines.mock.calls.map(([, line]) => line).filter((line) => elements.has(line));
      expect(read).toHaveLength(new Set(read).size);
    });
    shiftMeshes(0.01);
    expect(refusal({ shapeOn, shapeless }).reason).toBe("moved");
  });

  it("frees every list and mesh it opens, when it refuses too", () => {
    let held = 0;
    const track = <T extends object>(value: T): T => {
      held++;
      return new Proxy(value, { get: (target, key) => {
        const member: unknown = Reflect.get(target, key);
        if (typeof member !== "function") return member;
        return (...args: unknown[]): unknown => {
          if (key === "delete") held--;
          return Reflect.apply(member, target, args);
        };
      } });
    };
    const [ids, mesh, geometry] = [api.GetLineIDsWithType.bind(api), api.GetFlatMesh.bind(api), api.GetGeometry.bind(api)];
    jest.spyOn(api, "GetLineIDsWithType").mockImplementation((...args) => track(ids(...args)));
    jest.spyOn(api, "GetFlatMesh").mockImplementation((...args) => { const found = mesh(...args); return { ...found, geometries: track(found.geometries) }; });
    jest.spyOn(api, "GetGeometry").mockImplementation((...args) => track(geometry(...args)));
    const unit = { metres: 1, name: "METRE" };
    open({ bodies: ["extruded", "faceted", "dense-copies"], triangles: 100 }, (id) => {
      unitFrame(api, id, unit);
      expect(held).toBe(0);
      jest.spyOn(api, "GetVertexArray").mockImplementation(() => { throw new Error("out of memory"); });
      expect(() => unitFrame(api, id, unit)).toThrow("out of memory");
      expect(held).toBe(0);
    });
  });
});
