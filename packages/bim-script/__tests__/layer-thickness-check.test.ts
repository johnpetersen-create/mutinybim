/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** `architecture.layer_thickness`: walls, slabs and roofs whose material layers don't add up to their thickness, past 10 mm or 2 %. */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { layerBandsMm, layerFitOf, type ModelState } from "@permitzip/bim-kernel";
import { layerThicknessRule } from "@permitzip/bim-pack-architecture";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { evaluateClashes, evaluateClashReport, listCheckRules, searchReference, sliceAsModel, sliceModel } from "../src";
import { activeLintRules, LintEngine, readLintConfig, ruleNotChecked, type Finding } from "@permitzip/bim-lint";

installFirstPartyAddOns();
const RULE = "architecture.layer_thickness";

/** One project layer set of a single block `mm` thick. */
function withSet(id: string, layers: readonly number[], m: Log = twoLevels()): Log {
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id, name: id, layers: layers.map((thicknessMm) => ({ materialId: "architecture.cmu_concrete", thicknessMm })) } });
  return m;
}
const setOf = (id?: string) => (id ? { values: { "material.layer_set": id } } : {});
let y = 0;
const wall = (m: Log, elementId: string, thicknessMm: number, set?: string, extra: Record<string, unknown> = {}) =>
  m.ok({ type: "create_element", elementId, kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: (y += 3000) }, end: { x: 4000, y } }, size: { heightMm: 3000, thicknessMm }, ...setOf(set), ...extra });
const area = (m: Log, kind: string, elementId: string, thicknessMm: number, set?: string) =>
  m.ok({ type: "create_element", elementId, kind, levelId: "L2", placement: { kind: "area", outline: [{ x: 20000, y: 0 }, { x: 24000, y: 0 }, { x: 24000, y: 4000 }, { x: 20000, y: 4000 }] }, size: { thicknessMm }, ...setOf(set) });

function check(model: ModelState): Finding[] {
  const engine = new LintEngine([layerThicknessRule]);
  engine.build(model);
  return engine.check({ config: readLintConfig({ ruleset: "issue" }) });
}
const flagged = (m: Log) => check(m.head).map((f) => f.elementIds.join()).sort();

it.each([
  // Up to 500 mm the tolerance is 10 mm. Past that it is 2 % of the body.
  { bodyMm: 200, at: [190, 210], past: [189.9, 210.1] },
  { bodyMm: 500, at: [490, 510], past: [489.9, 510.1] },
  { bodyMm: 600, at: [588, 612], past: [587.9, 612.1] },
])("passes layers exactly at the tolerance of a $bodyMm mm wall and flags them 0.1 mm past it", ({ bodyMm, at, past }) => {
  const m = twoLevels();
  for (const mm of [bodyMm, ...at, ...past]) {
    const id = `project.s${String(mm).replace(".", "_")}`;
    withSet(id, [mm / 2, mm / 2], m);
    wall(m, `w${mm}`, bodyMm, id);
  }
  expect(flagged(m)).toEqual(past.map((mm) => `w${mm}`).sort());
});

it.each([
  { body: 200, layers: [11.3, 128.3, 70.4], difference: 10, outside: [11.3, 128.3, 70.40001] },
  { body: 502.65, layers: [512.703], difference: 10.053, outside: [512.70301] },
  { body: 502.65, layers: [492.597], difference: -10.053, outside: [492.59699] },
  { body: 504, layers: [514.08], difference: 10.08, outside: [514.081] },
  { body: 504, layers: [493.92], difference: -10.08, outside: [493.919] },
])("keeps a signed difference of $difference mm on the limit for a $body mm wall", ({ body, layers, difference, outside }) => {
  const m = withSet("project.limit", layers, withSet("project.outside", outside));
  wall(m, "at-limit", body, "project.limit");
  wall(m, "past-limit", body, "project.outside");
  const subject = m.head.elements["at-limit"];
  if (!subject) throw new Error("missing boundary wall");
  expect(layerFitOf(m.head.elements, subject)).toMatchObject({
    differenceMm: difference, toleranceMm: Math.abs(difference), fits: true,
  });
  expect(flagged(m)).toEqual(["past-limit"]);
  // Drawings and clash checks lay out the layers of a wall this check passes, and only of one.
  const sided = (id: string) => layerBandsMm(m.head.elements, { ...m.head.elements[id], values: { ...setOf(id === "at-limit" ? "project.limit" : "project.outside").values, "material.exterior_side": "left" } } as typeof subject, body);
  expect(sided("at-limit")?.bands).toHaveLength(layers.length);
  expect(sided("past-limit")).toBeNull();
});

it("flags a wall, a slab and a roof, and leaves matching ones alone", () => {
  const m = withSet("project.two_hundred", [150, 50]);
  for (const [suffix, thicknessMm] of [["good", 200], ["bad", 260]] as const) {
    wall(m, `wall-${suffix}`, thicknessMm, "project.two_hundred");
    area(m, "slab", `slab-${suffix}`, thicknessMm, "project.two_hundred");
    area(m, "architecture.roof", `roof-${suffix}`, thicknessMm, "project.two_hundred");
  }
  expect(flagged(m)).toEqual(["roof-bad", "slab-bad", "wall-bad"]);
});

it("reports the element, both thicknesses and the difference, in the model's units, and changes nothing", () => {
  const m = withSet("project.two_hundred", [150, 50]);
  wall(m, "bad", 260, "project.two_hundred");
  const before = JSON.stringify(m.head);
  const metric: ModelState = { ...m.head, settings: { ...m.head.settings, unitSystem: "metric" } };
  expect(check(metric)).toEqual([expect.objectContaining({
    rule: RULE, severity: "info", elementIds: ["bad"],
    message: expect.stringMatching(/is 260 mm thick, but its material layers add up to 200 mm: 60 mm too little\./),
    at: expect.objectContaining({ level: "Level 1", x_ft: 6.6 }),
  })]);
  expect(JSON.stringify(m.head)).toBe(before);
  expect(layerFitOf(m.head.elements, m.head.elements.bad!)).toEqual({ layerSet: "project.two_hundred", layersMm: 200, bodyMm: 260, differenceMm: -60, toleranceMm: 10, fits: false });
});

it("reads the set from the type, and lets the element's own set win", () => {
  const m = withSet("project.two_hundred", [200], withSet("project.three_hundred", [300]));
  m.ok({ type: "create_element_type", typeId: "T", name: "Typed", forKinds: ["wall"], values: { "material.layer_set": "project.two_hundred" } });
  wall(m, "typed", 300, undefined, { typeId: "T" });
  wall(m, "own", 300, "project.three_hundred", { typeId: "T" });
  expect(flagged(m)).toEqual(["typed"]);
});

it("asks for the type a partial read left out, instead of passing the wall", () => {
  const m = withSet("project.two_hundred", [200]);
  m.ok({ type: "create_element_type", typeId: "T", name: "Typed", forKinds: ["wall"], values: { "material.layer_set": "project.two_hundred" } });
  wall(m, "typed", 300, undefined, { typeId: "T" });
  const read = (kinds: readonly string[]) => {
    const slice = sliceModel(m.head, { levels: true, kinds: [...kinds] });
    return () => evaluateClashes(sliceAsModel(slice), { onlyRules: [RULE] }, [], slice);
  };
  expect(read(["wall"])).toThrow(/element_type/);
  expect(read(["wall", "element_type"])()).toHaveLength(1);
});

it("requires only the types from which selected walls inherit their layers", () => {
  const m = withSet("project.two_hundred", [200], withSet("project.override", [250]));
  m.ok({ type: "create_element_type", typeId: "T", name: "Typed", forKinds: ["wall"], values: { "material.layer_set": "project.two_hundred" } });
  wall(m, "direct", 300, "project.two_hundred");
  wall(m, "override", 300, "project.override", { typeId: "T" });
  wall(m, "inherited", 300, undefined, { typeId: "T" });
  const selected = (id: string, ids: string[] = []) => {
    const slice = sliceModel(m.head, { levels: true, kinds: ["wall"], ids });
    return evaluateClashes(sliceAsModel(slice), { onlyRules: [RULE], ids: [id], involving: true }, [], slice);
  };
  expect(selected("direct")).toMatchObject([{ elementIds: ["direct"] }]);
  expect(selected("override")).toMatchObject([{ elementIds: ["override"] }]);
  expect(() => selected("inherited")).toThrow(/wall type "T".*reads.ids/);
  expect(selected("inherited", ["T"])).toMatchObject([{ elementIds: ["inherited"] }]);
});

it("ignores elements that name no set, and counts one whose set is missing as not checked", () => {
  const m = twoLevels();
  wall(m, "plain", 200);
  wall(m, "lost", 200, "project.gone");
  expect(flagged(m)).toEqual([]);
  expect(ruleNotChecked(layerThicknessRule, m.head)).toMatchObject({ count: 1, elementIds: ["lost"] });
  const report = evaluateClashReport(m.head, { onlyRules: [RULE] });
  expect(report.not_checked).toEqual(expect.arrayContaining([expect.objectContaining({ count: 1, elementIds: ["lost"] })]));
});

it("runs from a script that names it, and is in no rule set, so other checks don't change", () => {
  const m = withSet("project.two_hundred", [200]);
  wall(m, "bad", 260, "project.two_hundred");
  expect(evaluateClashes(m.head, { onlyRules: [RULE] }).map((f) => f.elementIds)).toEqual([["bad"]]);
  for (const ruleset of ["default", "coordination", "issue"] as const) expect(evaluateClashes(m.head, { ruleset }).filter((f) => f.rule === RULE)).toEqual([]);
  expect(activeLintRules().map((r) => r.id)).not.toContain(RULE);
});

it("lists a named check without advertising it as part of a normal rule set", () => {
  const model = twoLevels().head;
  expect(listCheckRules(model, { search: "layer thickness" })).toContainEqual(expect.objectContaining({ id: RULE, rulesets: [], inRuleset: false, enabled: false }));
  expect(listCheckRules(model, { ids: [RULE], ruleset: "issue" })).toEqual([]);
});

it.each(["layer thickness check", "wall thickness mismatch", "slab layers", "roof layers", "layers do not add up", "layer sum"])("finds the check example for %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("layer-thickness-check");
});
