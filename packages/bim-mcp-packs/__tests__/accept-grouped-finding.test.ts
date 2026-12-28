/**
 * @jest-environment node
 *
 * Accepting a grouped finding looks it up by its id. The id of a group too long to list names only a few elements, and
 * the lookup must find the finding from those, without checking the whole model.
 */
import { DEFAULT_SETTINGS, planCommit, type ModelState, type Sheet } from "@permitzip/bim-kernel";
import { ALL_RULES, DEFAULT_LINT_CONFIG, LintEngine, findingIdElementIds, firstOf, type RuleDef } from "@permitzip/bim-lint";
import { dispositionFromLintAcceptance } from "../../bim-kernel/src/findings/lint-acceptance";
import { dispositionRecord } from "../../bim-kernel/src/findings/record";
import { findingIdSubjects, findingTrace } from "../../bim-kernel/src/findings/trace";
import { Model, id } from "../../bim-lint/__tests__/fixtures";
import { lookupCurrentFinding } from "../src/coordination/lint";
import { memoryLintStores } from "../src/coordination/local";

/** No time for a whole-model check: only a lookup from the elements the id names can answer. */
const NO_TIME = 0;

const RULE = "custom.levels";
const names = (n: number) => Array.from({ length: n }, (_, i) => `level-number-${String(i).padStart(2, "0")}`);
const grouped: RuleDef = {
  id: RULE, version: 1, pack: "custom_addon", severity: "warning", title: "Levels", scope: "element", kinds: ["level"],
  run: (ctx, el) => {
    const ids = Object.values(ctx.model.elements).filter((e) => e.kind === "level").map((e) => e.id).sort();
    if (el.id !== ids[0]) return;
    ctx.emit({ rule: RULE, severity: "warning", ...firstOf(ids, 8), at: { level: "", x_ft: 0, y_ft: 0, z_ft: 0 }, message: `${ids.length} levels` });
  },
};
function levels(n: number): { model: ModelState; engine: LintEngine } {
  let model: ModelState = { modelId: "grouped", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  names(n).forEach((levelId, i) => {
    const d = planCommit(model, [], { idempotencyKey: `grouped-finding-${i}`, baseRevision: model.revision, actor: { id: "user:reviewer", name: "Reviewer", kind: "human" }, command: { type: "create_level", levelId, name: levelId, elevationMm: i * 3000 } });
    if (!d.ok) throw new Error(d.error.message);
    model = d.model;
  });
  const engine = new LintEngine([...ALL_RULES, grouped]);
  engine.build(model, []);
  return { model, engine };
}

it("finds a group of 40 by its shortened id, and calls a smaller group's id missing", () => {
  const { model, engine } = levels(40);
  const [finding] = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.rule === RULE);
  if (!finding) throw new Error("no finding");
  expect(finding.elementIds).toEqual(names(8));
  expect(finding).not.toHaveProperty("group");
  // Longer than any id of a group that fits its list, and no longer than the tools take.
  expect(finding.id.length).toBeGreaterThan(160);
  expect(finding.id.length).toBeLessThanOrEqual(200);
  // Every id read back is a whole one.
  expect(findingIdElementIds(finding.id).length).toBeGreaterThan(0);
  expect(names(40)).toEqual(expect.arrayContaining(findingIdElementIds(finding.id)));
  expect(lookupCurrentFinding(engine, model, DEFAULT_LINT_CONFIG, finding.id, NO_TIME)).toMatchObject({ status: "found", finding: { id: finding.id } });
  const smaller = levels(39).engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).find((f) => f.rule === RULE);
  expect(lookupCurrentFinding(engine, model, DEFAULT_LINT_CONFIG, smaller?.id ?? "")).toEqual({ status: "missing" });
});

/** A sheet with notes on top of each other, and the finding about it. */
function crowded(sheetId: string, noteIds: readonly string[]) {
  const m = new Model();
  m.put({ id: id(sheetId), kind: "sheet", number: "G-1", title: "Notes", viewIds: [], version: 0, authoredRev: {}, partition: { level: "project", zone: "documents", discipline: "architecture" } } as Sheet);
  noteIds.forEach((itemId, i) => m.ok({ type: "add_drawing_item", itemId, ownerId: sheetId, shape: "text", points: [{ x: 60 + i / 10, y: 60 }], text: "VERIFY IN FIELD" }));
  const engine = new LintEngine(ALL_RULES);
  engine.build(m.head, []);
  const finding = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).find((f) => f.rule === "labels-collide-on-sheet");
  if (!finding) throw new Error("no finding");
  return { model: m.head, engine, finding };
}

it("finds a crowded sheet by its id from the sheet alone, whose notes sort before it", () => {
  const { model, engine, finding } = crowded("sheet-1", Array.from({ length: 40 }, (_, i) => `a-note-with-a-long-id-${i}`));
  expect(findingIdElementIds(finding.id)[0]).toBe("sheet-1");
  expect(lookupCurrentFinding(engine, model, DEFAULT_LINT_CONFIG, finding.id, NO_TIME)).toMatchObject({ status: "found", finding: { id: finding.id } });
  // A stored decision on it still says which sheet it was about.
  expect(findingIdSubjects(`lint_rule:${finding.id}`, model)).toContain("sheet-1");
});

describe("a sheet whose id is too long to go in the finding's id", () => {
  const SHEET = "z".repeat(102);
  const { model, engine, finding } = crowded(SHEET, [...Array.from({ length: 10 }, (_, i) => `a${i}`), "b0", "b1"]);

  it("the notes that do fit don't pass for what the finding is about, and still lead a lookup to it", () => {
    expect(finding.id).toMatch(/^labels-collide-on-sheet:\|a0\|a1\|/);
    expect(finding.id.length).toBeLessThanOrEqual(200);
    expect(findingIdSubjects(`lint_rule:${finding.id}`, model)).toEqual([]);
    expect(lookupCurrentFinding(engine, model, DEFAULT_LINT_CONFIG, finding.id, NO_TIME)).toMatchObject({ status: "found", finding: { id: finding.id } });
  });

  it("recognises a saved pre-marker acceptance only for the original membership", async () => {
    // The exact key written by #3295 for this sheet and twelve notes.
    const previous = "labels-collide-on-sheet:a0|a1|a2|a3|a4|a5|a6|a7|a8|a9|b0|b1||||||||||||||||||||||||||||#group:13:6bb66d7b5e5f7defb6a297f0ac5695cfddba63a8a77de4fba53d70f3761456cb";
    const store = memoryLintStores();
    await store.accept({}, "p", "m", { findingId: previous, rule: finding.rule, reason: "The notes are to be moved" });
    const accepted = await store.acceptedIds({}, "p", "m");
    const reopened = crowded(SHEET, [...Array.from({ length: 10 }, (_, i) => `a${i}`), "b0", "b1"]);
    const changed = crowded(SHEET, [...Array.from({ length: 10 }, (_, i) => `a${i}`), "b0", "b2"]);
    const visible = (check: LintEngine) => check.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, accepted }).filter((f) => f.rule === finding.rule);
    expect(visible(reopened.engine)).toEqual([]);
    expect(visible(changed.engine)).toHaveLength(1);
    expect(lookupCurrentFinding(reopened.engine, reopened.model, DEFAULT_LINT_CONFIG, previous, NO_TIME)).toMatchObject({ status: "found" });
    expect(lookupCurrentFinding(changed.engine, changed.model, DEFAULT_LINT_CONFIG, previous)).toEqual({ status: "missing" });
  });

  it("the stored decision names the sheet from the elements accepted with it", async () => {
    const row = await memoryLintStores().accept({}, "p", "m", { findingId: finding.id, rule: finding.rule, reason: "The notes are to be moved", elementIds: finding.elementIds });
    const read = dispositionFromLintAcceptance(row);
    if (!read.ok) throw new Error(read.reason);
    const decision = dispositionRecord(read.value);
    const after = { ...model, elements: { ...model.elements, [decision.id]: decision } } as ModelState;
    const [entry] = findingTrace(after, { elementIds: [SHEET] }).entries;
    expect(entry).toMatchObject({ findingId: `lint_rule:${finding.id}`, standing: "accepted_known", decision: { reason: "The notes are to be moved" } });
    expect(entry?.subjects).toEqual([...finding.elementIds].sort());
  });
});
