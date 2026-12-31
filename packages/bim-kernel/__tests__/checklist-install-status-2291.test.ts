/**
 * @jest-environment node
 *
 * #2291 / #2286: pure kernel planner (`planInstallStatusFromChecklist`) maps
 * per-(elementId, checkId) inspection outcomes against a Checklist or
 * ChecklistTemplate and each element's stored `installStatus` record.
 *
 * Fail-closed invariants verified here:
 * - Only elements whose required checks ALL pass and satisfy `nextInstallRecord`
 *   are marked `eligible`.
 * - Failed, missing/unrecorded (`not_inspected`), conflicting, invalid-date,
 *   unknown-check, 0-row, unreadable-status, or not-yet-installed elements stay
 *   in `blocked` with exact check IDs and reasons.
 * - Elements already at `targetStatus` on or before `on` land in `alreadyAtStatus`
 *   (unless `replace: true`), avoiding redundant no-op edits.
 * - Unknown elements, unknown checks, invalid dates, and conflicting outcomes
 *   are surfaced in `problems`.
 */
import {
  INSTALL_NOTE_MAX_LENGTH,
  checklist,
  checklistCheckId,
  checklistInstallStatusOptionsProblem,
  formatChecklistStatusNote,
  planInstallStatusFromChecklist,
  type BimElement,
  type Checklist,
  type ChecklistTemplate,
  type ModelState,
  type Wall,
} from "../src";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

const WALL_TEMPLATE: ChecklistTemplate = {
  name: "Level 1 wall pre-cover inspection",
  filter: { classes: ["arch.wall"], levels: ["Level 1"] },
  items: ["Plumb and aligned", "Fasteners verified", "Tagged"],
};

const DOOR_TEMPLATE: ChecklistTemplate = {
  name: "Level 1 door inspection",
  filter: { classes: ["arch.door"], levels: ["Level 1"] },
  items: ["Frame square", "Hardware operates"],
};

function setupModel(): ModelState {
  let m = threeOffices();
  // Record W-11, W-12, W-13, W-14 installed; leave W-15 not_started; record W-14 already inspected.
  m = commit(m, { type: "set_install_status", elementIds: ["W-11", "W-12", "W-13", "W-14"], status: "installed", on: "2027-01-10", by: "Crew A" });
  m = commit(m, { type: "set_install_status", elementIds: ["W-14"], status: "inspected", on: "2027-01-12", by: "QC A" });
  return m;
}

describe("#2291 / #2286 planInstallStatusFromChecklist", () => {
  it("refuses ambiguous aliases and rows for elements absent from the printed list", () => {
    const m = setupModel();
    const list = checklist(m.elements, { ...WALL_TEMPLATE, items: ["2", "Finish"] });
    const results = ["1", "2"].map((checkId) => ({ elementId: "W-11", checkId, outcome: "pass" as const }));
    const plan = planInstallStatusFromChecklist(m.elements, list, results, { on: "2027-01-15" });
    expect(plan.eligible).toHaveLength(0);
    expect(plan.problems.some((p) => p.message.includes("ambiguous"))).toBe(true);
    const explicit = results.map((r) => ({ ...r, checkId: "check_" + r.checkId }));
    expect(planInstallStatusFromChecklist(m.elements, list, explicit, { on: "2027-01-15" }).eligible).toHaveLength(1);
    expect(planInstallStatusFromChecklist(m.elements, { ...list, elements: [] }, explicit, { on: "2027-01-15" }).eligible).toHaveLength(0);
  });

  it("does not advance from a partial, duplicated or relabeled set of printed rows", () => {
    const m = setupModel();
    const list = checklist(m.elements, WALL_TEMPLATE);
    const others = list.rows.filter((r) => r.elementId !== "W-11");
    const own = list.rows.filter((r) => r.elementId === "W-11");
    const first = own[0];
    if (!first) throw new Error("Expected W-11 checks");
    const results = ["W-11", "W-12"].flatMap((elementId) =>
      own.map((row) => ({ elementId, checkId: String(row.itemNumber), outcome: "pass" as const })));
    for (const rows of [[first], [first, first, ...own.slice(1)], [{ ...first, item: "Different inspection" }, ...own.slice(1)]]) {
      const plan = planInstallStatusFromChecklist(m.elements, { ...list, rows: [...others, ...rows] }, results, { on: "2027-01-15" });
      expect(plan.eligible.map((e) => e.elementId)).toEqual(["W-12"]);
      expect(plan.blocked.find((e) => e.elementId === "W-11")?.reason).toMatch(/checklist rows/i);
    }
  });

  it("advances only all-pass installed elements, categorizes already-inspected, and blocks failed/pending/not-installed elements", () => {
    const m = setupModel();
    const list = checklist(m.elements, WALL_TEMPLATE);
    expect(list.elements.map((e) => e.elementId)).toEqual(expect.arrayContaining(["W-11", "W-12", "W-13", "W-14", "W-15"]));

    const plan = planInstallStatusFromChecklist(
      m.elements,
      list,
      [
        // W-11: all 3 checks pass (mixing canonical id, 1-based number, and case-insensitive item text).
        { elementId: "W-11", checkId: "check_1", outcome: "pass" },
        { elementId: "W-11", checkId: "2", outcome: "pass" },
        { elementId: "W-11", checkId: "tagged", outcome: "pass" },
        // W-12: 2 pass, 1 fail.
        { elementId: "W-12", checkId: "check_1", outcome: "pass" },
        { elementId: "W-12", checkId: "check_2", outcome: "fail", note: "Missing clips" },
        { elementId: "W-12", checkId: "check_3", outcome: "pass" },
        // W-13: 1 pass, 1 not_inspected, 1 missing.
        { elementId: "W-13", checkId: "check_1", outcome: "pass" },
        { elementId: "W-13", checkId: "check_2", outcome: "not_inspected" },
        // W-14: already inspected on 2027-01-12, all 3 pass.
        { elementId: "W-14", checkId: "check_1", outcome: "pass" },
        { elementId: "W-14", checkId: "check_2", outcome: "pass" },
        { elementId: "W-14", checkId: "check_3", outcome: "pass" },
        // W-15: all 3 pass, but not yet recorded installed!
        { elementId: "W-15", checkId: "check_1", outcome: "pass" },
        { elementId: "W-15", checkId: "check_2", outcome: "pass" },
        { elementId: "W-15", checkId: "check_3", outcome: "pass" },
      ],
      { on: "2027-01-15", by: "Inspector B", note: "North wing walk" },
    );

    expect(plan.targetStatus).toBe("inspected");
    expect(plan.on).toBe("2027-01-15");
    expect(plan.by).toBe("Inspector B");
    expect(plan.checks.map((c) => c.checkId)).toEqual(["check_1", "check_2", "check_3"]);

    // Only W-11 is eligible.
    expect(plan.eligible).toHaveLength(1);
    expect(plan.eligible[0]).toMatchObject({
      elementId: "W-11",
      previousStatus: "installed",
      targetStatus: "inspected",
      passedChecks: ["check_1", "check_2", "check_3"],
      note: "Level 1 wall pre-cover inspection (3/3 passed) — North wing walk",
    });

    // W-14 is already inspected on or before 2027-01-15.
    expect(plan.alreadyAtStatus).toEqual([
      { elementId: "W-14", tag: null, status: "inspected", recordedOn: "2027-01-12", recordedBy: "QC A" },
    ]);

    // W-12 (failed check_2), W-13 (pending check_2 & check_3), W-15 (not recorded installed).
    const byId = new Map(plan.blocked.map((b) => [b.elementId, b] as const));
    expect(byId.get("W-12")).toMatchObject({
      failedChecks: ["check_2"],
      pendingChecks: [],
      conflictingChecks: [],
    });
    expect(byId.get("W-12")?.reason).toMatch(/check_2.*Fasteners verified/);

    expect(byId.get("W-13")).toMatchObject({
      failedChecks: [],
      pendingChecks: ["check_2", "check_3"],
      conflictingChecks: [],
    });

    expect(byId.get("W-15")).toMatchObject({
      passedChecks: ["check_1", "check_2", "check_3"],
      failedChecks: [],
      pendingChecks: [],
    });
    expect(byId.get("W-15")?.reason).toMatch(/isn't recorded installed/);
    expect(plan.problems).toEqual([]);

    // Applying the eligible command through the real edit spine stores the provenance note cleanly.
    const applied = commit(m, {
      type: "set_install_status",
      elementIds: plan.eligible.map((e) => e.elementId),
      status: plan.targetStatus,
      on: plan.on,
      by: plan.by!,
      note: plan.eligible[0]!.note,
    });
    expect((applied.elements["W-11"] as Wall).installStatus).toEqual({
      installed: { on: "2027-01-10", by: "Crew A" },
      inspected: { on: "2027-01-15", by: "Inspector B", note: "Level 1 wall pre-cover inspection (3/3 passed) — North wing walk" },
    });
  });

  it("fails closed on conflicting duplicate outcomes and stays idempotent on matching duplicates", () => {
    const m = setupModel();
    const plan = planInstallStatusFromChecklist(
      m.elements,
      WALL_TEMPLATE,
      [
        // W-11: idempotent duplicate pass -> still eligible!
        { elementId: "W-11", checkId: "check_1", outcome: "pass" },
        { elementId: "W-11", checkId: "check_1", outcome: "pass" },
        { elementId: "W-11", checkId: "check_2", outcome: "pass" },
        { elementId: "W-11", checkId: "check_3", outcome: "pass" },
        // W-12: conflicting pass vs fail on check_1 -> blocked + problem!
        { elementId: "W-12", checkId: "check_1", outcome: "pass" },
        { elementId: "W-12", checkId: "check_1", outcome: "fail" },
        { elementId: "W-12", checkId: "check_2", outcome: "pass" },
        { elementId: "W-12", checkId: "check_3", outcome: "pass" },
      ],
      { on: "2027-01-15" },
    );

    expect(plan.eligible.map((e) => e.elementId)).toEqual(["W-11"]);
    const w12 = plan.blocked.find((b) => b.elementId === "W-12")!;
    expect(w12.conflictingChecks).toEqual(["check_1"]);
    expect(w12.reason).toMatch(/conflicting/i);
    expect(plan.problems).toContainEqual(expect.objectContaining({
      kind: "conflicting_outcome",
      elementId: "W-12",
      checkId: "check_1",
    }));
  });

  it("reports unknown elements, unknown checks, and invalid per-result dates in problems and blocks affected elements", () => {
    const m = setupModel();
    const plan = planInstallStatusFromChecklist(
      m.elements,
      WALL_TEMPLATE,
      [
        // Unknown element (not in model / not in checklist).
        { elementId: "NO-SUCH-EL", checkId: "check_1", outcome: "pass" },
        // Element in model (D-12) but not in WALL_TEMPLATE.
        { elementId: "D-12", checkId: "check_1", outcome: "pass" },
        // W-11 passes all 3, PLUS has an unknown checkId -> fail closed!
        { elementId: "W-11", checkId: "check_1", outcome: "pass" },
        { elementId: "W-11", checkId: "check_2", outcome: "pass" },
        { elementId: "W-11", checkId: "check_3", outcome: "pass" },
        { elementId: "W-11", checkId: "check_99", outcome: "pass" },
        // W-12 has an invalid result date -> fail closed!
        { elementId: "W-12", checkId: "check_1", outcome: "pass", on: "2027-02-30" },
        { elementId: "W-12", checkId: "check_2", outcome: "pass" },
        { elementId: "W-12", checkId: "check_3", outcome: "pass" },
        // W-13 has a result date AFTER options.on -> fail closed!
        { elementId: "W-13", checkId: "check_1", outcome: "pass", on: "2027-01-20" },
        { elementId: "W-13", checkId: "check_2", outcome: "pass" },
        { elementId: "W-13", checkId: "check_3", outcome: "pass" },
      ],
      { on: "2027-01-15" },
    );

    expect(plan.eligible).toEqual([]);
    expect(plan.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "unknown_element", elementId: "NO-SUCH-EL" }),
      expect.objectContaining({ kind: "unknown_element", elementId: "D-12" }),
      expect.objectContaining({ kind: "unknown_check", elementId: "W-11", checkId: "check_99" }),
      expect.objectContaining({ kind: "invalid_date", elementId: "W-12", checkId: "check_1" }),
      expect.objectContaining({ kind: "invalid_date", elementId: "W-13", checkId: "check_1" }),
    ]));
    expect(plan.blocked.map((b) => b.elementId)).toEqual(expect.arrayContaining(["W-11", "W-12", "W-13"]));
  });

  it("refuses invalid top-level dates and options fail-closed", () => {
    const m = setupModel();
    expect(checklistInstallStatusOptionsProblem({ on: "2027-02-30" })).toMatch(/YYYY-MM-DD/);
    expect(checklistInstallStatusOptionsProblem({ on: "2027-01-15", targetStatus: "not_started" })).toMatch(/inspected or installed/);
    expect(checklistInstallStatusOptionsProblem({ on: "2027-01-15", badOpt: true })).toMatch(/badOpt/);
    expect(() => planInstallStatusFromChecklist(m.elements, WALL_TEMPLATE, [], { on: "not-a-date" })).toThrow(/YYYY-MM-DD/);
    expect(() => planInstallStatusFromChecklist(m.elements, WALL_TEMPLATE, [], { on: "2027-01-15", targetStatus: "not_started" as never })).toThrow(/inspected or installed/);
  });

  it("supports targetStatus: 'installed', replace: true, and blocks already-inspected elements if a check fails", () => {
    const m = setupModel();
    // targetStatus: "installed" advances W-15 (not_started) and treats W-11 (installed) & W-14 (inspected) as alreadyAtStatus.
    const installPlan = planInstallStatusFromChecklist(
      m.elements,
      WALL_TEMPLATE,
      ["W-11", "W-14", "W-15"].flatMap((elementId) =>
        [1, 2, 3].map((n) => ({ elementId, checkId: checklistCheckId(n), outcome: "pass" as const })),
      ),
      { on: "2027-01-15", targetStatus: "installed" },
    );
    expect(installPlan.eligible.map((e) => e.elementId)).toEqual(["W-15"]);
    expect(installPlan.eligible[0]?.targetStatus).toBe("installed");
    expect(installPlan.alreadyAtStatus.map((a) => [a.elementId, a.status])).toEqual([
      ["W-11", "installed"],
      ["W-14", "inspected"],
    ]);

    // replace: true re-records W-14 on a new date.
    const replaced = planInstallStatusFromChecklist(
      m.elements,
      WALL_TEMPLATE,
      [1, 2, 3].map((n) => ({ elementId: "W-14", checkId: checklistCheckId(n), outcome: "pass" as const })),
      { on: "2027-01-18", by: "Re-inspector", replace: true },
    );
    expect(replaced.eligible.map((e) => e.elementId)).toEqual(["W-14"]);

    // Already-inspected element with a failing check is reported in blocked, never silently alreadyAtStatus.
    const recheckFail = planInstallStatusFromChecklist(
      m.elements,
      WALL_TEMPLATE,
      [
        { elementId: "W-14", checkId: "check_1", outcome: "pass" },
        { elementId: "W-14", checkId: "check_2", outcome: "fail" },
        { elementId: "W-14", checkId: "check_3", outcome: "pass" },
      ],
      { on: "2027-01-18" },
    );
    expect(recheckFail.alreadyAtStatus).toEqual([]);
    expect(recheckFail.blocked.find((b) => b.elementId === "W-14")?.failedChecks).toEqual(["check_2"]);
  });

  it("fails closed on 0-row elements, unreadable stored status records, and works on a second element class", () => {
    const m = setupModel();
    // Crafted Checklist with W-11 listed in elements but 0 rows -> never eligible!
    const zeroRowsChecklist: Checklist = {
      name: "Empty row check",
      items: ["Check A"],
      elements: [{
        elementId: "W-11", tag: null, classId: "arch.wall", type: null,
        level: null, room: null, sheet: null, sheets: [], stage: null, grid: null, installStatus: "installed",
      }],
      rows: [],
      summary: [],
      problems: [],
      notPlaced: [],
    };
    const zeroPlan = planInstallStatusFromChecklist(m.elements, zeroRowsChecklist, [], { on: "2027-01-15" });
    expect(zeroPlan.eligible).toEqual([]);
    expect(zeroPlan.blocked).toHaveLength(1);
    expect(zeroPlan.blocked[0]?.reason).toMatch(/no required checklist items/);

    // Unreadable installStatus record -> problem + blocked.
    const corrupt = {
      ...m,
      elements: {
        ...m.elements,
        "W-11": { ...m.elements["W-11"]!, installStatus: { installed: { on: "bad-date" } } } as BimElement,
      },
    };
    const badPlan = planInstallStatusFromChecklist(
      corrupt.elements,
      WALL_TEMPLATE,
      [1, 2, 3].map((n) => ({ elementId: "W-11", checkId: checklistCheckId(n), outcome: "pass" as const })),
      { on: "2027-01-15" },
    );
    expect(badPlan.eligible).toEqual([]);
    expect(badPlan.problems).toContainEqual(expect.objectContaining({ kind: "unreadable_status", elementId: "W-11" }));
    expect(badPlan.blocked.find((b) => b.elementId === "W-11")?.reason).toMatch(/not a date/);

    // Second element class (arch.door) reuses the exact same planner with zero class-specific code.
    const doorModel = commit(m, { type: "set_install_status", elementIds: ["D-12"], status: "installed", on: "2027-01-10" });
    const doorPlan = planInstallStatusFromChecklist(
      doorModel.elements,
      DOOR_TEMPLATE,
      [
        { elementId: "D-12", checkId: "check_1", outcome: "pass" },
        { elementId: "D-12", checkId: "check_2", outcome: "pass" },
      ],
      { on: "2027-01-15" },
    );
    expect(doorPlan.eligible.map((e) => e.elementId)).toEqual(["D-12"]);
  });

  it("formats provenance notes within INSTALL_NOTE_MAX_LENGTH and rejects note on not_started", () => {
    const longName = "A".repeat(120);
    const longCaller = "B".repeat(160);
    const formatted = formatChecklistStatusNote(longName, 4, 4, longCaller);
    expect(formatted.length).toBeLessThanOrEqual(INSTALL_NOTE_MAX_LENGTH);
    expect(formatted).toContain("(4/4 passed)");

    const m = setupModel();
    const refused = tryCommit(m, { type: "set_install_status", elementIds: ["W-11"], status: "not_started", note: "nope", replace: true });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toMatch(/Not started has no day, recorder or note/);
  });
});
