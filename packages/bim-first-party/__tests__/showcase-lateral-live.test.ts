/**
 * @jest-environment node
 *
 * S-612 kept live: after a real command edits a wall's hosted opening, a wall's type assignment or the ASCE 7 Code of
 * Record, an incremental lint run (advance, then run on what changed) gives exactly the lateral findings a fresh build
 * gives, and the S-612 sheet's dependency set named what changed, so its block re-runs.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { commandSchema, executeCommand, withUpgradePolicy, type Command, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, activeLintRules, type Finding } from "@permitzip/bim-lint";
import { LATERAL_BLOCK_DEPENDENCY, lateralSettingValues, lateralSystemOf, readLateralSettings } from "@permitzip/bim-pack-structural";
import { copyOfShowcase } from "@permitzip/bim-first-party/seed";
import { LATERAL_SHOWCASE_IDS } from "../src/seed/showcase-lateral";

const model = copyOfShowcase("showcase-s612-live");
const ids = LATERAL_SHOWCASE_IDS;
const FT = 304.8;
const IN = 25.4;
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const lateral = (fs: readonly Finding[]) => fs.filter((f) => f.rule.startsWith("struct.lateral_")).map((f) => `${f.rule}|${f.subject}`).sort();
// Index the whole campus. Each edit compares all active lateral rules, without also
// running every other trade's unrelated checks on every before-and-after state.
const lateralEngine = () => {
  const rules = activeLintRules().filter((rule) => rule.id.startsWith("struct.lateral_"));
  expect(rules.map((rule) => rule.id)).toEqual(expect.arrayContaining(["struct.lateral_load_path", "struct.lateral_review"]));
  return new LintEngine(rules);
};
const fresh = (m: ModelState) => withModelStatePacks(m, () => {
  const engine = lateralEngine();
  engine.build(m, []);
  return lateral(engine.check({ config: DEFAULT_LINT_CONFIG }));
});
const freshCache = new Map<ModelState, readonly string[]>();
const freshOnce = (m: ModelState) => {
  let f = freshCache.get(m);
  if (!f) freshCache.set(m, (f = fresh(m)));
  return f;
};
const changedBetween = (a: ModelState, b: ModelState) => [...new Set([...Object.keys(a.elements), ...Object.keys(b.elements)])].filter((id) => a.elements[id] !== b.elements[id]);
const sheetDeps = (m: ModelState) => withModelStatePacks(m, () => {
  const out = new Set<ElementId>();
  LATERAL_BLOCK_DEPENDENCY.collect(m.elements, ids.system as ElementId, out);
  return new Set<string>(out);
});

/** Build on `before`, advance to `after` with only what changed, and run on that. */
function live(before: ModelState, after: ModelState) {
  const engine = withModelStatePacks(before, lateralEngine);
  withModelStatePacks(before, () => engine.build(before, []));
  const changed = changedBetween(before, after);
  engine.advance(after, changed);
  const incremental = withModelStatePacks(after, () => lateral(engine.run({ box: null, documents: [], changed }, { config: DEFAULT_LINT_CONFIG, previous: before })));
  return { changed, incremental, fresh: fresh(after), was: freshOnce(before), sheetSaw: changed.filter((id) => sheetDeps(before).has(id) || sheetDeps(after).has(id)) };
}

describe("S-612 live: checks and the sheet follow the edits they read", () => {
  it("a door taken out of the lower south wall", () => {
    const after = run(model, { type: "delete_elements", ids: [ids.openings[0] ?? ""], policy: "disconnect" } as Command);
    const r = live(model, after);
    expect(r.fresh).not.toEqual(r.was);
    expect(r.incremental).toEqual(r.fresh);
    expect(r.sheetSaw).toContain(ids.openings[0]);
  });

  it("a window cut into the full-height piece of the lower south wall", () => {
    const after = run(model, {
      type: "create_hosted", elementId: "s612-live-window", kind: "opening", openingType: "window", hostId: ids.lowerWalls[0] ?? "", s: Math.round(20 * FT), side: 1, mark: "S612-W9",
      size: { widthMm: Math.round(48 * IN), heightMm: Math.round(48 * IN) }, values: { "opening.sill_mm": Math.round(36 * IN) },
    } as Command);
    // The 19 ft piece becomes two counted pieces (the findings' text can stay the same): the read and the sheet change.
    const pieces = (m: ModelState) => withModelStatePacks(m, () => lateralSystemOf(m.elements, m.elements[ids.system] as never)?.segments.filter((x) => x.lineId === "FA").length);
    expect(pieces(model)).toBe(3);
    expect(pieces(after)).toBe(4);
    const r = live(model, after);
    expect(r.incremental).toEqual(r.fresh);
    expect(r.sheetSaw).toContain("s612-live-window");
  });

  it("a wall given a type that states no hold-down", () => {
    const s = readLateralSettings(model.elements[ids.system] as never).settings;
    const sw1 = s.wallTypes.SW1;
    if (!s.basis || !sw1) throw new Error("no basis or SW1");
    const { holdDown: _holdDown, ...noHoldDown } = sw1;
    const v = lateralSettingValues({ ...s, basis: s.basis, wallTypes: { ...s.wallTypes, SW3: noHoldDown }, lines: s.lines.map((l) => (l.id === "FA" ? { ...l, walls: l.walls.map((w) => ({ ...w, type: "SW3" })) } : l)) });
    if ("refused" in v) throw new Error(v.refused);
    const after = run(model, { type: "set_element_values", elementIds: [ids.system], values: v.values } as Command);
    const r = live(model, after);
    expect(r.fresh.some((f) => f.includes("hold-down-missing"))).toBe(true);
    expect(r.incremental).toEqual(r.fresh);
    expect(r.sheetSaw).toContain(ids.system);
  });

  it("the ASCE 7 Code of Record withdrawn", () => {
    const after = run(model, { type: "delete_elements", ids: ["det-code-structural-asce7"], policy: "disconnect" } as Command);
    const r = live(model, after);
    expect(r.fresh.some((f) => f.includes("code-of-record"))).toBe(true);
    expect(r.incremental).toEqual(r.fresh);
    expect(r.sheetSaw).toContain("det-code-structural-asce7");
  });
});
