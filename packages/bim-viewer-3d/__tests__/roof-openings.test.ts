/**
 * @jest-environment node
 *
 * A roof with openings is one plate in the live model and in an exported mesh, as a floor with openings is: no fins and no edges where its
 * body is divided round them. Fails on the code before it: every block drew its own sides.
 */
import { executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { extractExportScene } from "../../bim-kernel/src/export/mesh-scene";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { elementSolids } from "../src/native-geometry";

const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

type Mesh = { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> };

/** Upright side faces of a mesh: four for the outside of a plate and four for each opening in it. `u` and `v` are the plan axes. */
function uprightFaces(mesh: Mesh, u: number, v: number): number {
  let upright = 0;
  for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => { const i = 3 * mesh.indices[t + k]!; return { u: mesh.positions[i + u]!, v: mesh.positions[i + v]! }; });
    const ab = { u: b!.u - a!.u, v: b!.v - a!.v };
    const ac = { u: c!.u - a!.u, v: c!.v - a!.v };
    // Upright: the triangle's plan area is nothing beside the lengths of its sides.
    if (Math.abs(ab.u * ac.v - ab.v * ac.u) <= 1e-6 * (Math.hypot(ab.u, ab.v) + Math.hypot(ac.u, ac.v)) ** 2) upright++;
  }
  return upright / 2;
}

function sideFaces(holes: readonly (readonly { x: number; y: number }[])[], form: string): { live: number; exported: number } {
  const command = {
    type: "create_element", elementId: "r", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: rect(0, 0, 10_000, 8000), holes }, size: { thicknessMm: 200 },
    values: { "architecture.roof_form": form, "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 90 },
  } as unknown as Command;
  const made = withUpgradePolicy(() => true, () => executeCommand(twoLevels().head, command));
  if (!made.ok) throw new Error(made.error.message);
  const model: ModelState = made.model;
  const live = elementSolids(model.elements.r!, undefined, model)[0]?.mesh;
  const exported = extractExportScene(model, { kind: "elements", ids: ["r" as never] }).nodes.find((n) => n.id === "r");
  if (!live || !exported) throw new Error("no mesh");
  // The live scene's plan is x and z; an exported mesh's is x and y.
  return { live: uprightFaces(live, 0, 2), exported: uprightFaces(exported, 0, 1) };
}

describe("a roof with openings as a mesh", () => {
  beforeAll(() => installFirstPartyAddOns());
  it.each([["shed", 1], ["gable", 2]])("draws and exports a %s roof as whole plates", (form, plates) => {
    expect(sideFaces([], form)).toEqual({ live: 4 * plates, exported: 4 * plates });
    expect(sideFaces([rect(4000, 1000, 5000, 2000), rect(7000, 1500, 7500, 2500)], form)).toEqual({ live: 4 * plates + 8, exported: 4 * plates + 8 });
  });
});
