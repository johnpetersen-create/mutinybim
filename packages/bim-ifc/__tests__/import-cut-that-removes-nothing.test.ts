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

/** A 6000 x 200 x 3000 wall, cut by a half-space whose plane is level at `planeZ` (normal up) or upright at `planeX` (normal along the wall). */
function cutWall(cut: { planeZ: number } | { planeX: number }, agreement: "T" | "F" = "T", bounded = true): string {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  const solid = t.extrude(t.rect(6000, 200, [3000, 0]), 3000);
  const position = "planeZ" in cut ? t.axis3([0, 0, cut.planeZ], [0, 0, 1], [1, 0, 0]) : t.axis3([cut.planeX, 0, 0], [1, 0, 0], [0, 1, 0]);
  const plane = t.add("IFCPLANE", `#${position}`);
  const boundary = t.add("IFCPOLYLINE", `(#${t.add("IFCCARTESIANPOINT", "(-10000.,-10000.)")},#${t.add("IFCCARTESIANPOINT", "(10000.,-10000.)")},#${t.add("IFCCARTESIANPOINT", "(10000.,10000.)")},#${t.add("IFCCARTESIANPOINT", "(-10000.,10000.)")},#${t.add("IFCCARTESIANPOINT", "(-10000.,-10000.)")})`);
  const half = bounded
    ? t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${plane},.${agreement}.,#${t.axis3([0, 0, 0])},#${boundary}`)
    : t.add("IFCHALFSPACESOLID", `#${plane},.${agreement}.`);
  const clipped = t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${half}`);
  t.product("Level 1", "IFCWALL", "Wall A", [0, 0, 0], t.body([clipped], "Body", "Clipping"), ".STANDARD.", { axis: [1, 0, 0] });
  return t.text();
}

const walls = (text: string) => importIfc(text, opts).report.classes.find((c) => c.classId === "arch.wall");

describe("a wall cut by a half-space", () => {
  it("converts when the cut's plane lies on its top face and removes nothing", () => {
    // AgreementFlag FALSE: the normal (up) points into the removed material, which is all above the top face.
    expect(walls(cutWall({ planeZ: 3000 }, "F"))).toMatchObject({ converted: 1, linked: [] });
    expect(walls(cutWall({ planeZ: 3000 }, "F", false))).toMatchObject({ converted: 1, linked: [] });
  });

  it("converts when the plane is clear of the wall's end", () => {
    expect(walls(cutWall({ planeX: 6500 }, "F"))).toMatchObject({ converted: 1, linked: [] });
  });

  it("stays linked when the cut takes the top of the wall away", () => {
    expect(walls(cutWall({ planeZ: 2500 }, "F"))).toMatchObject({ converted: 0, linked: [{ reason: "its shape is cut by another shape", count: 1 }] });
  });

  it("stays linked when the cut trims an end", () => {
    expect(walls(cutWall({ planeX: 5900 }, "F"))).toMatchObject({ converted: 0, linked: [{ reason: "its shape is cut by another shape", count: 1 }] });
  });

  it("reads the agreement flag: the same plane with the material below it removes the whole wall, so it stays linked", () => {
    expect(walls(cutWall({ planeZ: 3000 }, "T"))).toMatchObject({ converted: 0, linked: [{ reason: "its shape is cut by another shape", count: 1 }] });
  });
});
