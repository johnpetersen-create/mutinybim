/**
 * @jest-environment node
 *
 * #2303: the submittal coverage read. From a stated scope it lists what no
 * submittal names, items naming nothing in the design, items waiting for a
 * review, and sent-back items a later revision left out. It reads only.
 */
import { commandSchema, executeCommand, submittalCoverage, withUpgradePolicy, type Actor, type BimElement, type Command, type ModelState, type SubmittalCoverageScope } from "../src";
import { floor } from "./g7-fixtures";

// Shared CI runners skip absolute millisecond budgets and keep the same-run ratio (docs/PERFORMANCE.md).
const ABSOLUTE_BUDGETS = process.env.MUTINYBIM_PERF_BUDGETS !== "relative";
const GC: Actor = { id: "user-gc", name: "Contractor PM", kind: "human" };
const REVIEWER: Actor = { id: "user-example", name: "K. Example", kind: "human" };

function run(m: ModelState, command: Record<string, unknown>, actor: Actor = GC): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command as Command), { actorId: actor.id, actor, at: "2026-12-28T12:00:00.000Z" }));
  if (!r.ok) throw new Error(`${String(command.type)}: ${r.error.message}`);
  return r.model;
}

/** Walls W-12 and W-13 are grilles of type GR-1, W-14 a louver of type LV-1; type FN-1 has no element. */
function typed(modelId: string): ModelState {
  const m = floor(modelId);
  const elements: Record<string, BimElement> = { ...m.elements };
  const type = (id: string, name: string) => ({ id, kind: "element_type", version: 1, authoredRev: {}, name }) as unknown as BimElement;
  elements["GR-1"] = type("GR-1", "Supply grille");
  elements["LV-1"] = type("LV-1", "Louver");
  elements["FN-1"] = type("FN-1", "Exhaust fan");
  for (const [wall, typeId] of [["W-12", "GR-1"], ["W-13", "GR-1"], ["W-14", "LV-1"]] as const) {
    const el = elements[wall];
    if (!el) throw new Error(`fixture ${wall} missing`);
    elements[wall] = { ...el, typeId } as unknown as BimElement;
  }
  return { ...m, elements };
}

const add = (m: ModelState, submittalId: string, items: readonly Record<string, unknown>[], offeredFor: Record<string, unknown>, revision = "0") =>
  run(m, { type: "add_submittal", submittalId, title: `${submittalId} product data`, revision, offeredFor, items });
const review = (m: ModelState, submittalId: string, itemId: string, state: string) => run(m, { type: "review_submittal", submittalId, itemId, state }, REVIEWER);
const supersede = (m: ModelState, later: string, earlier: string) => run(m, { type: "link_records", recordId: later, link: { target: { kind: "submittal", id: earlier }, relation: "supersedes" } });

describe("submittal coverage (#2303)", () => {
  it("keeps pending and explicit item reviews independent of package approval", () => {
    let m = add(typed("coverage-package"), "S", [{ id: "a", label: "Grille" }], { typeIds: ["GR-1"] });
    m = run(m, { type: "review_submittal", submittalId: "S", state: "approved" }, REVIEWER);
    const read = () => submittalCoverage(m.elements, { typeIds: ["GR-1"] });
    expect(read().notReviewed).toMatchObject([{ itemId: "a" }]);
    expect(read().entries[0]?.approved).toBe(false);
    m = review(m, "S", "a", "rejected");
    expect(read().entries[0]?.submittals).toMatchObject([{ state: "rejected" }]);
    expect(read().notReviewed).toEqual([]);
  });

  it("keeps the missing half of a returned line when its sibling is resent", () => {
    let m = add(typed("coverage-partial"), "S1", [{ id: "a", label: "Both" }], { typeIds: ["GR-1"], elementIds: ["W-12", "W-13"] });
    m = review(m, "S1", "a", "revise_and_resubmit");
    m = add(m, "S2", [{ id: "b", label: "Only A" }], { typeIds: ["GR-1"], elementIds: ["W-12"] }, "1");
    m = supersede(m, "S2", "S1");
    const result = submittalCoverage(m.elements, { elementIds: ["W-12", "W-13"] });
    expect(result.droppedOnResubmittal).toMatchObject([{ names: { elementIds: ["W-13"] } }]);
    expect(result.notReviewed).toMatchObject([{ itemId: "b" }]);
    expect(result.entries.map((row) => row.submittals.map((item) => item.itemId))).toEqual([["b"], ["a"]]);
  });

  it("does not supersede a local record through a different project with the same id", () => {
    let m = add(typed("coverage-foreign"), "S1", [{ id: "a", label: "First" }], { elementIds: ["W-12"] });
    m = add(m, "S2", [{ id: "b", label: "Second" }], { elementIds: ["W-12"] }, "1");
    m = run(m, { type: "link_records", recordId: "S2", link: { target: { kind: "submittal", id: "S1", lineageId: "other" }, relation: "supersedes" } });
    expect(submittalCoverage(m.elements, { elementIds: ["W-12"] }).supersededIds).toEqual([]);
  });

  it("lists a type with a submittal, one without, one covered only by a substitution, and the totals", () => {
    let m = typed("cov-a");
    m = add(m, "SUB-1", [{ id: "1", label: "Grille data", offeredFor: { typeIds: ["GR-1"] } }], { typeIds: ["GR-1"] });
    m = review(m, "SUB-1", "1", "approved");
    m = run(m, { type: "record_divergence", divergenceId: "DIV-1", designBasis: { typeIds: ["LV-1"] }, approvedProduct: { label: "Louver, maker B" }, notes: "Equal free area." }, REVIEWER);
    const cov = submittalCoverage(m.elements, { typeIds: ["GR-1", "LV-1", "FN-1"], requirementRefs: ["CSI 23 37 13"] });
    expect(cov.entries.map((e) => [e.label, e.covered, e.approved])).toEqual([
      ["Supply grille", "submittal", true],
      ["Louver", "divergence", true],
      ["Exhaust fan", null, false],
      ["CSI 23 37 13", null, false],
    ]);
    expect(cov.entries[0]?.elementIds).toEqual(["W-12", "W-13"]);
    expect(cov.entries[0]?.submittals).toEqual([{ submittalId: "SUB-1", title: "SUB-1 product data", revision: "0", itemId: "1", label: "Grille data", state: "approved", via: "type" }]);
    expect(cov.entries[1]?.divergenceIds).toEqual(["DIV-1"]);
    expect(cov.notSubmitted.map((e) => e.ref)).toEqual([{ typeId: "FN-1" }, { requirementRef: "CSI 23 37 13" }]);
    expect(cov.totals).toEqual({ inScope: 4, submitted: 2, approved: 2, open: 0, notSubmitted: 2 });
  });

  it("counts named, not approved: a rejected item covers its type but stays open", () => {
    let m = typed("cov-b");
    m = add(m, "SUB-1", [{ id: "1", label: "Grille data" }], { elementIds: ["W-12"], requirementRefs: ["CSI 23 37 13"] });
    m = review(m, "SUB-1", "1", "rejected");
    const cov = submittalCoverage(m.elements, { typeIds: ["GR-1"], requirementRefs: ["CSI 23 37 13"] });
    expect(cov.entries.map((e) => [e.label, e.covered, e.approved, e.submittals.map((n) => `${n.via}:${n.state}`)])).toEqual([
      ["Supply grille", "submittal", false, ["element:rejected"]],
      ["CSI 23 37 13", "submittal", false, ["requirement:rejected"]],
    ]);
    expect(cov.totals).toEqual({ inScope: 2, submitted: 2, approved: 0, open: 2, notSubmitted: 0 });
    expect(cov.notReviewed).toEqual([]);
  });

  it("reads a category scope by type and keeps a requirement met only by the key itself", () => {
    let m = typed("cov-c");
    for (const id of ["W-12", "W-13", "W-14"]) {
      const el = m.elements[id];
      if (el) m = { ...m, elements: { ...m.elements, [id]: { ...el, category: "air_terminal" } as unknown as BimElement } };
    }
    m = add(m, "SUB-1", [{ id: "1", label: "Grille data" }], { elementIds: ["W-13"] });
    const cov = submittalCoverage(m.elements, { categories: ["air_terminal"], requirementRefs: ["CSI 23 37 13"] });
    expect(cov.entries.map((e) => [e.ref, e.covered])).toEqual([
      [{ typeId: "GR-1" }, "submittal"],
      [{ typeId: "LV-1" }, null],
      [{ requirementRef: "CSI 23 37 13" }, null],
    ]);
  });

  it("uses the same explicit members for the scope warning and instance coverage", () => {
    const items = [{ id: "1", label: "Grille data" }];
    const offered = { typeIds: ["GR-1"] };
    const one = add(typed("coverage-one"), "SUB-1", items, { ...offered, elementIds: ["W-12"] });
    const other = submittalCoverage(one.elements, { elementIds: ["W-13"] });
    expect(other.totals.submitted).toBe(0);
    expect(other.notInDesign).toMatchObject([{ itemId: "1", why: "not_in_scope" }]);
    const all = add(typed("coverage-all"), "SUB-1", items, offered);
    const covered = submittalCoverage(all.elements, { elementIds: ["W-13"] });
    expect(covered.totals.submitted).toBe(1);
    expect(covered.notInDesign).toEqual([]);
  });

  it("lists an item naming a deleted element and one naming nothing in scope", () => {
    let m = typed("cov-d");
    m = add(m, "SUB-1", [
      { id: "1", label: "Grille data", offeredFor: { elementIds: ["W-12"] } },
      { id: "2", label: "Old diffuser", offeredFor: { elementIds: ["W-30"] } },
      { id: "3", label: "Door hardware", offeredFor: { elementIds: ["W-21"] } },
    ], { elementIds: ["W-12"] });
    m = run(m, { type: "delete_elements", ids: ["W-30"], policy: "disconnect" });
    expect(m.elements["W-30"] === undefined || (m.elements["W-30"] as { deleted?: boolean }).deleted === true).toBe(true);
    const cov = submittalCoverage(m.elements, { typeIds: ["GR-1"] });
    expect(cov.notInDesign.map((n) => [n.itemId, n.why, n.missing])).toEqual([
      ["2", "not_in_model", ["W-30"]],
      ["3", "not_in_scope", []],
    ]);
    expect(cov.notInDesign[0]?.words).toBe("Old diffuser names W-30, which the model doesn't have");
  });

  it("lists pending items with their submittal and revision, and changes nothing", () => {
    let m = typed("cov-e");
    m = add(m, "SUB-1", [{ id: "1", label: "Grille data" }, { id: "2", label: "Louver data", offeredFor: { typeIds: ["LV-1"] } }], { typeIds: ["GR-1"] }, "B");
    m = review(m, "SUB-1", "1", "approved_as_noted");
    const before = m.elements;
    const snapshot = JSON.stringify(m.elements);
    const cov = submittalCoverage(m.elements, { typeIds: ["GR-1", "LV-1"] });
    expect(cov.notReviewed).toEqual([{ submittalId: "SUB-1", title: "SUB-1 product data", revision: "B", itemId: "2", label: "Louver data", state: "pending" }]);
    expect(cov.totals).toEqual({ inScope: 2, submitted: 2, approved: 1, open: 1, notSubmitted: 0 });
    expect(m.elements).toBe(before);
    expect(JSON.stringify(m.elements)).toBe(snapshot);
  });

  it("reads requirements and named elements without expanding unrelated placements", () => {
    const model = add(typed("coverage-targeted"), "SUB", [{ id: "1", label: "Grille" }], {
      elementIds: ["W-12"], requirementRefs: ["CSI 23 37 13"],
    });
    const unrelated = model.elements["W-14"];
    if (!unrelated) throw new Error("fixture W-14 missing");
    const elements = { ...model.elements, "W-14": Object.defineProperty({ ...unrelated }, "typeId", {
      get() { throw new Error("unrelated placement read"); },
    }) };
    for (const scope of [{ requirementRefs: ["CSI 23 37 13"] }, { elementIds: ["W-12"] }]) {
      const read = submittalCoverage(elements, scope);
      expect(read.totals.submitted).toBe(1);
      expect(read.notInDesign).toEqual([]);
    }
  });

  it("reads one type with 60,000 placements in a single linear pass", () => {
    // Copying each type's member list per placement made this quadratic: 20,000 placements took seconds.
    const withPlacements = (count: number): Record<string, BimElement> => {
      const m = typed(`coverage-scale-${count}`);
      const elements: Record<string, BimElement> = { ...m.elements };
      const wall = elements["W-12"];
      if (!wall) throw new Error("fixture W-12 missing");
      for (let i = 0; i < count; i++) {
        const id = `GR-instance-${i}`;
        elements[id] = { ...wall, id, typeId: "GR-1" } as unknown as BimElement;
      }
      return elements;
    };
    const best = (scope: SubmittalCoverageScope, elements: Record<string, BimElement>, reads: number): number => {
      let fastest = Infinity;
      for (let run = 0; run < 3; run++) {
        const counts: number[] = [];
        const started = performance.now();
        for (let read = 0; read < reads; read++) {
          counts.push(submittalCoverage(elements, scope).totals.inScope);
        }
        fastest = Math.min(fastest, (performance.now() - started) / reads);
        for (const count of counts) expect(count).toBe(1);
      }
      return fastest;
    };
    const small = withPlacements(6_000);
    const large = withPlacements(60_000);
    // Keep the requirement benchmark and exercise actual type expansion under the same limits.
    for (const scope of [{ requirementRefs: ["CSI 23 37 13"] }, { typeIds: ["GR-1"] }]) {
      best(scope, small, 1); // warm up
      // Time 60,000 placements per trial on both sides to reduce the bias
      // from scheduler pauses during longer reads on shared runners.
      const smallMs = best(scope, small, 10);
      const largeMs = best(scope, large, 1);
      console.log(`[#2303 submittal coverage] ${scope.typeIds ? "type" : "requirement"}: 6,000 placements ${smallMs.toFixed(1)} ms, 60,000 placements ${largeMs.toFixed(1)} ms`);
      // Ten times the placements: about ten times the time when linear, a hundred when quadratic.
      expect(largeMs / Math.max(smallMs, 1)).toBeLessThan(35);
      if (ABSOLUTE_BUDGETS) expect(largeMs).toBeLessThan(3000);
    }
    expect(large["GR-1"]).toMatchObject({ kind: "element_type", name: "Supply grille" });
    const entry = submittalCoverage(large, { typeIds: ["GR-1"] }).entries[0];
    expect(entry?.label).toBe("Supply grille");
    expect(entry?.elementIds).toHaveLength(60_002);
  });

  it("refuses an empty scope", () => {
    expect(() => submittalCoverage(typed("cov-f").elements, {})).toThrow("Say what should be submitted");
  });

  describe("resubmittals linked by supersedes", () => {
    /** Two same-type grilles A (W-12) and B (W-13) on revision 1 of S; A approved, B sent back. */
    function revisionOne(modelId: string): ModelState {
      let m = typed(modelId);
      m = add(m, "S-r1", [
        { id: "a", label: "Grille", offeredFor: { elementIds: ["W-12"], typeIds: ["GR-1"], requirementRefs: ["CSI 23 37 13"] } },
        { id: "b", label: "Grille", offeredFor: { elementIds: ["W-13"], typeIds: ["GR-1"], requirementRefs: ["CSI 23 37 13"] } },
      ], { typeIds: ["GR-1"] }, "1");
      m = review(m, "S-r1", "a", "approved");
      return review(m, "S-r1", "b", "revise_and_resubmit");
    }

    it("keeps a sent-back item that revision 2 dropped, even when another item shares its type and requirement", () => {
      let m = revisionOne("cov-r1");
      // Revision 2 holds only A, renamed, now pending.
      m = add(m, "S-r2", [{ id: "x", label: "Grille A (renamed)", offeredFor: { elementIds: ["W-12"], typeIds: ["GR-1"], requirementRefs: ["CSI 23 37 13"] } }], { typeIds: ["GR-1"] }, "2");
      m = supersede(m, "S-r2", "S-r1");
      // An unrelated package names B: it doesn't close S's gap.
      m = add(m, "OTHER", [{ id: "1", label: "Grille B elsewhere", offeredFor: { elementIds: ["W-13"] } }], { elementIds: ["W-13"] });
      const cov = submittalCoverage(m.elements, { typeIds: ["GR-1"] });
      expect(cov.supersededIds).toEqual(["S-r1"]);
      expect(cov.droppedOnResubmittal).toEqual([
        { submittalId: "S-r1", fromRevision: "1", itemId: "b", label: "Grille", lastState: "revise_and_resubmit", laterSubmittalIds: ["S-r2"], toRevision: "2", names: { elementIds: ["W-13"], typeIds: ["GR-1"], requirementRefs: ["CSI 23 37 13"] } },
      ]);
      // A reads pending on revision 2; it doesn't inherit revision 1's approval.
      expect(cov.notReviewed.map((n) => [n.submittalId, n.itemId])).toEqual([["S-r2", "x"], ["OTHER", "1"]]);
      // B stays in force on revision 1 with its last state; revision 1's A is replaced by revision 2's.
      expect(cov.entries[0]?.submittals.map((n) => `${n.submittalId}/${n.itemId}:${n.state}`).sort()).toEqual(["OTHER/1:pending", "S-r1/b:revise_and_resubmit", "S-r2/x:pending"]);
      expect(cov.entries[0]?.approved).toBe(false);
    });

    it("keeps an approved item nobody resent: it still covers its type", () => {
      let m = typed("cov-r4");
      m = add(m, "S-r1", [{ id: "g", label: "Grille", offeredFor: { elementIds: ["W-12"] } }, { id: "l", label: "Louver", offeredFor: { elementIds: ["W-14"] } }], { typeIds: ["GR-1"] }, "1");
      m = review(m, "S-r1", "g", "revise_and_resubmit");
      m = review(m, "S-r1", "l", "approved");
      m = add(m, "S-r2", [{ id: "g2", label: "Grille", offeredFor: { elementIds: ["W-12"] } }], { typeIds: ["GR-1"] }, "2");
      m = supersede(m, "S-r2", "S-r1");
      const cov = submittalCoverage(m.elements, { typeIds: ["GR-1", "LV-1"] });
      expect(cov.entries.map((e) => [e.label, e.submittals.map((n) => `${n.submittalId}/${n.itemId}:${n.state}`), e.approved])).toEqual([
        ["Supply grille", ["S-r2/g2:pending"], false],
        ["Louver", ["S-r1/l:approved"], true],
      ]);
      expect(cov.droppedOnResubmittal).toEqual([]);
    });

    it("clears the omission once B is back as pending on a later revision, and keeps B on the review list", () => {
      let m = revisionOne("cov-r2");
      m = add(m, "S-r2", [{ id: "x", label: "Grille A", offeredFor: { elementIds: ["W-12"] } }], { typeIds: ["GR-1"] }, "2");
      m = supersede(m, "S-r2", "S-r1");
      m = add(m, "S-r3", [{ id: "y", label: "Grille A", offeredFor: { elementIds: ["W-12"] } }, { id: "z", label: "Grille B", offeredFor: { elementIds: ["W-13"] } }], { typeIds: ["GR-1"] }, "3");
      m = supersede(m, "S-r3", "S-r2");
      const cov = submittalCoverage(m.elements, { typeIds: ["GR-1"] });
      expect(cov.supersededIds).toEqual(["S-r1", "S-r2"]);
      expect(cov.droppedOnResubmittal).toEqual([]);
      expect(cov.resubmittalsToCheck).toEqual([]);
      expect(cov.notReviewed.map((n) => [n.submittalId, n.itemId])).toEqual([["S-r3", "y"], ["S-r3", "z"]]);
    });

    it("lists a match on a shared type alone for a person to check instead of clearing it silently", () => {
      let m = typed("cov-r3");
      m = add(m, "S-r1", [{ id: "a", label: "Grille", offeredFor: { typeIds: ["GR-1"] } }], { typeIds: ["GR-1"] }, "1");
      m = review(m, "S-r1", "a", "rejected");
      m = add(m, "S-r2", [{ id: "b", label: "Grille, other maker", offeredFor: { typeIds: ["GR-1"] } }], { typeIds: ["GR-1"] }, "2");
      m = supersede(m, "S-r2", "S-r1");
      const cov = submittalCoverage(m.elements, { typeIds: ["GR-1"] });
      expect(cov.droppedOnResubmittal).toEqual([]);
      expect(cov.resubmittalsToCheck).toEqual([{ submittalId: "S-r1", fromRevision: "1", itemId: "a", laterSubmittalId: "S-r2", toRevision: "2", laterItemId: "b", matchedBy: "type" }]);
    });
  });
});
