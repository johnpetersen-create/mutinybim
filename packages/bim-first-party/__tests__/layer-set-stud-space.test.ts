// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A post stands between a wall's studs. The layer set turns to block, so the post now clashes, though neither wall nor post was edited.
 */
import { DEFAULT_LINT_CONFIG, lintEdit, LintEngine } from "@permitzip/bim-lint";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();

it("rechecks the walls of a material or layer set only when it says something else of their studs", () => {
  const m = twoLevels("layer-set-resaved");
  const stud = (over: object) => ({ type: "save_catalog_entry", entry: { type: "material", id: "project.stud", name: "Stud", category: "framing", color: "#cccccc", ...over } }) as const;
  const layers = (name: string, thicknessMm: number) => ({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.w", name, layers: [{ materialId: "project.stud", thicknessMm }] } }) as const;
  m.ok(stud({}));
  m.ok(layers("W", 121));
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", values: { "material.layer_set": "project.w" }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 121, heightMm: 3000 } });
  const engine = new LintEngine();
  for (const [command, reaches] of [[stud({ color: "#dddddd" }), false], [layers("Renamed", 121), false], [layers("Renamed", 120), true], [stud({ category: "masonry" }), true], [stud({ category: "finish" }), false]] as const) {
    const before = m.head;
    engine.build(before);
    m.ok(command);
    const changedIds = Object.keys(m.head.elements).filter((id) => before.elements[id] !== m.head.elements[id]);
    expect(changedIds).toHaveLength(1);
    expect(engine.withTypedInstances(changedIds, before, m.head)).toEqual(reaches ? [...changedIds, "wall"] : changedIds);
  }
});

it("the check after an edit finds a post when only the wall's layer set loses its stud space", () => {
  const m = twoLevels("layer-set-stud-space");
  for (const id of ["gyp", "stud", "cmu"]) m.ok({ type: "save_catalog_entry", entry: { type: "material", id: `project.${id}`, name: id, category: "building", color: "#cccccc" } });
  const layers = (core: object) => m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.w", name: "W", layers: [{ materialId: "project.gyp", thicknessMm: 16 }, { thicknessMm: 89, function: "structure", ...core }, { materialId: "project.gyp", thicknessMm: 16 }] } });
  layers({ materialId: "project.stud", studSpace: true });
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", values: { "material.layer_set": "project.w" }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 121, heightMm: 3000 } });
  m.ok({ type: "create_element", kind: "column", elementId: "post", levelId: "L1", placement: { kind: "point", position: { x: 1500, y: 0 } }, size: { widthMm: 76, depthMm: 76, heightMm: 3000 } });
  const options = { config: DEFAULT_LINT_CONFIG, onlyRules: ["struct.member_clash"] };
  const engine = new LintEngine();
  engine.build(m.head);
  expect(engine.check(options)).toHaveLength(0);
  const before = m.head;
  layers({ materialId: "project.cmu" });
  const after = m.head;
  const changedIds = Object.keys(after.elements).filter((id) => before.elements[id] !== after.elements[id]);
  const block = lintEdit(engine, { before, after, changedIds, options, budgetMs: Infinity });
  expect(engine.check(options)).toHaveLength(1);
  expect(block.new).toHaveLength(1);
});
