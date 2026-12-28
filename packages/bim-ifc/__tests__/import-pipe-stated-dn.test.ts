/**
 * @jest-environment node
 *
 * A metric file states a pipe's nominal diameter as its DN in millimetres (100 for DN100, the 4 in size), where this
 * model stores the inch size (101.6). A stated DN is the listed size it names, when the pipe is drawn as wide as that
 * size is. One drawn another width, one no listed size has, or one that is the pipe's outside diameter (copper and
 * plastic are often sold by it) stays linked, and the reason is true.
 *
 * Fails before the fix: every such pipe stayed linked, as a size "this model doesn't list".
 */
import type { RunSegment } from "@permitzip/bim-kernel";
import type { IfcText } from "./i9-fixtures";
import { linkedReasons, material, plan, segment, start } from "./revit-mep-fixtures";

const COLD = { "System Classification": "Domestic Cold Water", "System Name": "Cold 1" };
const unlisted = (product: string) => expect.stringMatching(new RegExp(`^its stated nominal diameter isn't one this model lists for ${product}`));
const WIDTH = "its stated nominal diameter doesn't match how wide the file draws it";
const OUTSIDE = "its stated nominal diameter is the outside diameter it is drawn with, so it doesn't say which nominal size it is";

/** `revit`: the material is only in the pipe's own Revit properties, not an IFC material. */
function pipe(name: string, outsideMm: number, nominal: string, unit?: (t: IfcText) => number, revit = false) {
  const t = start();
  const a = segment(t, "IFCPIPESEGMENT", "Pipe", [0, 0, 3000], [3000, 0, 3000], { r: outsideMm / 2 });
  t.pset("Mechanical", [a.id], revit ? { ...COLD, Material: name } : COLD);
  if (!revit) material(t, name, [a.id]);
  const prop = t.add("IFCPROPERTYSINGLEVALUE", `'NominalDiameter',$,IFCPOSITIVELENGTHMEASURE(${nominal}),${unit ? `#${unit(t)}` : "$"}`);
  const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_PipeSegmentTypeCommon',$,(#${prop})`);
  t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${a.id}),#${set}`);
  return plan(t);
}
const inches = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => (r.size.shape === "pipe" ? Number((r.size.nominalMm / 25.4).toFixed(6)) : null));

it.each([[15, 21.336, 0.5], [20, 26.67, 0.75], [25, 33.401, 1], [32, 42.164, 1.25], [40, 48.26, 1.5], [50, 60.325, 2], [65, 73.025, 2.5], [80, 88.9, 3], [100, 114.3, 4], [150, 168.275, 6]])("steel stated as %s mm and drawn %s mm wide is the %s in size", (dn, outsideMm, size) => {
  const p = pipe("Steel", outsideMm, `${dn}.`);
  expect(linkedReasons(p)).toEqual([]);
  expect(inches(p)).toEqual([size]);
});

it("reads a DN stated in metres, and still reads an inch size stated in millimetres", () => {
  const metres = pipe("Steel", 114.3, "0.1", (t) => t.add("IFCSIUNIT", "*,.LENGTHUNIT.,$,.METRE."));
  expect(inches(metres)).toEqual([4]);
  expect(inches(pipe("Steel", 114.3, "101.6"))).toEqual([4]);
});

it("reads a DN on a pipe whose material only its Revit properties give", () => {
  expect(inches(pipe("Carbon Steel", 114.3, "100.", undefined, true))).toEqual([4]);
});

it.each([["Copper", 15, 15.875, 0.5], ["Copper", 20, 22.225, 0.75], ["Copper", 50, 53.975, 2], ["CPVC", 25, 28.575, 1], ["PVC", 100, 114.3, 4]] as const)("%s stated as %s mm and drawn %s mm wide is the %s in size", (name, dn, outsideMm, size) => {
  const p = pipe(name, outsideMm, `${dn}.`);
  expect(linkedReasons(p)).toEqual([]);
  expect(inches(p)).toEqual([size]);
});

it.each([
  // A DN drawn as another size, and one drawn as wide as its DN.
  ["Steel", 100, 88.9, WIDTH],
  ["Steel", 80, 114.3, WIDTH],
  ["Steel", 100, 100, OUTSIDE],
  // A tube sold by its outside diameter: 15 is not DN15 here, though the ½ in tube is only 0.9 mm wider.
  ["Copper", 15, 15, OUTSIDE],
  ["Copper", 28, 28, unlisted("Copper")],
  ["Copper", 22, 22.225, unlisted("Copper")],
  ["PVC", 110, 110, unlisted("PVC")],
  ["PVC", 100, 110, WIDTH],
  // No size at all, and one that is close to a DN.
  ["Steel", 77, 88.9, unlisted("Steel")],
  ["Steel", 99, 114.3, unlisted("Steel")],
] as const)("%s stated as %s mm and drawn %s mm wide stays linked with a true reason", (name, stated, outsideMm, reason) => {
  const p = pipe(name, outsideMm, `${stated}.`);
  expect(inches(p)).toEqual([]);
  expect(linkedReasons(p)).toEqual([reason]);
});

it.each([[15, 12.7, 12.7], [20, 19.05, 19.05], [25, 25.4, 25.4]])("copper stated as %s mm and drawn at its inch size, %s mm, waits for the same size review a DN label gets", (dn, drawnMm, nominalMm) => {
  const p = pipe("Copper", drawnMm, `${dn}.`);
  expect(inches(p)).toEqual([]);
  expect(linkedReasons(p)).toEqual([WIDTH]);
  expect(p.report.pipeSizeReview?.groups).toEqual([expect.objectContaining({ nominalMm })]);
});
