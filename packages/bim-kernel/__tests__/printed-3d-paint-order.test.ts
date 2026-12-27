/**
 * @jest-environment node
 *
 * Shaded 3D views as they print: the nearest surface is the one on top on
 * paper. A mat on a wide floor isn't covered by the floor, and two blocks
 * that pass through each other each show on their own side.
 *
 * Fails on the previous code, which filled whole faces in the order of one
 * depth each.
 */
import { buildSheetSceneFor, buildViewScene, cameraFrame, isKind, modelToPaper, sheetProof, type CropBox3d, type ModelState, type Primitive, type Vec2, type View3dCamera } from "../src";
import * as order from "../src/drawing/paint-order";
import { twoLevels, type Log } from "./a13a-fixtures";

type P3 = { x: number; y: number; z: number };
type Fill = Extract<Primitive, { kind: "fill" }>;
const p = (x: number, y: number, z: number): P3 => ({ x, y, z });
const CAMERA: View3dCamera = { eye: p(-30_000, -40_000, 40_000), target: p(20_000, 15_000, 0), up: p(0, 0, 1), fovDeg: 45, orthoHeightMm: 40_000 };
const cropBox = (min: P3, max: P3): CropBox3d => ({
  center: p((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2),
  halfSize: p((max.x - min.x) / 2, (max.y - min.y) / 2, (max.z - min.z) / 2),
  rotationDeg: 0,
});

const box = (typeId: string, size: readonly [number, number, number]) => ({
  typeId,
  definition: { familyName: typeId, typeName: "Made up", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, 0, size[2] / 2], size }], symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }], tagFields: ["mark"], source: { kind: "script" } },
});

/** The fill on top at a point of the paper. */
function onTop(fills: readonly Fill[], at: Vec2): Fill | undefined {
  return [...fills].reverse().find(({ points }) => {
    let winding = 0;
    points.forEach((a, i) => {
      const b = points[(i + 1) % points.length]!;
      if (a.y <= at.y !== b.y <= at.y && at.x < a.x + ((at.y - a.y) / (b.y - a.y)) * (b.x - a.x)) winding += b.y > a.y ? 1 : -1;
    });
    return winding !== 0;
  });
}
function printed(m: ModelState) {
  const view = m.elements["v"];
  if (!view || !isKind(view, "view")) throw new Error("no view");
  const { scene, frame } = buildViewScene(m, "v");
  const cam = cameraFrame(CAMERA);
  const fills = scene.primitives.filter((q): q is Fill => q.kind === "fill");
  return { fills, greyAt: (q: P3) => { const d = cam.project(q); return onTop(fills, modelToPaper(frame, { x: d.u, y: d.v }))?.grey; } };
}
const shadedView = (m: Log, crop: CropBox3d) => {
  m.ok({ type: "create_3d_view", viewId: "v", name: "Shaded", camera: CAMERA, cropBox: crop });
  m.ok({ type: "set_view_properties", viewId: "v", props: { visualStyle: "shaded" } });
};
const floor = (m: Log, outline: readonly Vec2[]) => m.ok({ type: "create_element", kind: "slab", elementId: "floor", levelId: "L1", placement: { kind: "area", outline: [...outline] }, size: { thicknessMm: 150 } });

const MATS = [[9500, 7500], [9500, 22_000], [29_000, 7500], [29_000, 22_000]] as const;
function matsOnFloor(): Log {
  const m = twoLevels("paint-order");
  floor(m, [{ x: 0, y: 0 }, { x: 42_000, y: 0 }, { x: 42_000, y: 30_000 }, { x: 0, y: 30_000 }]);
  m.ok({ type: "save_part_types", label: "Made-up mat", types: [box("t.mat", [16_000, 12_000, 50])] });
  for (const [i, [x, y]] of MATS.entries()) m.ok({ type: "place_part", partId: `mat-${i}`, typeId: "t.mat", levelId: "L1", position: { x, y } });
  shadedView(m, cropBox(p(-1000, -1000, -500), p(43_000, 31_000, 3000)));
  return m;
}

/** A long low block and a tall thin one, crossed at a right angle. */
function crossedBlocks(): Log {
  const m = twoLevels("crossing");
  m.ok({ type: "save_part_types", label: "Made-up blocks", types: [box("t.long", [30_000, 6000, 1000]), box("t.tall", [600, 20_000, 4000])] });
  for (const id of ["long", "tall"]) m.ok({ type: "place_part", partId: id, typeId: `t.${id}`, levelId: "L1", position: { x: 20_000, y: 15_000 } });
  shadedView(m, cropBox(p(0, 0, -500), p(42_000, 31_000, 5000)));
  return m;
}

describe("a shaded 3D view on paper", () => {
  test("mats on a wide floor print whole", () => {
    const { greyAt } = printed(matsOnFloor().head);
    const bare = greyAt(p(19_000, 15_000, 0));
    const mats = new Set<number | undefined>();
    for (const [cx, cy] of MATS) for (const dx of [-7500, -3000, 0, 3000, 7500]) for (const dy of [-5500, -2000, 0, 2000, 5500]) mats.add(greyAt(p(cx + dx, cy + dy, 50)));
    expect(bare).toBeDefined();
    expect([...mats]).toHaveLength(1);
    // Each is as light as its own color: a mat's tan is a little darker than the floor's concrete.
    expect([...mats][0]).toBeLessThan(bare! - 0.05);
  });

  test("the top of an L-shaped floor is one fill, with no seams to print as hairlines", () => {
    const m = twoLevels("one-fill");
    floor(m, [{ x: 0, y: 0 }, { x: 20_000, y: 0 }, { x: 20_000, y: 8000 }, { x: 8000, y: 8000 }, { x: 8000, y: 20_000 }, { x: 0, y: 20_000 }]);
    shadedView(m, cropBox(p(-1000, -1000, -500), p(21_000, 21_000, 3000)));
    const { fills, greyAt } = printed(m.head);
    const top = greyAt(p(4000, 4000, 0));
    expect(top).toBeDefined();
    expect([greyAt(p(18_000, 4000, 0)), greyAt(p(4000, 18_000, 0))]).toEqual([top, top]);
    expect(fills.filter((f) => f.grey === top)).toHaveLength(1);
  });

  test("two blocks through each other each show on their own side of the join", () => {
    const { greyAt } = printed(crossedBlocks().head);
    const top = greyAt(p(6000, 15_000, 1000));
    const west = greyAt(p(19_700, 6000, 500));
    expect(west).not.toBe(top);
    // West of the tall block, right up to it, the long block's top; above that, the tall block's west side.
    expect([greyAt(p(12_000, 13_000, 1000)), greyAt(p(19_000, 15_000, 1000)), greyAt(p(19_600, 12_500, 1000)), greyAt(p(19_600, 17_500, 1000))]).toEqual([top, top, top, top]);
    expect([greyAt(p(19_700, 13_000, 1200)), greyAt(p(19_700, 15_000, 1500)), greyAt(p(19_700, 17_000, 3500))]).toEqual([west, west, west]);
  });

  test("Print Proof names a view whose surfaces could not all be put in order", () => {
    const m = crossedBlocks();
    m.ok({ type: "create_sheet", sheetId: "s", number: "A-1", name: "Shaded" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 400, y: 300 } });
    const unordered = () => sheetProof(m.head, "s").findings.filter((f) => f.kind === "faces_unordered");
    expect(unordered()).toEqual([]);
    const paintOrder = order.paintOrder;
    const nothing = jest.spyOn(order, "paintOrder").mockImplementation((faces, scale) => paintOrder(faces, scale, { comparisons: [0, 0], cuts: [0, 0] }));
    try {
      m.ok({ type: "set_view_properties", viewId: "v", props: { visualStyle: "shaded_edges" } });
      expect(unordered()).toEqual([expect.objectContaining({ ids: ["v"], viewId: "v", message: expect.stringMatching(/hidden line/) })]);
      // The sheet still prints: both blocks, each with its top and the two sides that face the viewer.
      expect(buildSheetSceneFor(m.head, "s", { projectName: "" }).primitives.filter((q) => q.kind === "fill").length).toBeGreaterThanOrEqual(6);
    } finally {
      nothing.mockRestore();
    }
  });
});
