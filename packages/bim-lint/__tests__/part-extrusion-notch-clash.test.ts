/**
 * @jest-environment node
 *
 * A part whose solid is an L-shaped extrusion clashes with what reaches into its material, and not with what stands in
 * its notch: its clash body is the L split into convex pieces, not the L's hull (which fills the notch).
 */
import { asElementId, DEFAULT_SETTINGS, type ModelState, type PartTypeElement } from "@permitzip/bim-kernel";
import { aabbOfPoints } from "../src/geometry/convex";
import { elementShape } from "../src/shapes";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../src";

type Q = [number, number];
const L: Q[] = [[-600, -500], [600, -500], [600, -100], [-200, -100], [-200, 500], [-600, 500]];
const AT = { x: 10000, y: 20000 };
const base = { version: 0, authoredRev: {} };

/** The model with the L part (300..1200 mm up) and a 100 mm duct along x at local y `y`, from local x `x0` to `x1`, 700 mm up. */
function build(x0: number, x1: number, y: number, rotationDeg = 0): ModelState {
  const type: PartTypeElement = {
    ...base, id: asElementId("t"), kind: "part_type",
    definition: {
      familyName: "Bracket", typeName: "Bracket", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
      geometry: [{ kind: "extrusion", profile: L, z: 0, height: 900 }],
      symbol: [{ kind: "polyline", points: L, closed: true }],
      tagFields: ["mark"],
      source: { kind: "ifc", entity: "IfcBuildingElementProxy", typeName: "Bracket", boundingBoxGeometry: true },
    },
  };
  const a = (rotationDeg * Math.PI) / 180;
  const world = (x: number) => ({ x: AT.x + x * Math.cos(a) - y * Math.sin(a), y: AT.y + x * Math.sin(a) + y * Math.cos(a), z: 700 });
  const elements = {
    L1: { ...base, id: "L1", kind: "level", name: "Level 1", elevationMm: 0 },
    t: type,
    p: { ...base, id: "p", kind: "part", typeId: "t", levelId: "L1", position: AT, offsetMm: 300, rotationDeg, mark: "B-1", values: {} },
    system: { ...base, id: "system", kind: "mep_system", systemKind: "supply_air", domain: "duct", name: "Air" },
    duct: { ...base, id: "duct", kind: "run_segment", levelId: "L1", systemId: "system", domain: "duct", start: world(x0), end: world(x1), size: { shape: "rect", width: 100, height: 100 }, links: {}, branches: [], flow: 0 },
  } as unknown as ModelState["elements"];
  return { modelId: "m", revision: 1 as ModelState["revision"], elements, connections: [], settings: DEFAULT_SETTINGS };
}

function clashes(model: ModelState): string[] {
  const lint = new LintEngine();
  lint.build(model);
  return lint
    .check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, includeAccepted: true })
    .filter((f) => f.rule.startsWith("clash-") && f.elementIds.includes("p") && f.elementIds.includes("duct"))
    .map((f) => f.rule);
}

describe("clash: a part's L-shaped extrusion", () => {
  it.each([0, 30])("a duct in its notch doesn't clash (part turned %d°)", (deg) => {
    expect(clashes(build(150, 450, 250, deg))).toEqual([]);
  });

  it.each([0, 30])("a duct through its material does (part turned %d°)", (deg) => {
    expect(clashes(build(-500, -300, 0, deg)).length).toBeGreaterThan(0);
    expect(clashes(build(150, 450, -300, deg)).length).toBeGreaterThan(0);
  });
});

it("bounds exactly the corners used for clashes, including cylinders and mounted extrusions", () => {
  for (const mount of [undefined, "on_side", "turned_over"] as const) for (const angle of [0, 37, 90]) {
    const { elements } = build(0, 500, 0, angle);
    const part = elements.p, type = elements.t;
    if (part?.kind !== "part" || type?.kind !== "part_type") throw new Error("Missing bracket");
    const instance = { ...part, ...(mount ? { mount } : {}) };
    const cases: PartTypeElement["definition"]["geometry"] = [
      ...type.definition.geometry,
      { kind: "box", size: [700, 140, 50], center: [-20, 0, 50] },
      { kind: "cylinder", axis: "x", center: [5, 20, -75], radius: 175, height: 560 },
      { kind: "cylinder", axis: "z", center: [15, 0, 6], radius: 222, height: 160 },
    ];
    for (const primitive of cases) {
      const t = { ...type, definition: { ...type.definition, geometry: [primitive] } };
      const shape = elementShape({ ...elements, t, p: instance }, instance, () => null);
      if (!shape) throw new Error("Missing part body");
      expect(shape.box).toStrictEqual(aabbOfPoints(shape.pieces().flatMap((piece) => piece.points)));
    }
  }
});
