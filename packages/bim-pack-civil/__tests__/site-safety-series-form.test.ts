// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * C-129 (#2283): with no dated window or stage, the series table is empty and
 * points to C-120. A zone left out of the read, such as a pit that follows a
 * stage with no planned dates, is still named, so nobody takes it as handled.
 */
import { DEFAULT_SETTINGS, asRevision, builtinFormTemplate, drawFormTable, executeCommand, formTable, withUpgradePolicy, type Command, type FormScheduleDefinition, type ModelState, type Primitive } from "@permitzip/bim-kernel";
import { SITE_SAFETY_ZONE_SERIES_FORM } from "../src";

const square = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];

function site(extra: readonly Command[]): ModelState {
  let m: ModelState = { modelId: "c129-empty", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const cmds: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "add_construction_stage", stageId: "st-tbd", name: "Excavation (not dated)", order: 1 },
    { type: "create_zone", zoneId: "z-yard", name: "Yard", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(0, 0, 4_000) } } as Command,
    { type: "set_element_values", elementIds: ["z-yard"], values: { "site_safety.zone": "hazard" } } as Command,
    ...extra,
  ];
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

const kind = SITE_SAFETY_ZONE_SERIES_FORM.kind;
const def = { kind, template: builtinFormTemplate(kind) } as FormScheduleDefinition;

describe("C-129 with nothing dated", () => {
  it("points to C-120 when every zone is in force all the time", () => {
    const out = SITE_SAFETY_ZONE_SERIES_FORM.evaluate(site([]), def);
    expect(out.grid.rows).toEqual([]);
    expect(out.problem).toMatch(/every zone is in force all the time: see C-120\.$/);
  });

  it("still names a pit that follows an undated stage", () => {
    const m = site([
      { type: "create_zone", zoneId: "z-pit", name: "Pit edge", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(6_000, 0, 3_000) } } as Command,
      { type: "set_element_values", elementIds: ["z-pit"], values: { "site_safety.zone": "restricted", "site_safety.stage": "st-tbd" } } as Command,
    ]);
    const out = SITE_SAFETY_ZONE_SERIES_FORM.evaluate(m, def);
    expect(out.grid.rows).toEqual([]);
    expect(out.problem).toMatch(/see C-120\. Not exported: see the lines below\.$/);
    expect(out.notes).toEqual(["Pit edge (z-pit): its construction stage Excavation (not dated) has no planned start and finish. Nothing was exported for it."]);
  });

  it("prints each skipped zone on its own line, so the table does not grow wider with every zone left out", () => {
    const pits = (n: number) => site(Array.from({ length: n }, (_, i): Command[] => [
      { type: "create_zone", zoneId: `z-pit${i}`, name: `Pit ${i}`, purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(6_000 + i * 4_000, 0, 3_000) } } as Command,
      { type: "set_element_values", elementIds: [`z-pit${i}`], values: { "site_safety.zone": "restricted", "site_safety.stage": "st-tbd" } } as Command,
    ]).flat());
    const one = formTable(pits(1), def);
    const three = formTable(pits(3), def);
    expect(Math.abs(three.size.x - one.size.x)).toBeLessThan(5);
    expect(three.size.x).toBeLessThan(914.4);
    expect(three.heights.notes).toBeCloseTo(one.heights.notes * 3, 5);
    const prims: Primitive[] = [];
    drawFormTable(prims, three, { x: 0, y: 0 });
    const texts = prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    for (const i of [0, 1, 2]) expect(texts).toContain(`Pit ${i} (z-pit${i}): its construction stage Excavation (not dated) has no planned start and finish. Nothing was exported for it.`);
  });
});

it("prints every skipped zone below the rows even when a dated zone is exported", () => {
  const model = site([
    { type: "set_element_values", elementIds: ["z-yard"], values: { "site_safety.from": "2027-01-01" } } as Command,
    ...[1, 2, 3].flatMap((i) => [
      { type: "create_zone", zoneId: `pit-${i}`, name: `Pit ${i}`, purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(6000 * i, 0, 3000) } } as Command,
      { type: "set_element_values", elementIds: [`pit-${i}`], values: { "site_safety.zone": "restricted", "site_safety.stage": "st-tbd" } } as Command,
    ]),
  ]);
  const table = formTable(model, def);
  expect(table.heights.grid).toBeGreaterThan(0);
  const prims: Primitive[] = [];
  drawFormTable(prims, table, { x: 0, y: 0 });
  const texts = prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));
  for (const i of [1, 2, 3]) expect(texts).toContain(`Pit ${i} (pit-${i}): its construction stage Excavation (not dated) has no planned start and finish. Nothing was exported for it.`);
});
