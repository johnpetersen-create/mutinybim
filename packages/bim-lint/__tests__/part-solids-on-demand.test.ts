/**
 * @jest-environment node
 *
 * A modeled part's solid takes milliseconds to build, so the clash check
 * builds it only for a part whose box is near something it must be measured
 * against, and a part whose solid can't be built here doesn't stop the check.
 */
import { MeshCache, type SolidEngine } from "@permitzip/bim-geometry";
import { exampleRooftopUnit, setPartMeshProvider, withUpgradePolicy, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { LintEngine } from "../src";
import { elementShape, measuredFinding } from "../src/shapes";
import { config, FT, IN, Model, SUPPLY } from "./fixtures";

let engine: SolidEngine;
let built: number;
beforeAll(async () => {
  engine = await nodeManifoldEngine();
});
beforeEach(() => {
  built = 0;
  setPartMeshProvider(new MeshCache({ ...engine, convexPieces: (program) => (built++, engine.convexPieces(program)) }));
});
afterAll(() => setPartMeshProvider(null));

const small = { shape: "rect", width: 6 * IN, height: 4 * IN } as const;

/** The rooftop unit trimmed to its footprint by an intersection: a shape only the solid engine can give. */
function trimmedUnit(): PartTypeDefinition {
  const unit = exampleRooftopUnit();
  const { model } = unit;
  if (!model || "schema" in model) throw new Error("expected the sketch example");
  return { ...unit, model: { ...model, features: [...model.features, { kind: "extrude", id: "trim", name: "Trim", operation: "intersect", sketch: "footprint", start: 0, end: 5000 }] } };
}

/** Two units of different types on a floor, the first with a duct `heightFt` above it. */
function onFloor(heightFt: number, partType: PartTypeDefinition = trimmedUnit()): Model {
  const unit = trimmedUnit();
  // A model of its own: parts of one model and size share a solid.
  const other = { ...unit, typeName: "Other unit", ...(unit.model ? { model: { ...unit.model, id: "other" } } : {}) } as PartTypeDefinition;
  return withUpgradePolicy(() => true, () => {
    const m = new Model();
    m.ok({ type: "create_element", kind: "slab", elementId: "floor", levelId: "lvl-roof", placement: { kind: "area", outline: [[0, 0], [60, 0], [60, 40], [0, 40]].map(([x = 0, y = 0]) => ({ x: x * FT, y: y * FT })) }, size: { thicknessMm: 150 } });
    m.ok({ type: "place_part", partId: "near", typeId: "near-type", partType, levelId: "lvl-roof", position: { x: 20 * FT, y: 20 * FT }, mark: "RTU-1" });
    m.ok({ type: "place_part", partId: "far", typeId: "far-type", partType: other, levelId: "lvl-roof", position: { x: 45 * FT, y: 20 * FT }, mark: "RTU-2" });
    m.duct("sa", SUPPLY, [[20 - 300 / FT, 20], [20 + 300 / FT, 20]], heightFt, small, "lvl-roof");
    return m;
  });
}

function hard(m: Model, rule = "clash-hard"): string[] {
  const lint = new LintEngine();
  lint.build(m.head);
  return lint.check({ config: config() }).filter((f) => f.rule === rule).map((f) => `${[...f.elementIds].sort().join(" ")}: ${f.message}`);
}

it("a part standing on a floor clear of everything else needs no solid", () => {
  expect(hard(onFloor(20))).toEqual([]);
  expect(built).toBe(0);
});

it("only the part a duct reaches is built", () => {
  expect(hard(onFloor((34 * IN) / FT))).toEqual([expect.stringMatching(/^near .*Approximate \(mesh hulls\)/)]);
  expect(built).toBe(1);
});

it("a part that splits into exact pieces needs no solid at all", () => {
  expect(hard(onFloor((34 * IN) / FT, exampleRooftopUnit()))).toEqual([expect.stringMatching(/^near (?!.*(?:Approximate|outline box))/)]);
  expect(built).toBe(0);
});

it("a part with an imported body that isn't loaded here is read as its boxes, and says so", () => {
  const box = [[-300, -300], [300, -300], [300, 300], [-300, 300]] as const;
  const points = box.map(([u, v], i) => ({ id: `p${i}`, u, v }));
  const unit = exampleRooftopUnit();
  const mixed: PartTypeDefinition = {
    ...unit, typeName: "Mixed", typeParams: [], instanceParams: [], typeValues: {}, connectors: [], clearances: [], tagFields: ["mark"],
    model: {
      schema: 2, id: "mixed", planDisplay: "model", referencePlanes: [], symbols: [], types: [],
      sketches: [{ id: "s", name: "Base", plane: "base", points, entities: [{ kind: "rectangle", id: "r", corners: ["p0", "p1", "p2", "p3"] }], constraints: points.map(({ id: point, u, v }) => ({ kind: "fix", point, u, v })) }],
      profiles: [{ id: "outline", name: "Outline", sketch: "s", outer: { edges: ["r"] } }],
      features: [
        { kind: "extrude", id: "base", name: "Base", operation: "join", profile: "outline", start: 0, end: 1200 },
        { kind: "imported", id: "vendor", name: "Vendor body", operation: "join", body: { fileId: "file", format: "gltf", contentHash: `sha256:${"a".repeat(64)}`, mmPerUnit: 1000, upAxis: "y" }, at: { x: 0, y: 0, z: 1200 } },
      ],
    },
  };
  const model = onFloor((34 * IN) / FT, mixed);
  expect(hard(model, "clash-outline")).toEqual([expect.stringMatching(/^near .*Measured on an outline box \(feature boxes\)/)]);
  // The outline still reports the measured overlap. The incomplete solid must never read as checked.
  expect(hard(model)).toEqual([expect.stringMatching(/^near: RTU-1 not checked for clashes.*Vendor body.*body file/)]);

  const { elements } = model.head;
  const pieces = (id: string) => elementShape(elements, elements[id]!, () => 0)!.pieces();
  const mesh = pieces("far"), boxes = pieces("near");
  // The cached primitive read must warn about the missing portion each time.
  for (let pass = 0; pass < 2; pass++) {
    const unread: unknown[] = [];
    const shape = elementShape(elements, elements.near!, () => 0, (message) => unread.push(message));
    expect(shape?.pieces().length).toBeGreaterThan(0);
    expect(unread).toEqual([expect.stringContaining("body file")]);
  }
  for (const bodies of [[mesh, boxes], [boxes, mesh]]) {
    expect(measuredFinding("error", "Check clearance", bodies)).toEqual({
      severity: "warning",
      message: "Measured on an outline box (feature boxes, mesh hulls): Check clearance",
    });
  }
});

it("accepting a clash measured on an outline box doesn't hide the same clash once the real shape is read", () => {
  const model = onFloor((34 * IN) / FT).head;
  const check = (options: Partial<Parameters<LintEngine["check"]>[0]> = {}) => {
    const lint = new LintEngine();
    lint.build(model);
    return lint.check({ config: config(), ...options }).filter((f) => f.rule === "clash-hard" || f.rule === "clash-outline");
  };
  setPartMeshProvider(null);
  const boxed = check();
  expect(boxed.map((f) => [f.rule, f.severity])).toEqual([["clash-outline", "warning"]]);
  // Asking for hard clashes alone never reads as clear because the shape couldn't be measured. Turning them off turns both off.
  expect(check({ onlyRules: ["clash-hard"] })).toEqual(boxed);
  expect(check({ onlyRules: ["clash-soft"] })).toEqual([]);
  expect(check({ config: config({ disabled_rules: ["clash-hard"] }) })).toEqual([]);

  setPartMeshProvider(new MeshCache(engine));
  const accepted = new Set(boxed.map((f) => f.id));
  expect(check({ accepted }).map((f) => [f.rule, f.severity])).toEqual([["clash-hard", "error"]]);
});
