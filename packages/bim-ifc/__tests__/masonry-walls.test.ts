/**
 * @jest-environment node
 *
 * Showcase S-633's masonry in an IFC file: each wall carries every unit, bar and tie the model draws, where it draws
 * them, on a stepped footing and on another masonry wall.
 */
import { danglingReferences, exportIfc, readIfcSource, readStep } from "../src";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { masonrySolids, masonryWallOf } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../../bim-first-party/src/seed/showcase";
import { MASONRY_SUPPORTS_IDS as ids } from "../../bim-first-party/src/seed/showcase-masonry-supports";

interface P3 { readonly x: number; readonly y: number; readonly z: number }
const box = (points: readonly P3[]): number[] => (["x", "y", "z"] as const).flatMap((k) => {
  let low = Infinity, high = -Infinity;
  for (const p of points) { low = Math.min(low, p[k]); high = Math.max(high, p[k]); }
  return [low, high];
});

describe("masonry walls in an IFC file", () => {
  const model = createShowcaseDemoModel("ifc-s633");
  const out = exportIfc({ model, project: { id: "p", name: "Masonry" }, timeStamp: "2026-12-26T00:00:00" });
  const products = readIfcSource(out.text, { sourceId: "v1", label: "Masonry", disciplines: ["structure"] }).products;

  it("refers to nothing that is missing", () => {
    expect(danglingReferences(readStep(out.text))).toEqual([]);
  });

  it.each(ids.masonry.map((id) => [id]))("writes %s piece for piece where it is drawn", (id) => {
    const el = model.elements[id]!;
    const drawn = withModelStatePacks(model, () => masonrySolids(masonryWallOf(model.elements, el, "imperial")!));
    // The sheet's walls are on the ground level, at zero.
    const want = box(drawn.flatMap((s) => s.outline.flatMap((q) => [s.z0, s.z1].map((z) => ({ x: q.x, y: q.y, z })))));
    const written = products.filter((p) => p.entity === "IfcElementAssembly" && p.geometry.extrusions.length === drawn.length)
      .map((p) => box(p.geometry.extrusions.flatMap((x) => x.base.flatMap((q) => [q, { x: q.x + x.along.x, y: q.y + x.along.y, z: q.z + x.along.z }]))));
    expect(drawn.length).toBeGreaterThan(100);
    expect(written).toContainEqual(want.map((v) => expect.closeTo(v, 1)));
  });
});
