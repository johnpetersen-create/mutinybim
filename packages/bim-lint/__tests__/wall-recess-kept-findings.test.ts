// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The clash index is kept from one edit to the next (issue #2365). A recess is only cut while the wall is solid, so an
 * edit to the wall's material or type alone changes what it clashes with, also for a pipe that wasn't touched. After
 * each edit, what the kept index finds, and what the edit's own check says is new or resolved, is compared with a new index.
 */
import { withUpgradePolicy, type BimElement, type Command, type ModelState, type Wall, type WallRecess } from "@permitzip/bim-kernel";
import { lintEdit, LintEngine, mergeProposalChecks, ProposalCheckReuse } from "../src";
import { config, Model, SUPPLY } from "./fixtures";

const COORDINATION = { config: config({ ruleset: "coordination" }) };
const recess = (over: Partial<WallRecess> = {}): WallRecess => ({ id: "r", kind: "recess", face: "left", fromMm: 2000, toMm: 3000, bottomMm: 500, topMm: 2000, depthMm: 120, ...over });
const finish = (pattern: string): Command => ({ type: "save_catalog_entry", entry: { type: "material", id: "project.finish", name: "Finish", category: "finish", color: "#cccccc", pattern } }) as unknown as Command;
const wallType = (wallFunction: string): BimElement =>
  ({ id: "type", kind: "element_type", version: 1, authoredRev: {}, name: "Type", forKinds: ["wall"], values: { "architecture.wall_function": wallFunction } }) as unknown as BimElement;

/**
 * Three walls along x with a recess each. `solid` takes its finish from the project and has a duct standing in its
 * recess. `typed` has a type, and the same duct. `studs` is a stud wall with the project's finish: a pipe between its
 * studs runs half over the top of the recess, and another leaves through the end where the wall `end` stands.
 */
function building(): Model {
  const m = new Model();
  const wall = (id: string, start: { x: number; y: number }, end: { x: number; y: number }, thicknessMm: number) =>
    withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "lvl-1", size: { thicknessMm, heightMm: 3000 }, placement: { kind: "line", start, end } }));
  m.ok(finish("concrete"));
  for (const id of ["gyp", "stud"]) m.ok({ type: "save_catalog_entry", entry: { type: "material", id: `project.${id}`, name: id, category: "finish", color: "#cccccc" } } as unknown as Command);
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.w", name: "W", layers: [{ materialId: "project.gyp", thicknessMm: 16 }, { materialId: "project.stud", thicknessMm: 89, function: "structure", studSpace: true }, { materialId: "project.gyp", thicknessMm: 16 }] } } as unknown as Command);
  wall("solid", { x: 0, y: 0 }, { x: 6000, y: 0 }, 200);
  wall("typed", { x: 0, y: 5000 }, { x: 6000, y: 5000 }, 200);
  wall("studs", { x: 0, y: 10000 }, { x: 6000, y: 10000 }, 121);
  wall("end", { x: 6000, y: 8000 }, { x: 6000, y: 12000 }, 200);
  const of = (id: string) => m.head.elements[id] as Wall;
  m.put(wallType("EXTERIOR"),
    { ...of("solid"), cuts: [recess()], values: { "material.id": "project.finish" } },
    { ...of("typed"), cuts: [recess()], typeId: "type" } as unknown as BimElement,
    { ...of("studs"), cuts: [recess({ toMm: 3600, depthMm: 90 })], values: { "material.id": "project.finish", "material.layer_set": "project.w" } });
  for (const [idPrefix, y] of [["d1", 50], ["d2", 5050]] as const) m.ok({ type: "route_run", idPrefix, levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: 50, height: 50 }, elevationMm: 1000, system: SUPPLY, points: [{ x: 2200, y }, { x: 2800, y }] });
  for (const [idPrefix, from, to, elevationMm] of [["over", 2100, 3500, 2000], ["out", 4000, 6060, 2400]] as const) {
    m.ok({ type: "route_run", idPrefix, levelId: "lvl-1", domain: "pipe", size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, elevationMm, system: { id: "cw", kind: "domestic_cold_water", name: "Cold water" }, points: [{ x: from, y: 10000 }, { x: to, y: 10000 }] });
  }
  return m;
}

const fresh = (model: ModelState): LintEngine => {
  const engine = new LintEngine();
  engine.build(model);
  return engine;
};
/** Hard and soft clashes with a wall, as "rule: what it clashes with". */
const walls = (engine: LintEngine): string[] => engine.check(COORDINATION).filter((f) => f.rule.startsWith("clash-")).map((f) => `${f.id} ${f.message}`).sort();

/** The ids two revisions differ in. */
const changed = (a: ModelState, b: ModelState): string[] => [...new Set([...Object.keys(a.elements), ...Object.keys(b.elements)])].filter((id) => a.elements[id] !== b.elements[id]);

function follow(engine: LintEngine, before: ModelState, after: ModelState): { readonly news: readonly string[]; readonly resolved: readonly string[] } {
  const changedIds = changed(before, after);
  const [was, now] = [fresh(before).check(COORDINATION), fresh(after).check(COORDINATION)];
  const [wasIds, nowIds] = [new Set(was.map((f) => f.id)), new Set(now.map((f) => f.id))];
  const options = { config: config({ ruleset: "coordination", max_findings: 50 }) };
  const block = lintEdit(engine, { before, after, changedIds, options, budgetMs: Infinity });
  expect(block.status).toBe("ok");
  const ofRule = (list: readonly { readonly rule: string; readonly ids: readonly string[] }[]) => list.map((f) => [f.rule, ...[...f.ids].sort()].join(" ")).sort();
  const news = ofRule(now.filter((f) => !wasIds.has(f.id)).map((f) => ({ rule: f.rule, ids: f.elementIds })));
  const resolved = was.filter((f) => !nowIds.has(f.id)).map((f) => f.id).sort();
  expect(ofRule(block.new)).toEqual(news);
  expect(block.resolved).toEqual(resolved);
  expect(walls(engine)).toEqual(walls(fresh(after)));
  return { news, resolved };
}

type Edit = (m: Model) => void;
const set = (id: string, over: Partial<Wall>): Edit => (m) => m.put({ ...(m.head.elements[id] as Wall), ...over });
const glaze: Edit = (m) => void m.ok(finish("glass"));

it.each<[string, Edit]>([
  ["its project finish turns to glass", glaze],
  ["its type turns to a curtain wall", (m) => m.put(wallType("CURTAIN"))],
  ["it takes another type", (m) => { m.put({ ...wallType("CURTAIN"), id: "other" } as BimElement); set("typed", { typeId: "other" as Wall["typeId"] })(m); }],
  ["its recess goes", set("solid", { cuts: [] })],
  ["its recess gets shallower", set("solid", { cuts: [recess({ depthMm: 60 })] })],
  ["it gets thicker", set("typed", { thickness: 400 })],
  ["the wall at its end moves away", (m) => set("end", { start: { x: 7500, y: 8000 }, end: { x: 7500, y: 12000 } })(m)],
])("finds the clashes of a recessed wall again when %s, and when that is undone", (_, edit) => {
  const m = building();
  const engine = fresh(m.head);
  walls(engine);
  const before = m.head;
  edit(m);
  const there = follow(engine, before, m.head);
  expect(there.news.some((f) => f.startsWith("clash-hard"))).toBe(true);
  const after = m.head;
  m.head = { ...before, revision: (after.revision + 1) as ModelState["revision"] };
  const back = follow(engine, after, m.head);
  expect(back.resolved).toHaveLength(there.news.length);
});

it("finds a pipe between the studs again when only the wall's layer set, or a layer's material, loses the stud space", () => {
  const layers = (core: object) => ({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.w", name: "W", layers: [{ materialId: "project.gyp", thicknessMm: 16 }, { materialId: "project.stud", thicknessMm: 89, function: "structure", ...core }, { materialId: "project.gyp", thicknessMm: 16 }] } }) as unknown as Command;
  const stud = (category: string, id = "project.stud") => ({ type: "save_catalog_entry", entry: { type: "material", id, name: "stud", category, color: "#cccccc" } }) as unknown as Command;
  for (const [first, then] of [[[], layers({ studSpace: false })], [[stud("framing"), layers({})], stud("masonry")]] as const) {
    const m = building();
    set("studs", { cuts: [] })(m);
    for (const command of first) m.ok(command);
    const engine = fresh(m.head);
    walls(engine);
    const before = m.head;
    m.ok(then);
    expect(changed(before, m.head)).toHaveLength(1);
    const { news } = follow(engine, before, m.head);
    expect(news.filter((f) => f.startsWith("clash-hard over") && f.endsWith("studs")).length).toBeGreaterThan(0);
    const merged = mergeProposalChecks(m.head, changed(before, m.head), { top: 50 });
    expect(merged.top.some((f) => f.rule === "clash-hard" && f.elementIds.includes("studs"))).toBe(true);
  }
  // Where the material's record is taken away, only the model before that says which walls it reached.
  const m = building();
  set("studs", { cuts: [] })(m);
  const [joist = ""] = m.ok(stud("framing", "project.joist"));
  m.ok(layers({ materialId: "project.joist" }));
  const { [joist]: record, ...rest } = m.head.elements;
  expect(record?.kind).toBe("service_catalog");
  const without = { ...m.head, elements: rest, revision: m.head.revision + 1 } as ModelState;
  const engine = fresh(m.head);
  walls(engine);
  expect(follow(engine, m.head, without).news.filter((f) => f.startsWith("clash-hard over") && f.endsWith("studs")).length).toBeGreaterThan(0);
});

it("lets a pipe between the studs be again when the finish turns to glass, since the recess that broke into them is gone", () => {
  const m = building();
  const engine = fresh(m.head);
  expect(walls(engine).filter((f) => f.startsWith("clash-hard") && f.includes("over"))).toHaveLength(1);
  const before = m.head;
  glaze(m);
  expect(follow(engine, before, m.head).resolved.filter((id) => id.startsWith("clash-hard") && id.includes("over"))).toHaveLength(1);
});

it("counts a pipe the branch didn't touch in a merge's checks, with a new index and a kept one", () => {
  const m = building();
  const reuse = new ProposalCheckReuse();
  mergeProposalChecks(m.head, ["solid"], { reuse });
  const before = m.head;
  glaze(m);
  const ids = changed(before, m.head);
  const hard = (checks: ReturnType<typeof mergeProposalChecks>) => checks.top.filter((f) => f.rule === "clash-hard").map((f) => [...f.elementIds].sort().join("+"));
  expect(hard(mergeProposalChecks(m.head, ids, { reuse, top: 50 }))).toEqual([expect.stringMatching(/^d1.*\+solid$/)]);
  expect(hard(mergeProposalChecks(m.head, ids, { top: 50 }))).toEqual([expect.stringMatching(/^d1.*\+solid$/)]);
});
