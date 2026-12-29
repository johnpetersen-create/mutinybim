/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-909: parts laid on their side keep their own shape. The L unit's
 * section shows its L, not its box; the pipe in its open corner, inside the
 * box but clear of the unit, is not reported as a clash.
 */
import { MeshCache, type TriangleMesh } from "@permitzip/bim-geometry";
import { buildSheetSceneFor, buildViewPickIndex, buildViewScene, cameraFrame, elementsAabb, lyingMesh, modelToPaper, partClearances, partMesh, pickAt, placedGeometry, setPartMeshProvider, sheetProof, validateModel, type ModelState, type PartInstance, type PartTypeElement, type ViewElement } from "@permitzip/bim-kernel";
import { LintEngine, DEFAULT_LINT_CONFIG } from "@permitzip/bim-lint";
import { parts, units } from "@permitzip/bim-script";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { createShowcaseDemoModel } from "../src/seed";
import { PARTS_ON_SIDE_3D_VIEW, PARTS_ON_SIDE_HOLLOW, PARTS_ON_SIDE_PANELS, PARTS_ON_SIDE_PANEL_PIPE, PARTS_ON_SIDE_RAFTER, PARTS_ON_SIDE_SECTION_VIEW, PARTS_ON_SIDE_SHEET, PARTS_ON_SIDE_TRANSITION, PARTS_ON_SIDE_TRANSITION_TYPE, PARTS_ON_SIDE_X0, PARTS_ON_SIDE_Y0 } from "../src/seed/showcase-parts-on-side";

const model: ModelState = createShowcaseDemoModel("showcase-g909");

/** Checks with the solid engine loaded, as every process that checks a model does: HB-1's opening is read only from its solid. */
async function withSolids(check: () => void): Promise<void> {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  try {
    check();
  } finally {
    setPartMeshProvider(null);
  }
}

it("draws the L unit on its side as its L: its solid holds the L's area along its length, not its box's", () => {
  const part = model.elements["g909-l-unit"] as PartInstance;
  const [lying, ...more] = placedGeometry(model.elements[part.typeId] as PartTypeElement, part);
  expect(more).toEqual([]);
  if (lying?.kind !== "lying_extrusion") throw new Error(`expected a lying extrusion, got ${lying?.kind}`);
  const mesh = lyingMesh(lying);
  expect(mesh.exact).toBe(true);
  let volume = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!].map((i) => [mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!]) as [number[], number[], number[]];
    volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
  }
  // The L: a 600 x 150 foot and a 450 x 150 upstand above it, 2 m long; its box would be 600 x 600 x 2000.
  expect(volume).toBeCloseTo((600 * 150 + 450 * 150) * 2000, -3);
  const box = elementsAabb(model, ["g909-l-unit"])!;
  expect([box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z].map(Math.round)).toEqual([2000, 600, 600]);
});

it("brings RF-1, a notched level rafter, in from IFC on its side with its class, its unnamed type told apart by the rafter's name", () => {
  const rafter = model.elements[PARTS_ON_SIDE_RAFTER] as PartInstance;
  expect(rafter).toMatchObject({ kind: "part", mark: "RF-1", mount: "on_side" });
  const type = model.elements[rafter.typeId] as PartTypeElement;
  expect(type.definition).toMatchObject({ familyName: "Rafter 1", typeName: "Unnamed type", category: "generic", source: { kind: "ifc", entity: "IfcMember", exportClass: { occurrence: "RAFTER" } } });
  const box = elementsAabb(model, [rafter.id])!;
  expect([box.min.x - PARTS_ON_SIDE_X0, box.min.y - PARTS_ON_SIDE_Y0, box.max.x - PARTS_ON_SIDE_X0, box.max.y - PARTS_ON_SIDE_Y0, box.max.z - box.min.z].map(Math.round)).toEqual([0, 3800, 2200, 3860, 200]);
  // Its two seats stay cut: twelve corners, not its box's four.
  const [solid, ...more] = type.definition.geometry;
  expect(more).toEqual([]);
  expect(solid).toMatchObject({ kind: "extrusion", height: 60 });
  expect(solid?.kind === "extrusion" ? solid.profile : []).toHaveLength(12);
});

it("turns the pipe out of the corner with a continuous PEX field bend", () => {
  expect(model.elements["g909-pipe-f1"]).toMatchObject({ kind: "run_fitting", family: "pipe.water.pex_bend_90", params: { r_over_d: 8 } });
});

it("reports no clash for the pipe in the L's open corner", () => withSolids(() => {
  const engine = new LintEngine();
  engine.build(model, []);
  const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.rule.startsWith("clash") && f.elementIds.some((id) => id.startsWith("g909-")));
  expect(findings).toEqual([]);
}), 60_000);

it("reports no clash for the pipe through HB-1's opening, whether or not the solid engine is loaded", async () => {
  const found = () => {
    const engine = new LintEngine();
    engine.build(model, []);
    return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.rule.startsWith("clash") && f.elementIds.includes(PARTS_ON_SIDE_HOLLOW)).map((f) => f.message);
  };
  expect(found()).toEqual([]);
  await withSolids(() => expect(found()).toEqual([]));
}, 60_000);

it("picks each part where G-909's section cuts it", () => {
  const index = buildViewPickIndex(model, model.elements[PARTS_ON_SIDE_SECTION_VIEW] as ViewElement);
  // Drawing frame: u along the cut from its start (800 mm south of the L's point), v the height above Level 1.
  const at = (y: number, z: number) => pickAt(index, { x: y + 800, y: z }, 1);
  expect(at(0, 75)).toEqual(["g909-l-unit"]); // its foot
  expect(at(225, 500)).toEqual(["g909-l-unit"]); // its upstand
  // A notched section is a mesh, and picking reads a mesh by its box, like any other: its open corner still picks it.
  expect(at(0, 400)).toEqual(expect.arrayContaining(["g909-pipe-s1"])); // the pipe in the corner
  expect(at(1500, 90)).toEqual(["g909-sleeper-1"]);
  // SL-2 turned 30°, its point at y 3500: the cut is 1600 mm back along it, so 800 mm south of its point.
  expect(at(3500 - 800, 90)).toEqual(["g909-sleeper-2"]);
});

it("draws TR-1, a transition between rectangles of different proportions, with four flat sides", async () => {
  const part = model.elements[PARTS_ON_SIDE_TRANSITION] as PartInstance;
  expect(part).toMatchObject({ typeId: PARTS_ON_SIDE_TRANSITION_TYPE, mark: "TR-1", offsetMm: 150 });
  const type = model.elements[part.typeId] as PartTypeElement;
  const cornersOf = (m: TriangleMesh) => {
    const out = new Set<string>();
    for (let i = 0; i < m.positions.length; i += 3) out.add([m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!].map((v) => Math.round(v * 100) / 100 + 0).join(","));
    return [...out].sort();
  };
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  try {
    const mesh = partMesh(type.definition);
    // The two openings' eight corners and nothing between them: two triangles to a side, two to an opening.
    expect(cornersOf(mesh)).toEqual([
      [-300, -400, 75], [-300, 400, 75], [-300, 400, 175], [-300, -400, 175],
      [300, -25, 0], [300, 325, 0], [300, 325, 250], [300, -25, 250],
    ].map((p) => p.join(",")).sort());
    expect(mesh.triangleCount).toBe(12);
    // Each side's two triangles share a plane: their normals agree.
    const sides: number[][] = [];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((d) => mesh.positions[mesh.indices[t + k]! * 3 + d]!));
      if (a![0] === b![0] && b![0] === c![0]) continue; // an opening
      const [u, v] = [b!.map((x, d) => x - a![d]!), c!.map((x, d) => x - a![d]!)];
      const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
      const l = Math.hypot(...n);
      const unit = n.map((x) => x / l);
      if (!sides.some((s) => s[0]! * unit[0]! + s[1]! * unit[1]! + s[2]! * unit[2]! > 1 - 1.5e-8)) sides.push(unit);
    }
    expect(sides).toHaveLength(4);
    // The same solid the kit's transition makes (example rect-duct-transition).
    const { mm } = units;
    const kit = parts.part("Rectangular transition", { type: "800x100-350x250", category: "duct_accessory" })
      .transition({ length: mm(600), fromWidth: mm(800), fromHeight: mm(100), toWidth: mm(350), toHeight: mm(250), offset: [mm(150), mm(0)] }).build();
    expect(cornersOf(partMesh(kit))).toEqual(cornersOf(mesh));
  } finally {
    setPartMeshProvider(null);
  }
  const box = elementsAabb(model, [PARTS_ON_SIDE_TRANSITION])!;
  expect([box.min.x - PARTS_ON_SIDE_X0, box.max.x - PARTS_ON_SIDE_X0, box.min.y - PARTS_ON_SIDE_Y0, box.max.y - PARTS_ON_SIDE_Y0, box.min.z, box.max.z].map(Math.round)).toEqual([2800, 3400, 500, 1300, 150, 400]);
});

it("hides LU-1's foot behind its own upstand in the 3D view from the north-east", () => {
  const view = model.elements[PARTS_ON_SIDE_3D_VIEW] as ViewElement;
  const { scene, frame } = buildViewScene(model, PARTS_ON_SIDE_3D_VIEW);
  const camera = cameraFrame(view.props!.camera3d!);
  // A point on LU-1, from its west end, its middle line and its base, on the view's paper.
  const paper = (x: number, y: number, z: number) => {
    const q = camera.project({ x: PARTS_ON_SIDE_X0 + x, y: PARTS_ON_SIDE_Y0 + y, z });
    return modelToPaper(frame, { x: q.u, y: q.v });
  };
  const prints = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const off = (p: { x: number; y: number }) => Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return scene.primitives.some((p) => p.kind === "line" && off(p.a) < 0.05 && off(p.b) < 0.05 && Math.abs(Math.hypot(mid.x - p.a.x, mid.y - p.a.y) + Math.hypot(mid.x - p.b.x, mid.y - p.b.y) - Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y)) < 0.05);
  };
  // The inside corner, where the foot meets the upstand, turns toward the viewer but stands behind the upstand.
  expect(prints(paper(0, 150, 150), paper(2000, 150, 150))).toBe(false);
  expect(prints(paper(0, 300, 600), paper(2000, 300, 600))).toBe(true);
  expect(prints(paper(0, 300, 0), paper(2000, 300, 0))).toBe(true);
});

it("keeps the panels' wiring space beside CP-1 and under CP-2, clear of the pipe over both", () => {
  const zone = (id: string, mounted = true) => {
    const { mount, ...asDrawn } = model.elements[id] as PartInstance;
    const [z, ...more] = partClearances(model, mounted ? { ...asDrawn, mount } : asDrawn);
    expect(more).toEqual([]);
    const [xs, ys] = [z!.corners.map((c) => c.x), z!.corners.map((c) => c.y)];
    return { face: z!.face, min: { x: Math.min(...xs), y: Math.min(...ys), z: z!.bottomMm }, max: { x: Math.max(...xs), y: Math.max(...ys), z: z!.topMm } };
  };
  const pipe = elementsAabb(model, [PARTS_ON_SIDE_PANEL_PIPE])!;
  const meets = (z: ReturnType<typeof zone>) => (["x", "y", "z"] as const).every((a) => pipe.min[a] < z.max[a] && pipe.max[a] > z.min[a]);
  const { onSide, turnedOver } = PARTS_ON_SIDE_PANELS;
  expect(zone(onSide)).toMatchObject({ face: "back", min: { x: PARTS_ON_SIDE_X0 + 3770 }, max: { x: PARTS_ON_SIDE_X0 + 3920 } });
  expect(zone(turnedOver)).toMatchObject({ face: "bottom", min: { z: 370 }, max: { z: 520 } });
  // The pipe runs through both spaces as the type is drawn, and through neither as placed.
  expect([onSide, turnedOver].map((id) => [meets(zone(id, false)), meets(zone(id))])).toEqual([[true, false], [true, false]]);
});

it("holds the plan, the section and the note on G-909, its labels clear", () => {
  const scene = JSON.stringify(buildSheetSceneFor(model, PARTS_ON_SIDE_SHEET, { projectName: "Showcase" }));
  for (const text of ["G-909", "PARTS ON THEIR SIDE", "g909-pipe-s1", "6. TR-1 TAPERS FROM 800 x 100 TO 350 x 250 MM", "7. HB-1: THE PIPE RUNS THROUGH THE OPENING", "8. IN 3D A PART HIDES ITS OWN FAR SIDE", "9. CP-1 IS ON ITS SIDE AND CP-2 TURNED OVER"]) expect(scene).toContain(text);
  expect(sheetProof(model, PARTS_ON_SIDE_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
});

it("adds no model problems: no lint finding on any G-909 element or the sheet, and nothing invalid", () => withSolids(() => {
  const engine = new LintEngine();
  engine.build(model, []);
  const g909 = (ids: readonly string[]) => ids.some((id) => id.startsWith("g909-") || id === PARTS_ON_SIDE_SHEET || id === PARTS_ON_SIDE_RAFTER);
  const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, projectName: "Showcase" }).filter((f) => g909(f.elementIds));
  expect(findings.map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
  expect(validateModel(model).filter((i) => g909(i.elementIds ?? []))).toEqual([]);
}), 60_000);

it("sits near the rest of the Showcase and keeps clear of it", () => {
  const near = (p: { x: number; y: number } | undefined) => !!p && typeof p.x === "number" && p.x > PARTS_ON_SIDE_X0 - 3000 && p.x < PARTS_ON_SIDE_X0 + 7000 && p.y > PARTS_ON_SIDE_Y0 - 3000 && p.y < PARTS_ON_SIDE_Y0 + 7000;
  const others = Object.values(model.elements).filter((el) => {
    if (el.id.startsWith("g909-") || el.id === PARTS_ON_SIDE_RAFTER) return false;
    const r = el as { position?: { x: number; y: number }; outline?: readonly { x: number; y: number }[]; start?: { x: number; y: number }; end?: { x: number; y: number } };
    return [r.position, r.start, r.end, ...(r.outline ?? [])].some(near);
  });
  expect(others.map((el) => el.id)).toEqual([]);
  // Beside the S-505 footings and the M-212 rooftop units, not tens of metres out.
  expect(PARTS_ON_SIDE_X0).toBeGreaterThan(330_000);
  expect(PARTS_ON_SIDE_X0).toBeLessThan(440_000);
  expect(PARTS_ON_SIDE_Y0).toBeLessThan(400_000);
});
