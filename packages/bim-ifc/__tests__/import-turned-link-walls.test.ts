/**
 * @jest-environment node
 *
 * Turning a linked file must not change how its converted walls are drawn. Turned wall ends are rounded to 0.1 mm, so
 * two walls that meet exactly half a wall apart in the file land a few hundredths nearer or further.
 * Synthetic STEP only.
 *
 * Without the slack in the join reach (`END_ROUNDING_MM`), at some turns the two ends no longer count as meeting, and the
 * stepped wall is cut back past its tall end.
 */
import { hostSolidBlocks, landImport, wallBodyProfile, type ModelState, type Wall } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

const LENGTH = 4000, THICK = 200, LOW = 900, TALL = 3000;

/** A low wall whose last 100 mm stands 3 m tall. It ends on the centre of a 2 m wall, which starts flush with its side. */
function steppedCorner(): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const above = t.add("IFCPLANE", `#${t.axis3([0, 0, LOW], [0, 0, 1])}`);
  const corners = [[-500, -500], [LENGTH - 100, -500], [LENGTH - 100, 500], [-500, 500], [-500, -500]] as const;
  const line = t.add("IFCPOLYLINE", `(${corners.map(([x, y]) => `#${t.pt(x, y)}`).join(",")})`);
  const cut = t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${above},.F.,#${t.axis3([0, 0, 0])},#${line}`);
  const body = t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${t.extrude(t.rect(LENGTH, THICK, [LENGTH / 2, 0]), TALL)},#${cut}`);
  t.product("Level 1", "IFCWALL", "Stepped", [0, 0, 0], t.body([body], "Body", "Clipping"), ".STANDARD.", { axis: [1, 0, 0] });
  t.wall("Level 1", "Neighbour", [LENGTH, -THICK / 2], 3000, THICK, 2000, 90);
  return t.text();
}

function converted(text: string, rotationDeg: number): ModelState {
  const model = hostModel();
  const plan = importIfc(text, { model, referenceId: "ref", sourceKey: "v1", sourceId: "v1", label: "Turned", disciplines: ["architecture"], placement: { dx: 0, dy: 0, dz: 0, rotationDeg } });
  const landed = landImport(model, plan.records);
  expect(landed.dropped).toEqual([]);
  return landed.model;
}
const walls = (m: ModelState) => Object.values(m.elements).filter((e): e is Wall => e.kind === "wall");
const blocksOf = (m: ModelState, w: Wall) => hostSolidBlocks(m.elements, w, w.height, wallBodyProfile(w)) ?? [];
/** Highest point of the wall as drawn, leaving out strips under 1 mm wide. */
function drawnTop(m: ModelState, w: Wall): number {
  const u = { x: (w.end.x - w.start.x) / LENGTH, y: (w.end.y - w.start.y) / LENGTH };
  const wide = blocksOf(m, w).filter((b) => { const s = b.outline.map((p) => p.x * u.x + p.y * u.y); return Math.max(...s) - Math.min(...s) > 1; });
  return Math.max(...wide.map((b) => b.z1));
}

it.each(Array.from({ length: 24 }, (_, i) => i * 15).concat(37))("a wall with a tall end stays as tall as the file has it, turned %i degrees", (turn) => {
  const m = converted(steppedCorner(), turn);
  const stepped = walls(m).find((w) => w.bodyProfile);
  if (!stepped) throw new Error("the stepped wall stayed linked");
  expect(drawnTop(m, stepped)).toBe(TALL);
});
