/**
 * @jest-environment node
 *
 * A space with no body, only a bounding box and a footprint (ArchiCAD writes zones this way): the footprint is the
 * room's outline as the file draws it, so the room converts with that outline, exactly as if the file had extruded
 * it. A footprint that isn't one closed outline inside its box isn't trusted: the space stays linked as a box. Synthetic
 * STEP only.
 *
 * Fails on main: every such space stayed linked as "its outline is a box only".
 */
import type { Room } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P2 = readonly [number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Spaces", disciplines: ["architecture"] };

/** An L-shaped room, as Schependomlaan's bathroom "3.08" is drawn: its box starts 845 below the placement. */
const L: P2[] = [[0, 0], [420, 0], [420, -845], [1637, -845], [1637, 290], [2782, 290], [2782, 2105], [0, 2105]];
type Box = { readonly corner: readonly [number, number, number]; readonly size: readonly [number, number, number] };
const BOX: Box = { corner: [0, -845, 0], size: [2782, 2950, 2620] };

function polyline(f: IfcText, points: readonly P2[], closed = true): number {
  const ids = points.map(([x, y]) => f.pt(x, y));
  return f.add("IFCPOLYLINE", `(${[...ids, ...(closed ? [ids[0]] : [])].map((id) => `#${id}`).join(",")})`);
}

/** The same outline as an IfcIndexedPolyCurve with one explicit line segment through every point, back to the first when closed. */
function indexedCurve(f: IfcText, points: readonly P2[], closed = true): number {
  const list = f.add("IFCCARTESIANPOINTLIST2D", `(${points.map(([x, y]) => `(${x}.,${y}.)`).join(",")})`);
  const run = [...points.keys(), ...(closed ? [0] : [])].map((i) => i + 1).join(",");
  return f.add("IFCINDEXEDPOLYCURVE", `#${list},(IFCLINEINDEX((${run}))),.F.`);
}

/** A space whose shape is a Box and a FootPrint representation, no Body. */
function boxAndFootprint(f: IfcText, name: string, at: readonly [number, number, number], footprint: number | null, box: Box = BOX): number {
  const [cx, cy, cz] = box.corner;
  const [dx, dy, dz] = box.size;
  const bbox = f.add("IFCBOUNDINGBOX", `#${f.pt(cx, cy, cz)},${dx}.,${dy}.,${dz}.`);
  const reps = [f.add("IFCSHAPEREPRESENTATION", `#${f.context},'Box','BoundingBox',(#${bbox})`)];
  if (footprint !== null) reps.push(f.add("IFCSHAPEREPRESENTATION", `#${f.context},'FootPrint','GeometricCurveSet',(#${f.add("IFCGEOMETRICCURVESET", `(#${footprint})`)})`));
  const shape = f.add("IFCPRODUCTDEFINITIONSHAPE", `$,$,(${reps.map((r) => `#${r}`).join(",")})`);
  return f.product("Level 1", "IFCSPACE", name, at, shape, ".ELEMENT.,.INTERNAL.,$");
}

function rooms(plan: ReturnType<typeof importIfc>) {
  return plan.records.filter((r): r is Room => r.kind === "room").map((r) => ({ number: r.number, outline: r.outline, areaSqM: r.areaSqM }));
}

function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

function start(): IfcText {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  return f;
}

describe("a space drawn as a box and a footprint", () => {
  it("converts with the footprint as its outline, exactly as the same room extruded", () => {
    const want = start();
    want.product("Level 1", "IFCSPACE", "3.08", [8845, 18941, 0], want.body([want.extrude(want.polygon(L), 2620)]), ".ELEMENT.,.INTERNAL.,$");
    const f = start();
    boxAndFootprint(f, "3.08", [8845, 18941, 0], polyline(f, L));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const got = rooms(plan);
    expect(got).toEqual(rooms(importIfc(want.text(), opts)));
    expect(got).toHaveLength(1);
    expect(got[0]?.outline).toHaveLength(8);
  });

  it("a footprint that isn't closed is not an outline: the space stays linked as a box", () => {
    const f = start();
    boxAndFootprint(f, "open", [0, 0, 0], polyline(f, L, false));
    const plan = importIfc(f.text(), opts);
    expect(rooms(plan)).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its outline is a box only"]);
  });

  it("a footprint that reaches outside its box is not trusted: the space stays linked as a box", () => {
    const f = start();
    boxAndFootprint(f, "outside", [0, 0, 0], polyline(f, L), { corner: [0, 0, 0], size: [2782, 2105, 2620] });
    const plan = importIfc(f.text(), opts);
    expect(rooms(plan)).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its outline is a box only"]);
  });

  it("a box with no footprint stays linked as a box: no outline is made up", () => {
    const f = start();
    boxAndFootprint(f, "box", [0, 0, 0], null);
    const plan = importIfc(f.text(), opts);
    expect(rooms(plan)).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its outline is a box only"]);
  });

  it("a closed indexed poly curve with explicit segments converts with the same outline as the polyline", () => {
    const line = start();
    boxAndFootprint(line, "3.08", [8845, 18941, 0], polyline(line, L));
    const f = start();
    boxAndFootprint(f, "3.08", [8845, 18941, 0], indexedCurve(f, L));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const got = rooms(plan);
    expect(got).toHaveLength(1);
    expect(got).toEqual(rooms(importIfc(line.text(), opts)));
  });

  it("an open indexed poly curve is not an outline: the space stays linked as a box", () => {
    const f = start();
    boxAndFootprint(f, "open", [0, 0, 0], indexedCurve(f, L, false));
    const plan = importIfc(f.text(), opts);
    expect(rooms(plan)).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its outline is a box only"]);
  });
});
