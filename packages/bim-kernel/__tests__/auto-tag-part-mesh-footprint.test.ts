/**
 * @jest-environment node
 *
 * A part whose solid is a notched extrusion (an L) is drawn as a mesh, not as pieces. Auto-tag still treats its whole
 * footprint as taken: no tag, its own or a neighbour's, is placed on top of it.
 */
import { asElementId, DEFAULT_SETTINGS, executeCommand, planAutoTags, withUpgradePolicy, type Command, type ModelState, type PartTypeElement } from "../src";

type Q = [number, number];
const L: Q[] = [[-1500, -1500], [1500, -1500], [1500, -300], [-300, -300], [-300, 1500], [-1500, 1500]];
const base = { version: 0, authoredRev: {} };

function model(): ModelState {
  const seed: ModelState = { modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -6000, y: -6000 }, max: { x: 6000, y: 6000 } }, props: { level: "Level 1", scale: 50 } },
  ];
  const m = withUpgradePolicy(() => true, () => commands.reduce((acc, c) => {
    const r = executeCommand(acc, c);
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  }, seed));
  const type = (id: string, geometry: PartTypeElement["definition"]["geometry"]): PartTypeElement => ({
    ...base, id: asElementId(id), kind: "part_type",
    definition: { familyName: id, typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry, symbol: [], tagFields: ["mark"], source: { kind: "ifc", entity: "IfcBuildingElementProxy", typeName: id, boundingBoxGeometry: true } },
  });
  const part = (id: string, typeId: string, x: number, mark: string) => ({ ...base, id, kind: "part", typeId, levelId: "L1", position: { x, y: 0 }, offsetMm: 0, rotationDeg: 0, mark, values: { mark }, partition: { level: "Level 1", zone: "z", discipline: "mechanical" } });
  const elements = {
    ...m.elements,
    tL: type("tL", [{ kind: "extrusion", profile: L, z: 0, height: 900 }]),
    tBox: type("tBox", [{ kind: "box", center: [0, 0, 450], size: [300, 300, 900] }]),
    bracket: part("bracket", "tL", 0, "B-1"),
    post: part("post", "tBox", 1700, "P-1"),
  } as unknown as ModelState["elements"];
  return { ...m, elements };
}

describe("auto-tag: a part drawn as a mesh", () => {
  it("keeps every tag off the L's footprint", () => {
    const plan = planAutoTags(model(), "plan", { categories: ["part", "equipment"], idPrefix: "t", leader: "never" });
    expect(plan.items.map((i) => i.elementId).sort()).toEqual(["bracket", "post"]);
    for (const item of plan.items) {
      const inside = item.at.x > -1500 && item.at.x < 1500 && item.at.y > -1500 && item.at.y < 1500;
      expect({ id: item.elementId, at: item.at, inside }).toEqual({ id: item.elementId, at: item.at, inside: false });
    }
  });
});
