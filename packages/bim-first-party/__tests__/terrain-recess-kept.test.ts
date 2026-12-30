// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Terrain is measured to a wall's face, so where it meets a recess there is a finding. Glazing the wall by its project
 * material alone leaves nothing cut (issue #2365), so the check after that edit reads the wall again, both ways.
 */
import { withUpgradePolicy, type Command, type ModelState, type Wall } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, lintEdit, LintEngine } from "@permitzip/bim-lint";
import { CREATE_TERRAIN_WALL_CONTACT, gradingSurfaceRecord } from "@permitzip/bim-pack-civil";
import { qty } from "@permitzip/bim-units";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();

const RULE = "civil.terrain_wall_contact";
const finish = (pattern: string) => ({ type: "save_catalog_entry", entry: { type: "material", id: "project.finish", name: "Finish", category: "finish", color: "#cccccc", pattern } }) as unknown as Command;

it("follows a recessed wall whose project material alone turns to glass and back", () => {
  const m = twoLevels("terrain-recess-kept");
  const point = (id: string, x: number, y: number) => ({ id, easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", 100, "mm") });
  const tin = gradingSurfaceRecord("tin" as never, {
    id: "tin", name: "Terrain", role: "proposed", linearUnit: "mm", sourceLinearUnit: "millimeter",
    points: [point("0", 0, 100), point("1", 6000, 100), point("2", 6000, 1000), point("3", 0, 1000)], faces: [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }],
  });
  withUpgradePolicy(() => true, () => {
    m.ok(finish("concrete"));
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", values: { "material.id": "project.finish" }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 } });
    const cuts = [{ id: "r", kind: "recess", face: "left", fromMm: 1000, toMm: 2000, bottomMm: 0, topMm: 1000, depthMm: 50 }] as const;
    m.head = { ...m.head, elements: { ...m.head.elements, tin, wall: { ...(m.head.elements["wall"] as Wall), cuts } } };
    m.ok({ type: CREATE_TERRAIN_WALL_CONTACT, id: "c", wallId: "wall", wallSide: "left", terrainId: "tin", from: { xMm: 0, yMm: 0 }, to: { xMm: 6000, yMm: 0 } } as unknown as Command);
  });
  const engine = new LintEngine();
  engine.build(m.head);
  const turn = (pattern: string) => {
    const before = m.head;
    withUpgradePolicy(() => true, () => m.ok(finish(pattern)));
    const after: ModelState = m.head;
    const changedIds = Object.keys(after.elements).filter((id) => after.elements[id] !== before.elements[id]);
    expect(changedIds).not.toContain("wall");
    return lintEdit(engine, { before, after, changedIds, options: { config: DEFAULT_LINT_CONFIG, onlyRules: [RULE] }, budgetMs: Infinity });
  };
  expect(engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [RULE] })).toHaveLength(1);
  expect(turn("glass")).toMatchObject({ status: "ok", new: [], resolved: [expect.any(String)] });
  expect(turn("concrete")).toMatchObject({ status: "ok", new: [{ rule: RULE }], resolved: [] });
});
