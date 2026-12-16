/**
 * @jest-environment node
 *
 * A wall whose body is cut by a half-space that removes nothing (Revit often writes a cut whose plane lies on the
 * wall's top face) converts like an uncut wall. A cut that really takes part of the wall away still leaves the wall
 * on the linked model, named as cut.
 *
 * Fails on main: every wall with a boolean body stayed linked as "cut by another shape".
 */
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Shell", disciplines: ["architecture"] };

/**
 * A 6000 x 200 x 3000 wall, cut by a half-space whose plane is level at `planeZ` (normal up) or upright at `planeX`
 * (normal along the wall). `scale`: the cut body sits in a mapped item scaled by it, drawn 1/scale as large so the wall
 * is the same size; the plane is given in the item's own units. `door`: a door in the middle of the wall.
 */
function cutWall(cut: { planeZ: number } | { planeX: number }, agreement: "T" | "F" = "T", bounded = true, opts: { scale?: number; door?: boolean } = {}): string {
  const k = opts.scale ?? 1;
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  const solid = t.extrude(t.rect(6000 / k, 200 / k, [3000 / k, 0]), 3000 / k);
  const position = "planeZ" in cut ? t.axis3([0, 0, cut.planeZ], [0, 0, 1], [1, 0, 0]) : t.axis3([cut.planeX, 0, 0], [1, 0, 0], [0, 1, 0]);
  const plane = t.add("IFCPLANE", `#${position}`);
  const boundary = t.add("IFCPOLYLINE", `(#${t.add("IFCCARTESIANPOINT", "(-10000.,-10000.)")},#${t.add("IFCCARTESIANPOINT", "(10000.,-10000.)")},#${t.add("IFCCARTESIANPOINT", "(10000.,10000.)")},#${t.add("IFCCARTESIANPOINT", "(-10000.,10000.)")},#${t.add("IFCCARTESIANPOINT", "(-10000.,-10000.)")})`);
  const half = bounded
    ? t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${plane},.${agreement}.,#${t.axis3([0, 0, 0])},#${boundary}`)
    : t.add("IFCHALFSPACESOLID", `#${plane},.${agreement}.`);
  const clipped = t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${half}`);
  let shape = t.body([clipped], "Body", "Clipping");
  if (k !== 1) {
    const rep = t.add("IFCSHAPEREPRESENTATION", `#${t.context},'Body','Clipping',(#${clipped})`);
    const map = t.add("IFCREPRESENTATIONMAP", `#${t.axis3([0, 0, 0])},#${rep}`);
    const operator = t.add("IFCCARTESIANTRANSFORMATIONOPERATOR3D", `$,$,#${t.pt(0, 0, 0)},${k.toFixed(3)},$`);
    shape = t.body([t.add("IFCMAPPEDITEM", `#${map},#${operator}`)], "Body", "MappedRepresentation");
  }
  const wallId = t.product("Level 1", "IFCWALL", "Wall A", [0, 0, 0], shape, ".STANDARD.", { axis: [1, 0, 0] });
  if (opts.door) t.door("Level 1", wallId, [0, 0], 3000, 900, 2100, "D1");
  return t.text();
}

const ofClass = (text: string, classId: string) => importIfc(text, opts).report.classes.find((c) => c.classId === classId);
const walls = (text: string) => ofClass(text, "arch.wall");

describe("a wall cut by a half-space", () => {
  it("converts when the cut's plane lies on its top face and removes nothing", () => {
    // AgreementFlag FALSE: the normal (up) points into the removed material, which is all above the top face.
    expect(walls(cutWall({ planeZ: 3000 }, "F"))).toMatchObject({ converted: 1, linked: [] });
    expect(walls(cutWall({ planeZ: 3000 }, "F", false))).toMatchObject({ converted: 1, linked: [] });
  });

  it("converts when the plane is clear of the wall's end", () => {
    expect(walls(cutWall({ planeX: 6500 }, "F"))).toMatchObject({ converted: 1, linked: [] });
  });

  it("converts as a lower wall when a level cut takes the top of the wall away (see import-wall-tops.test.ts)", () => {
    const text = cutWall({ planeZ: 2500 }, "F");
    expect(walls(text)).toMatchObject({ converted: 1, linked: [] });
    expect(importIfc(text, opts).records.find((r) => r.kind === "wall")).toMatchObject({ height: 2500 });
  });

  it("converts as a shorter wall when the cut trims an end (see import-wall-trims-and-feet.test.ts)", () => {
    const text = cutWall({ planeX: 5900 }, "F");
    expect(walls(text)).toMatchObject({ converted: 1, linked: [] });
    expect(importIfc(text, opts).records.find((r) => r.kind === "wall")).toMatchObject({ start: { x: 0 }, end: { x: 5900 } });
  });

  it("brings in a door in a wall whose cut removes nothing", () => {
    const text = cutWall({ planeZ: 3000 }, "F", true, { door: true });
    expect(walls(text)).toMatchObject({ converted: 1, linked: [] });
    expect(ofClass(text, "arch.door")).toMatchObject({ converted: 1, linked: [] });
  });

  it("keeps the 1 mm tolerance inside a scaled mapped item", () => {
    // Scale 0.5: 3 item units under the top is 1.5 mm into the wall, a real cut; 1 unit is 0.5 mm, which removes nothing.
    // A real cut now converts too, its top kept (the scaled boundary reaches 5000 mm along it, so the top steps there).
    const wall = (planeZ: number) => importIfc(cutWall({ planeZ }, "F", true, { scale: 0.5 }), opts).records.find((r) => r.kind === "wall");
    expect(wall(5997)).toMatchObject({ height: 3000, bodyProfile: [{ atMm: 0, topMm: 2999 }, { atMm: 5000, topMm: 2999 }, { atMm: 5000, topMm: 3000 }, { atMm: 6000, topMm: 3000 }] });
    expect(wall(5999)).toMatchObject({ height: 3000 });
    expect(wall(5999)).not.toHaveProperty("bodyProfile");
  });

  it("reads the agreement flag: the same plane with the material below it removes the whole wall, so it stays linked", () => {
    expect(walls(cutWall({ planeZ: 3000 }, "T"))).toMatchObject({ converted: 0, linked: [{ reason: "a cut takes it up to its top", count: 1 }] });
  });
});
