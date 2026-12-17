/** @jest-environment node */
// Batch 12a: an explicit exit designation on doors. Yes makes a door an exit door for the exit and egress checks, No
// says it isn't one, and a door left blank keeps OP-7's marker (a supplied occupant load). Made-up doors, sets and
// tables in a synthetic fixture only.
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import { commandSchema, executeCommand, fieldProviderRegistry, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { bindModelPacks, unbindModelPacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit } from "@permitzip/bim-lint";
import { kernelScheduleEvaluator } from "../../bim-sync/src/schedules/kernel-evaluator";
import * as src from "../src";
import { saveExitTable } from "./fixtures/exit-table";
import { apply, door, emptyModel, level, openingsSet, saveSet, setValues, wall } from "./helpers/model";

const set = openingsSet();
const R = src.RULE_IDS;
const KEY = "openings.egress_door";

interface Opts {
  readonly designated?: unknown;
  readonly load?: unknown;
  readonly mechanicalLock?: string;
  readonly electrifiedLock?: string;
  readonly egressSide?: string;
  readonly mark?: string;
  readonly view?: boolean;
}

/** One unrated door D-1 that swings with egress, with set HW-1; the designation, load and lock vary. */
function model(o: Opts = {}): ModelState {
  const values: Record<string, unknown> = { "architecture.door_operation": "SINGLE_SWING_LEFT", "openings.egress_direction": "INWARD", "openings.hardware_set": "HW-1" };
  if (o.load !== undefined) values["openings.occupant_load"] = o.load;
  if (o.designated !== undefined) values[KEY] = o.designated;
  const definition = src.DOOR_SCHEDULE.item.definition;
  return apply(set, emptyModel("openings-exit-designation"), [
    level,
    wall("W-1", 0),
    { ...door("D-1", "W-1", {}, 900), side: 1, ...(o.mark ? { mark: o.mark } : {}) },
    saveSet("HW-1", { mechanicalLock: o.mechanicalLock, electrifiedLock: o.electrifiedLock, egressSide: o.egressSide }),
    setValues(["D-1"], values),
    saveExitTable(),
    ...(o.view ? [{ type: "create_view", viewId: "doors", name: definition.name, viewType: "schedule", props: { scheduleV2: definition } }] : []),
  ]);
}

const found = (m: ModelState) =>
  runPackLint(m, set)
    .filter((f) => f.rule.startsWith("openings."))
    .map((f) => [f.rule, f.message])
    .sort((a, b) => a[0]!.localeCompare(b[0]!));
const rules = (m: ModelState) => found(m).map(([r]) => r);

const LOCK_SEVERAL = "D-1: once locked, takes more than one operation to exit, with or without power (hardware set HW-1).";

describe("the Designated exit (Openings) field", () => {
  it("is a boolean door parameter in the exit door set, beside the occupant load", () => {
    expect(src.EGRESS_DOOR_KEY).toBe(KEY);
    const p = src.EXIT_PARAMETER_SET.parameters.find((q) => q.key === KEY);
    expect(p && { label: p.label, valueType: p.valueType, classes: p.classes, group: p.group }).toStrictEqual({ label: "Designated exit (Openings)", valueType: "boolean", classes: ["arch.door"], group: "Openings" });
  });

  it("reaches the Inspector's field registry on doors, written with set_element_values (form output)", () => {
    const m = model({ designated: true });
    const out = withPackSet(set, () => {
      const f = fieldProviderRegistry().field("arch.door", KEY);
      return [f?.label, f?.valueType, f?.writer, f?.read?.(m.elements["D-1"]!, { elements: m.elements })];
    });
    expect(out).toStrictEqual(["Designated exit (Openings)", "boolean", { kind: "command", command: "set_element_values", argument: KEY }, true]);
  });

  it("is an EXIT column in the door hardware schedule (schedule output)", () => {
    const def = src.DOOR_SCHEDULE.item;
    expect(def.definition.columns.find((c) => c.id === KEY)).toStrictEqual({ id: KEY, kind: "field", path: KEY, heading: "EXIT" });
    expect(def.revision).toBe(2);
    const m = model({ designated: true, view: true });
    bindModelPacks(m.modelId, set);
    try {
      const opened = kernelScheduleEvaluator().open(m, { viewId: "doors" });
      if (!opened.ok) throw new Error(opened.message);
      const rows = opened.instance.rows();
      // The schedule engine keeps a boolean column as 1 and 0.
      const col = rows.values.get(KEY);
      expect([col?.values[rows.elementIds.indexOf("D-1")], rows.columns.find((c) => c.id === KEY)?.valueType]).toStrictEqual([1, "boolean"]);
    } finally {
      unbindModelPacks(m.modelId);
    }
  });
});

describe("which doors the exit and egress checks treat as exit doors", () => {
  it("left blank with no load, as before batch 12: not an exit door, so a lock needing two operations raises nothing", () => {
    expect(found(model({ mechanicalLock: "several_operations" }))).toStrictEqual([]);
  });

  it("left blank with a load: OP-7's marker, as before", () => {
    expect(found(model({ load: 60, mechanicalLock: "several_operations" }))).toStrictEqual([[R.egressLockOperation, LOCK_SEVERAL]]);
  });

  it("Yes with no load: the lock rules run, and width and swing are reported not checked", () => {
    expect(found(model({ designated: true, mechanicalLock: "several_operations" }))).toStrictEqual([
      [R.egressLockOperation, LOCK_SEVERAL],
      [R.exitNotChecked, "D-1: exit door not checked; no occupant load (Occupant load served (Openings)), so width and swing aren't checked."],
    ]);
  });

  it("Yes with no load: a fail-secure lock that holds the egress side raises egress_blocked", () => {
    expect(rules(model({ designated: true, electrifiedLock: "fail_secure", egressSide: "held_when_locked" }))).toStrictEqual([R.egressBlocked, R.exitNotChecked]);
  });

  it("Yes with a load: width and swing are checked as before", () => {
    expect(rules(model({ designated: true, load: 150 }))).toStrictEqual([R.exitClearWidth]);
    expect(found(model({ designated: true, load: 60 }))).toStrictEqual([]);
  });

  it("No with a load: no exit or egress check runs, and the info says why", () => {
    expect(found(model({ designated: false, load: 60, mechanicalLock: "several_operations" }))).toStrictEqual([
      [R.exitNotChecked, "D-1: not checked as an exit; it's marked No (Designated exit (Openings)), though an occupant load is supplied."],
    ]);
  });

  it("No with no load: nothing", () => {
    expect(found(model({ designated: false, mechanicalLock: "several_operations" }))).toStrictEqual([]);
  });

  it("a designation that doesn't read: the lock rules still run, width and swing don't, and the info quotes it", () => {
    const say = 'D-1: exit door not checked; Designated exit (Openings) reads "yes", not Yes or No.';
    expect(found(model({ designated: "yes", load: 60, mechanicalLock: "several_operations" }))).toStrictEqual([
      [R.egressLockOperation, LOCK_SEVERAL],
      [R.exitNotChecked, say],
    ]);
    // A load that would fail the width check isn't read while the designation doesn't read.
    expect(found(model({ designated: "yes", load: 150 }))).toStrictEqual([[R.exitNotChecked, say]]);
    expect(found(model({ designated: "yes" }))).toStrictEqual([[R.exitNotChecked, say]]);
  });

  it("an empty designation is left blank", () => {
    expect(found(model({ designated: "", load: 60, mechanicalLock: "several_operations" }))).toStrictEqual([[R.egressLockOperation, LOCK_SEVERAL]]);
  });

  it("a 40-character mark keeps each new reason's outcome inside the 160-character cap", () => {
    const mark = "M".repeat(40);
    const cases: ReadonlyArray<readonly [Opts, string]> = [
      [{ designated: true }, "exit door not checked; no occupant load"],
      [{ designated: false, load: 60 }, "not checked as an exit; it's marked No"],
      [{ designated: "y".repeat(80) }, "exit door not checked; Designated exit (Openings) reads"],
    ];
    for (const [o, start] of cases) {
      const msgs = found(model({ ...o, mark })).filter(([r]) => r === R.exitNotChecked).map(([, m]) => m!);
      expect(msgs.length).toBe(1);
      expect([msgs[0]!.length <= 160, msgs[0]!.startsWith(`${mark}: ${start}`)]).toStrictEqual([true, true]);
    }
  });
});

describe("per edit", () => {
  // Test the two egress verdicts independently of machine load. Exercise the
  // deadline path with a deliberately exhausted budget in its own control.
  function edit(before: ModelState, raw: unknown, budgetMs = Number.POSITIVE_INFINITY) {
    return withPackSet(set, () =>
      withUpgradePolicy(
        () => true,
        () => {
          const engine = new LintEngine();
          engine.build(before);
          const res = executeCommand(before, commandSchema.parse(raw));
          if (!res.ok) throw new Error(res.error.message);
          const after: ModelState = { ...res.model, revision: (before.revision + 1) as Revision };
          return { engine, after, block: lintEdit(engine, { before, after, budgetMs, changedIds: [...res.changedIds, ...res.removedIds].map(String), options: { config: DEFAULT_LINT_CONFIG } }) };
        },
      ),
    );
  }

  it("defers an expired exit check but advances to the new model for a full check", () => {
    const blank = model({ mechanicalLock: "several_operations" });
    const { engine, after, block } = edit(blank, setValues(["D-1"], { [KEY]: true }), 0);
    expect(block.status).toBe("deferred");
    expect(block.reason).toContain("lint budget");
    expect(engine.revision).toBe(after.revision);
    const rules = withPackSet(set, () => engine.check({ config: DEFAULT_LINT_CONFIG }).map((f) => f.rule));
    expect(rules).toEqual(expect.arrayContaining([R.egressLockOperation, R.exitNotChecked]));
  });

  it("designating a door raises its egress finding, and clearing the designation resolves it", () => {
    const blank = model({ mechanicalLock: "several_operations" });
    const on = edit(blank, setValues(["D-1"], { [KEY]: true }));
    expect(on.block.status).toBe("ok");
    expect(on.block.new.map((f) => f.rule).sort()).toStrictEqual([R.egressLockOperation, R.exitNotChecked]);
    const off = edit(on.after, setValues(["D-1"], { [KEY]: null }));
    expect(off.block.status).toBe("ok");
    expect(off.block.new).toStrictEqual([]);
    expect(off.block.resolved.length).toBe(2);
  });
});
