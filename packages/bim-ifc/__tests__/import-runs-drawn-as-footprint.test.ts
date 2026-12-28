/**
 * @jest-environment node
 *
 * A rectangular duct drawn as a box comes in along the edge of the box that is the length the file states for it.
 * Revit draws a level rectangular duct as its plan footprint pushed up by its depth (a 14 m duct as a 14,425 by 300
 * rectangle pushed up 300; a duct shorter than it is wide as a 100 by 300 one), a short riser as its side pushed
 * across, and a sloped duct as its side pushed level. A short upright piece whose stated length is the push still
 * stands up, as does one with no stated length (read as drawn, as before). A stated length that is no edge of the box
 * leaves it linked, with the reason, rather than coming in pointing the wrong way.
 *
 * Fails before the fix: the level duct came in as a 300 mm riser 4,000 mm wide (and, before the review fix, the
 * short level duct as a riser, the riser level and the sloped duct level).
 */
import type { RunSegment } from "@permitzip/bim-kernel";
import type { IfcText } from "./i9-fixtures";
import { linkedReasons, plan, start } from "./revit-mep-fixtures";

const SUPPLY = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" };

/** A duct whose body is an `x` by `y` rectangle (centred at `centre` in plan) pushed up `up` from `z`, with its stated length. */
function boxDuct(t: IfcText, name: string, centre: readonly [number, number], z: number, x: number, y: number, up: number, lengthMm?: number): number {
  const shape = t.body([t.extrude(t.rect(x, y, centre), up, t.axis3([0, 0, z]))]);
  const id = t.product("Level 1", "IFCDUCTSEGMENT", name, [0, 0, 0], shape, "$");
  t.pset("Mechanical", [id], SUPPLY);
  if (lengthMm !== undefined) dimension(t, id, lengthMm);
  return id;
}

/** A duct drawn as an `x` by `y` rectangle at `at`, its x along `xDir`, pushed `depth` along `push` (square to both), with its stated length. */
function turnedBox(t: IfcText, name: string, at: readonly [number, number, number], push: readonly [number, number, number], xDir: readonly [number, number, number], x: number, y: number, depth: number, lengthMm: number): number {
  const id = t.product("Level 1", "IFCDUCTSEGMENT", name, [0, 0, 0], t.body([t.extrude(t.rect(x, y), depth, t.axis3(at, push, xDir))]), "$");
  t.pset("Mechanical", [id], SUPPLY);
  dimension(t, id, lengthMm);
  return id;
}

const rounded = (v: { x: number; y: number; z: number }) => ({ x: Math.round(v.x * 10) / 10, y: Math.round(v.y * 10) / 10, z: Math.round(v.z * 10) / 10 });
const roundedSize = (size: RunSegment["size"]) => (size.shape === "rect" ? { shape: "rect", width: Math.round(size.width), height: Math.round(size.height) } : size);
const BOX_REASON = "it is drawn as a box, and the length the file states is none of its edges";

const runs = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => ({ start: r.start, end: r.end, size: r.size }));

describe("a rectangular duct drawn as a box", () => {
  it("lies along its footprint when its stated length is the footprint's long side, and stands up when it is the push", () => {
    const t = start();
    boxDuct(t, "Level duct", [2000, 0], 3000, 4000, 400, 300, 4000);
    boxDuct(t, "Short riser", [0, 3000], 3000, 600, 400, 300, 300);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(runs(p)).toEqual([
      { start: { x: 0, y: 0, z: 3150 }, end: { x: 4000, y: 0, z: 3150 }, size: { shape: "rect", width: 400, height: 300 } },
      { start: { x: 0, y: 3000, z: 3000 }, end: { x: 0, y: 3000, z: 3300 }, size: expect.objectContaining({ shape: "rect" }) },
    ]);
  });

  it("with no stated length it stands up as drawn; with a stated length that is neither, it stays linked and says why", () => {
    const t = start();
    boxDuct(t, "Unsaid", [0, 0], 3000, 600, 400, 300);
    boxDuct(t, "Neither", [2000, 2000], 3000, 4000, 400, 300, 2500);
    const p = plan(t);
    expect(runs(p)).toEqual([{ start: { x: 0, y: 0, z: 3000 }, end: { x: 0, y: 0, z: 3300 }, size: expect.objectContaining({ shape: "rect" }) }]);
    expect(linkedReasons(p)).toEqual([BOX_REASON]);
  });

  it("lies along the short side of its footprint when that is its stated length (a duct shorter than it is wide)", () => {
    const t = start();
    boxDuct(t, "Short level duct", [0, 0], 3000, 100, 300, 300, 100);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(runs(p)).toEqual([{ start: { x: -50, y: 0, z: 3150 }, end: { x: 50, y: 0, z: 3150 }, size: { shape: "rect", width: 300, height: 300 } }]);
  });

  it("stands up along a side pushed across, and slopes along a sloped side pushed level, when that side is its stated length", () => {
    const t = start();
    // A riser 256 high, drawn as its 256 by 300 side (256 up) pushed 300 east.
    turnedBox(t, "Riser", [0, 0, 3000], [1, 0, 0], [0, 0, 1], 256, 300, 300, 256);
    // A 45° duct 434.6 long, drawn as its 434.6 by 300 side (434.6 up the slope, northwards) pushed 300 east.
    const a = Math.SQRT1_2;
    turnedBox(t, "Sloped", [0, 5000, 3000], [1, 0, 0], [0, a, a], 434.6, 300, 300, 434.6);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    const got = p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => ({ start: rounded(r.start), end: rounded(r.end), size: roundedSize(r.size) }));
    const h = Math.round(217.3 * a * 10) / 10;
    expect(got).toEqual([
      { start: { x: 150, y: 0, z: 2872 }, end: { x: 150, y: 0, z: 3128 }, size: { shape: "rect", width: 300, height: 300 } },
      { start: { x: 150, y: 5000 - h, z: 3000 - h }, end: { x: 150, y: 5000 + h, z: 3000 + h }, size: { shape: "rect", width: 300, height: 300 } },
    ]);
  });
});

const real = (value: number): string => Number.isInteger(value) ? `${value}.` : String(value);

function quantityLength(t: IfcText, id: number, value: number, unit?: number): void {
  const q = t.add("IFCQUANTITYLENGTH", `'Length',$,${unit ? "#" + unit : "$"},${real(value)},$`);
  const set = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Qto_DuctSegmentBaseQuantities',$,$,(#${q})`);
  t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${set}`);
}

function lengthSet(t: IfcText, name: string, mm: number): number {
  const prop = t.add("IFCPROPERTYSINGLEVALUE", `'Length',$,IFCLENGTHMEASURE(${real(mm)}),$`);
  return t.add("IFCPROPERTYSET", `${t.guid()},$,'${name}',$,(#${prop})`);
}

function dimension(t: IfcText, id: number, mm: number, name = "Dimensions"): void {
  t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${lengthSet(t, name, mm)}`);
}

it.each(["Pset_DuctSegmentTypeCommon", "Pset_FlowSegmentDuctSegment", "Pset_FlowSegmentPipeSegment"])(
  "reads a level footprint from Revit IFC2X3 %s even without a Dimensions set", (name) => {
    const t = start();
    const duct = boxDuct(t, "Level duct", [1000, 0], 3000, 2000, 400, 300);
    const prop = t.add("IFCPROPERTYSINGLEVALUE", "'Length',$,IFCPOSITIVELENGTHMEASURE(2000.),$");
    const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'${name}',$,(#${prop})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${duct}),#${set}`);
    expect(runs(plan(t))).toEqual([{ start: { x: 0, y: 0, z: 3150 }, end: { x: 2000, y: 0, z: 3150 }, size: { shape: "rect", width: 400, height: 300 } }]);
  },
);

it("keeps a duct linked when IFC2X3 segment sets disagree on its axis", () => {
  const t = start();
  const duct = boxDuct(t, "Contradictory", [1000, 0], 3000, 2000, 400, 300);
  dimension(t, duct, 2000, "Pset_DuctSegmentTypeCommon");
  dimension(t, duct, 300, "Pset_FlowSegmentDuctSegment");
  expect(linkedReasons(plan(t))).toEqual(["its shape is a run with conflicting lengths in the file"]);
});

it.each([false, true])("keeps contradictory peer lengths linked regardless of order (reversed %s)", (reverse) => {
  const t = start();
  const metres = t.add("IFCSIUNIT", "*,.LENGTHUNIT.,$,.METRE.");
  // On this box the first length makes a horizontal duct, the second a riser.
  const quantity = boxDuct(t, "Quantities", [2000, 0], 3000, 4000, 400, 300);
  const aliases = boxDuct(t, "Aliases", [2000, 1000], 3000, 4000, 400, 300);
  const duplicate = boxDuct(t, "Repeated", [2000, 2000], 3000, 4000, 400, 300);
  for (const mm of reverse ? [300, 4000] : [4000, 300]) {
    quantityLength(t, quantity, mm === 4000 ? 4 : mm, mm === 4000 ? metres : undefined);
    dimension(t, aliases, mm, mm === 300 ? "PSet_Revit_Dimensions" : "Dimensions");
    dimension(t, duplicate, mm);
  }
  // A lower-priority property cannot settle a conflict in the base quantities.
  dimension(t, quantity, 4000);
  const p = plan(t);
  expect(runs(p)).toEqual([]);
  expect(linkedReasons(p)).toEqual(Array(3).fill("its shape is a run with conflicting lengths in the file"));
});

it("accepts equivalent quantities, prefers them over Dimensions, and honors an occurrence override", () => {
  const t = start();
  const metres = t.add("IFCSIUNIT", "*,.LENGTHUNIT.,$,.METRE.");
  const q = boxDuct(t, "Base quantity", [2000, 0], 3000, 4000, 400, 300, 300);
  quantityLength(t, q, 4, metres);
  quantityLength(t, q, 4000);
  dimension(t, q, 400, "PSet_Revit_Dimensions");
  const own = boxDuct(t, "Occurrence", [2000, 1000], 3000, 4000, 400, 300, 4000);
  const type = t.add("IFCDUCTSEGMENTTYPE", `${t.guid()},$,'Duct',$,$,(#${lengthSet(t, "Dimensions", 300)}),$,$,$,.RIGIDSEGMENT.`);
  t.add("IFCRELDEFINESBYTYPE", `${t.guid()},$,$,$,(#${own}),#${type}`);
  const p = plan(t);
  expect(linkedReasons(p)).toEqual([]);
  expect(runs(p).map(r => r.end.x - r.start.x)).toEqual([4000, 4000]);
});

it("uses an actual base quantity before Dimensions, resolving the quantity's own length unit", () => {
  const t = start();
  const metres = t.add("IFCSIUNIT", "*,.LENGTHUNIT.,$,.METRE.");
  const wrong = t.add("IFCSIUNIT", "*,.AREAUNIT.,$,.SQUARE_METRE.");
  quantityLength(t, boxDuct(t, "Only quantity", [2000, 0], 3000, 4000, 400, 300), 4000);
  quantityLength(t, boxDuct(t, "Metres", [2000, 1000], 3000, 4000, 400, 300, 300), 4, metres);
  quantityLength(t, boxDuct(t, "No length unit", [2000, 2000], 3000, 4000, 400, 300, 4000), 300, wrong);
  const p = plan(t);
  expect(linkedReasons(p)).toEqual([]);
  expect(runs(p)).toEqual([0, 1000, 2000].map((y) => ({
    start: { x: 0, y, z: 3150 }, end: { x: 4000, y, z: 3150 }, size: { shape: "rect", width: 400, height: 300 },
  })));
});

it.each([false, true])("takes a faced box axis only from agreeing base quantities (conflict %s)", (conflict) => {
  const t = start();
  const corners = [3000, 3300].flatMap(z => [[0, 0], [4000, 0], [4000, 400], [0, 400]].map(([x, y]) => t.pt(x!, y!, z)));
  const faces = [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]].map(ids => {
    const loop = t.add("IFCPOLYLOOP", `(${ids.map(i => "#" + corners[i]).join(",")})`);
    return "#" + t.add("IFCFACE", `(#${t.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  const solid = t.add("IFCFACETEDBREP", `#${t.add("IFCCLOSEDSHELL", `(${faces.join(",")})`)}`);
  const id = t.product("Level 1", "IFCDUCTSEGMENT", "Box", [0, 0, 0], t.body([solid], "Body", "Brep"), "$");
  t.pset("Mechanical", [id], SUPPLY);
  quantityLength(t, id, 4000);
  if (conflict) quantityLength(t, id, 300);
  const p = plan(t);
  if (conflict) {
    expect(runs(p)).toEqual([]);
    expect(linkedReasons(p)).toEqual(["its shape is a run with conflicting lengths in the file"]);
    return;
  }
  expect(linkedReasons(p)).toEqual([]);
  expect(runs(p)).toHaveLength(1);
  const run = runs(p)[0]!;
  expect([run.start, run.end]).toEqual(expect.arrayContaining([{ x: 0, y: 200, z: 3150 }, { x: 4000, y: 200, z: 3150 }]));
  expect(run.size).toEqual({ shape: "rect", width: 400, height: 300 });
});
