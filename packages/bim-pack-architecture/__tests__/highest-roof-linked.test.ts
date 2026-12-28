/**
 * @jest-environment node
 *
 * The highest roof over a point, ours or a linked model's. A linked roof that was imported here is left out only when
 * the import record names it; where the two stand says nothing.
 */
import { highestRoofAt as readHighest, type BimElement, type HighestRoof, type LinkedSurfaceElement, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_PACK, ROOF_KIND } from "../src";

const SET = PackSet.create([ARCHITECTURE_PACK]);
const highestRoofAt = (...args: Parameters<typeof readHighest>): HighestRoof => withPackSet(SET, () => readHighest(...args));
const highestRoofTopAt = (...args: Parameters<typeof readHighest>) => highestRoofAt(...args).top?.topMm ?? null;

const AT = { x: 500, y: 500 };
const roofAt = (z: number, extra: Partial<LinkedSurfaceElement> = {}): LinkedSurfaceElement => ({
  globalId: "roof-guid", name: "Roof", kind: "roof", ifcClass: "IFCROOF", box: [0, 0, z - 200, 1000, 1000, z],
  trianglesMm: [0, 0, z, 1000, 0, z, 1000, 1000, z, 0, 0, z, 1000, 1000, z, 0, 1000, z], ...extra,
});
const link = (elements: readonly LinkedSurfaceElement[], extra: Partial<LinkedSurfaceSource> = {}): LinkedSurfaceSource => ({ linkId: "arch", versionId: "v1", modelId: "v1", label: "Architect", elements, ...extra });
const bounds = { trianglesMm: undefined };

/** Our own flat roof with its top at `topMm`, and what its import record says. */
function own(topMm: number, provenance?: Record<string, unknown>): Pick<ModelState, "elements"> {
  const level = { kind: "level", id: "L1", name: "Level 1", elevationMm: 0 };
  const roof = {
    id: "own-roof", kind: ROOF_KIND, version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "*", discipline: "architecture" }, levelId: "L1",
    outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }], thicknessMm: 200, baseOffsetMm: topMm - 200, ...(provenance ? { provenance } : {}),
  };
  return { elements: { L1: level, "own-roof": roof } as unknown as Record<string, BimElement> };
}

test("this fixture's own roof is read", () => {
  expect(highestRoofTopAt(own(3000), AT)).toBeCloseTo(3000, 3);
});

test.each([[3000, 4000, 4000], [4000, 3000, 4000]])("ours at %i and a linked one at %i: the top is %i", (ours, theirs, top) => {
  expect(highestRoofTopAt(own(ours), AT, [link([roofAt(theirs)])])).toBeCloseTo(top, 3);
});

test("a roof known only by its bounds is never a measured top, and is dropped below one", () => {
  expect(highestRoofAt(own(3000), AT, [link([roofAt(4000, bounds)])])).toMatchObject({ top: { topMm: 3000, linked: null }, unmeasured: { topMm: 4000, linked: { globalId: "roof-guid" } } });
  expect(highestRoofAt(own(3000), AT, [link([roofAt(2500, bounds)])]).unmeasured).toBeNull();
});

test("faces with nothing at the point are no roof there, though its bounds hold the point", () => {
  const half = roofAt(4000, { trianglesMm: [0, 0, 4000, 400, 0, 4000, 0, 400, 4000] });
  expect(highestRoofAt({ elements: {} }, AT, [link([half])])).toEqual({ top: null, unmeasured: null });
});

describe("a linked roof that came into this model as a roof", () => {
  const imported = { ifcGlobalId: "roof-guid", source: "v1", ifcReferenceId: "arch" };
  const linkedCounts = (provenance: Record<string, unknown> | undefined, source = link([roofAt(4000)])) => highestRoofAt(own(3000, provenance), AT, [source]).top?.linked != null;

  test("ours speaks for it when the record names this link, version and GlobalId", () => {
    expect(linkedCounts(imported)).toBe(false);
    expect(linkedCounts({ ...imported, ifcGlobalId: "whole-roof", ifcPartGlobalIds: ["roof-guid"] })).toBe(false);
  });

  test.each([
    ["no record, though it stands in the same place", undefined],
    ["another product", { ...imported, ifcGlobalId: "other" }],
    ["another version of the file", { ...imported, source: "v0" }],
    ["another link", { ...imported, ifcReferenceId: "structure" }],
    ["no link", { ifcGlobalId: "roof-guid", source: "v1" }],
  ])("%s: both count", (_what, provenance) => {
    expect(linkedCounts(provenance)).toBe(true);
  });
});

test("a lookup in a 50,000-element link reads only the roofs near the point after the first", () => {
  let reads = 0;
  const elements = Array.from({ length: 50_000 }, (_, i): LinkedSurfaceElement => {
    const x = (i % 250) * 1000, y = Math.floor(i / 250) * 1000, roof = i % 50 === 0;
    return {
      globalId: `el-${i}`, name: "El", ifcClass: roof ? "IFCROOF" : "IFCWALL", kind: roof ? "roof" : "wall",
      get box() { reads += 1; return [x, y, 0, x + 1000, y + 1000, 3000] as const; },
    };
  });
  const source = link(elements);
  const model = { elements: {} };
  expect(highestRoofAt(model, AT, [source]).unmeasured?.linked?.globalId).toBe("el-0");
  expect(reads).toBeLessThanOrEqual(1002);
  reads = 0;
  for (let i = 0; i < 1000; i++) highestRoofAt(model, { x: 500 + (i % 5) * 50_000, y: 500 + i * 100 }, [source]);
  expect(reads).toBeLessThanOrEqual(1000);
});
