/** @jest-environment node */
/**
 * An exported body has the colour the 3D editor shows: `IfcStyledItem` on each of its shapes, by the same rule the GLB
 * file's materials follow (`elementExportMaterials`). A hole and a room have none, and a colour on a shape is never
 * read back as the colour of a material.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { landImport, resolveElementSurfaceMaterial, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exportIfc, importIfc, readStep, type StepFile } from "../src";
import { num, ofType, ref, refs, text } from "./a13a-ifc-support";
import { hostModel } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const TIME = "2026-12-28T00:00:00";
const write = (model: ModelState) => exportIfc({ model, project: { id: "p", name: "P" }, timeStamp: TIME });

const hex = (c: number) => Math.round(c * 255).toString(16).padStart(2, "0");
/** Every styled shape's colours, "#rrggbb@opacity", by its handle. */
function stylesOf(file: StepFile): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const styled of ofType(file, "IFCSTYLEDITEM")) {
    const item = styled.args[0]?.kind === "ref" ? ref(styled, 0) : undefined;
    if (item === undefined) continue; // A material's own style names no shape.
    const shade = file.entities.get(refs(file.entities.get(refs(styled, 1)[0]!)!, 2)[0]!)!;
    const rgb = file.entities.get(ref(shade, 0))!;
    out.set(item, [...(out.get(item) ?? []), `#${[1, 2, 3].map((i) => hex(num(rgb, i)!)).join("")}@${(1 - num(shade, 1)!).toFixed(2)}`]);
  }
  return out;
}
/** What the shapes of the product with this GlobalId show, one entry each. */
function shown(file: StepFile, guid: string | undefined): (string[] | undefined)[] {
  const product = [...file.entities.values()].find((e) => e.args[0]?.kind === "string" && text(e, 0) === guid);
  const styles = stylesOf(file);
  return refs(file.entities.get(ref(product!, 6))!, 2).flatMap((rep) => refs(file.entities.get(rep)!, 3)).map((item) => styles.get(item));
}

const line = (x: number, y: number) => ({ kind: "line" as const, start: { x, y }, end: { x: x + 6000, y } });

function building(): ModelState {
  const m = twoLevels("body-colours");
  m.ok({ type: "save_catalog_entry", entry: { type: "material", id: "project.red", name: "Red render", category: "finish", color: "#c03020" } });
  m.ok({ type: "create_element", elementId: "plain", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: line(0, 0) });
  m.ok({ type: "create_element", elementId: "red", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: line(0, 5000), values: { "material.id": "project.red" } });
  m.ok({ type: "create_hosted", elementId: "window", kind: "opening", openingType: "window", hostId: "plain", s: 3000, side: 1, size: { widthMm: 1200, heightMm: 1500 } });
  m.ok({ type: "create_element", elementId: "column", kind: "column", levelId: "L1", size: { widthMm: 300, depthMm: 300 }, placement: { kind: "point", position: { x: 9000, y: 0 } } });
  return m.head;
}

it("gives every shape of a wall, a window and a column one colour: the one the GLB file has", () => {
  const model = building();
  const { text: out, report } = write(model);
  const file = readStep(out);
  const scene = extractExportScene(model, { kind: "model" }, { separatePartMaterials: true });
  for (const id of ["plain", "red", "window", "column"]) {
    const node = scene.nodes.find((n) => n.id === id)!;
    const glb = new Set((node.materialGroups?.map((g) => g.materialIndex) ?? [node.materialIndex]).map((i) => {
      const { hexColor, baseColorFactor } = scene.materials[i]!;
      return `${hexColor.toLowerCase()}@${baseColorFactor[3].toFixed(2)}`;
    }));
    const shapes = shown(file, report.globalIds[id]);
    expect(shapes.length).toBeGreaterThan(0);
    for (const styles of shapes) expect(styles).toHaveLength(1);
    expect([id, new Set(shapes.flat())]).toEqual([id, glb]);
  }
  expect(shown(file, report.globalIds.red)).toEqual([["#c03020@1.00"]]);
  expect(shown(file, report.globalIds.plain)).not.toEqual([["#c03020@1.00"]]);
  // The window shows through its pane and not its frame.
  const opacities = shown(file, report.globalIds.window).flat().map((s) => Number(s?.split("@")[1]));
  expect(opacities.some((o) => o < 1)).toBe(true);
  expect(opacities.some((o) => o === 1)).toBe(true);
});

it("leaves the hole a window makes without a colour, and writes each look once", () => {
  const file = readStep(write(building()).text);
  const styles = stylesOf(file);
  const holes = ofType(file, "IFCOPENINGELEMENT");
  expect(holes).toHaveLength(1);
  const solids = refs(file.entities.get(ref(holes[0]!, 6))!, 2).flatMap((rep) => refs(file.entities.get(rep)!, 3));
  expect(solids.length).toBeGreaterThan(0);
  expect(solids.map((id) => styles.get(id))).toEqual(solids.map(() => undefined));
  const used = new Set(ofType(file, "IFCSTYLEDITEM").filter((s) => s.args[0]?.kind === "ref").map((s) => refs(s, 1)[0]));
  const looks = [...used].map((id) => {
    const style = file.entities.get(id!)!;
    const shade = file.entities.get(refs(style, 2)[0]!)!;
    const rgb = file.entities.get(ref(shade, 0))!;
    return [text(style, 0), num(rgb, 1), num(rgb, 2), num(rgb, 3), num(shade, 1)].join();
  });
  expect(new Set(looks).size).toBe(looks.length);
});

it("reads a wall back with its material's own colour, and no material made up from a shape's", () => {
  const first = write(building());
  const host = hostModel();
  const plan = importIfc(first.text, { model: host, referenceId: "again", sourceKey: "again", sourceId: "v1", label: "again", disciplines: ["architecture"] });
  const landed = withUpgradePolicy(() => true, () => landImport(host, plan.records));
  expect(landed.dropped).toEqual([]);
  // The two walls, by where they stand.
  const wall = (id: "plain" | "red") => Object.values(landed.model.elements).find((e) => e.kind === "wall" && Math.abs(e.start.y - (id === "red" ? 5000 : 0)) < 1)!;
  const colour = (id: "plain" | "red") => resolveElementSurfaceMaterial(landed.model, wall(id))?.color ?? null;
  expect([colour("red"), colour("plain")]).toEqual(["#c03020", null]);
  const second = write(landed.model);
  expect(shown(readStep(second.text), second.report.globalIds[wall("red").id])).toEqual([["#c03020@1.00"]]);
});
