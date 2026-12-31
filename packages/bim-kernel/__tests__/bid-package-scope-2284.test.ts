/**
 * @jest-environment node
 *
 * Bid package scope bundle & live cover-sheet block (#2284, step 2):
 * returns a package's matched quantities, drawing sheets showing those
 * elements, unshown elements, open questions referencing elements, sheets or
 * discipline, and optional in-memory pricing summary (never stored in the
 * model, unauthorized readers refused). Also verifies the live calc block
 * options round-trip, refusals, live redraw on model/question edits, and
 * zero money printed on sheets.
 */
import {
  bidPackageScope,
  bidPackageScopeProblems,
  bidPackageSplit,
  type BidPackageDef,
  type CostRate,
  type CostSourceDef,
  type ModelState,
} from "../src";
import {
  BID_PACKAGE_SCOPE_SHEET_ID,
  bidPackageScopeInputFromOptions,
  bidPackageScopeSheetOptions,
  bidPackageScopeSheetSpec,
  calcSheetTemplate,
} from "../src/calc-sheets";
import { commit, threeOffices } from "./q7-fixtures";

const CSI = "firm:csi_2018";
const READER = "org-estimator";
const usd = (minor: number) => ({ minor, currency: "USD" });
const provenance = { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" };
const rate = (code: string, minor: number): CostRate => ({
  classification: { system: CSI, code },
  measure: "qto.length",
  per: "m",
  unitRate: usd(minor),
  provenance,
});
const privateBook: CostSourceDef = {
  id: "est-book",
  party: { kind: "gc", id: READER, label: "GC Estimate" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility: { kind: "party_only" },
  rates: () => [rate("03 30 00", 15_000)],
};

function setupModel(): ModelState {
  let m = threeOffices();
  m = commit(m, { type: "set_classification", elementIds: ["W-11", "W-12"], system: CSI, code: "03 30 00" });
  m = commit(m, { type: "set_classification", elementIds: ["W-13"], system: CSI, code: "05 12 00" });
  // Create a plan view cropped around W-11 (x = 0), leaving W-12 (x = 12 ft) outside the crop so W-12 is unshown.
  m = commit(m, {
    type: "create_view",
    viewId: "v-plan-1",
    name: "Level 1 Partial Plan",
    viewType: "floor_plan",
    crop: { min: { x: -1000, y: -1000 }, max: { x: 2000, y: 6000 } },
    props: { level: "Level 1", discipline: "general", scale: 100 },
  });
  m = commit(m, { type: "create_sheet", sheetId: "sh-a101", number: "A-101", name: "LEVEL 1 PLAN", discipline: "general" });
  m = commit(m, { type: "place_viewport", viewportId: "vp-a101-1", sheetId: "sh-a101", viewId: "v-plan-1", center: { x: 150, y: 150 } });
  // Open questions:
  // Q-1: pinned to W-11 (in package) -> element match, blocks issue
  // Q-2: pinned to a point on lvl-1, askOf "structural" -> discipline match when discipline: "structural"
  // Q-3: pinned to W-13 (outside BP-03), askOf "structural" -> must NOT match BP-03 even with discipline: "structural"
  // Q-4: answered question on W-11 -> must NOT appear (closed)
  // Q-5: pinned to a point on lvl-1, referencing sh-a101 via documentRefs -> sheet match
  m = commit(m, {
    type: "add_question",
    questions: [
      { questionId: "q-1", number: "Q-1", text: "Confirm concrete mix strength at W-11", askOf: "structural", anchor: { elementIds: ["W-11"] }, blocksIssue: true },
      { questionId: "q-2", number: "Q-2", text: "Confirm cover depth across structural package", askOf: "structural", anchor: { point: { levelId: "lvl-1", position: { x: 1000, y: 1000 } } } },
      { questionId: "q-3", number: "Q-3", text: "Confirm steel splice at W-13", askOf: "structural", anchor: { elementIds: ["W-13"] } },
      { questionId: "q-4", number: "Q-4", text: "Old resolved note on W-11", askOf: "structural", anchor: { elementIds: ["W-11"] } },
      { questionId: "q-5", number: "Q-5", text: "Clarify plan callout on A-101", askOf: "architect", anchor: { point: { levelId: "lvl-1", position: { x: 2000, y: 1000 } }, documentRefs: [{ kind: "sheet", id: "sh-a101" }] } },
    ],
  });
  m = commit(m, { type: "answer_question", questionId: "q-4", answer: "Resolved at 4000 psi." });
  return m;
}

const BP_CONCRETE: BidPackageDef = {
  id: "BP-03-F",
  label: "Concrete Furnish",
  system: CSI,
  codes: ["03"],
  splitRole: "furnish",
  allowSharedWith: ["BP-03-I"],
};

describe("bid package scope bundle (#2284, step 2)", () => {
  it("returns matched elements, drawing sheets, unshown elements, and open questions by element, sheet, and unanchored discipline", () => {
    const model = setupModel();
    const scope = bidPackageScope(model, BP_CONCRETE, { discipline: "structural" });

    expect(scope.package.id).toBe("BP-03-F");
    expect(scope.package.splitRole).toBe("furnish");
    expect(scope.package.allowSharedWith).toEqual(["BP-03-I"]);
    expect(scope.package.elementIds).toEqual(["W-11", "W-12"]);
    expect(scope.package.lines.length).toBeGreaterThan(0);

    // W-11 is inside the plan crop on A-101; W-12 is outside the crop so unshown.
    expect(scope.sheets.map((s) => [s.sheetNumber, s.matchedElementIds])).toEqual([["A-101", ["W-11"]]]);
    expect(scope.unshownElementIds).toEqual(["W-12"]);

    // Q-1 (element), Q-2 (unanchored discipline), Q-5 (sheet docRef).
    // Q-3 (anchored to W-13 outside package) and Q-4 (answered) are excluded!
    expect(scope.openQuestions.map((q) => [q.number, q.matchedBy, q.blocksIssue])).toEqual([
      ["Q-1", ["element"], true],
      ["Q-2", ["discipline"], false],
      ["Q-5", ["sheet"], false],
    ]);
    expect(scope.blockingQuestionCount).toBe(1);
    expect(scope.pricing).toBeUndefined();
  });

  it("accepts a BidPackageResult returned by bidPackageSplit", () => {
    const model = setupModel();
    const split = bidPackageSplit(model, [
      BP_CONCRETE,
      { id: "BP-03-I", label: "Concrete Install", system: CSI, codes: ["03"], splitRole: "install", allowSharedWith: ["BP-03-F"] },
    ]);
    const scope = bidPackageScope(model, split.packages[0]!);
    expect(scope.package.elementIds).toEqual(["W-11", "W-12"]);
    // Without discipline filter, Q-2 is omitted while element (Q-1) and sheet (Q-5) questions remain.
    expect(scope.openQuestions.map((q) => q.number)).toEqual(["Q-1", "Q-5"]);
  });

  it("computes optional in-memory pricing summary for an authorized reader and refuses unauthorized readers", () => {
    const model = setupModel();
    const beforeSnapshot = JSON.stringify(model);
    const scope = bidPackageScope(model, BP_CONCRETE, {
      price: { sourceId: "est-book", reader: READER, sources: [privateBook] },
    });
    expect(scope.pricing).toBeDefined();
    expect(scope.pricing?.sourceId).toBe("est-book");
    expect(scope.pricing?.currency).toBe("USD");
    expect(scope.pricing?.total.minor).toBeGreaterThan(0);
    expect(scope.pricing?.pricedLineCount).toBeGreaterThan(0);
    // Money never mutates or enters the model.
    expect(JSON.stringify(model)).toBe(beforeSnapshot);

    // An unauthorized reader is refused without leaking whether the list exists.
    expect(() =>
      bidPackageScope(model, BP_CONCRETE, {
        price: { sourceId: "est-book", reader: "other-bidder", sources: [privateBook] },
      }),
    ).toThrow(/no price list .* you can read/i);
  });

  it("validates unknown options and malformed price specs in words", () => {
    expect(bidPackageScopeProblems(BP_CONCRETE, { bogus: 1 })).toEqual([
      "unknown option bogus (known: system, phaseId, discipline, price)",
    ]);
    expect(bidPackageScopeProblems(BP_CONCRETE, { price: { sourceId: "", reader: "", extra: 1 } })).toEqual([
      "option price: unknown key extra (known: sourceId, reader, sources)",
      "option price.sourceId must be a non-empty string",
      "option price.reader must be a non-empty string",
    ]);
  });
});

describe("live bid package scope block (#2284, step 2)", () => {
  it("round-trips flat block options and refuses money/pricing options", () => {
    const opts = bidPackageScopeSheetOptions(BP_CONCRETE, { system: CSI, discipline: "structural" });
    if ("refused" in opts) throw new Error(opts.refused);
    expect(opts).toEqual({
      "package.id": "BP-03-F",
      "package.label": "Concrete Furnish",
      "package.system": CSI,
      "package.codes": "03",
      "package.splitRole": "furnish",
      "package.allowSharedWith": "BP-03-I",
      system: CSI,
      discipline: "structural",
    });
    expect(bidPackageScopeInputFromOptions(opts)).toEqual({
      package: BP_CONCRETE,
      options: { system: CSI, discipline: "structural" },
    });
    expect(
      bidPackageScopeSheetOptions(BP_CONCRETE, { price: { sourceId: "est-book", reader: READER } } as never),
    ).toEqual({ refused: expect.stringContaining("price is not allowed") });
    expect(bidPackageScopeInputFromOptions({})).toEqual({ refused: expect.stringContaining("names its package") });
    expect(bidPackageScopeInputFromOptions({ "package.id": "A", badKey: "x" })).toEqual({
      refused: expect.stringContaining("unknown option badKey"),
    });
  });

  it("is a live kernel template that updates when questions or elements change and never prints amounts", () => {
    expect(calcSheetTemplate(BID_PACKAGE_SCOPE_SHEET_ID)?.readsWholeModel).toBe(true);
    const model = setupModel();
    const spec = bidPackageScopeSheetSpec(model, { package: BP_CONCRETE, options: { discipline: "structural" } });
    expect(spec.title).toBe("Bid package scope — BP-03-F Concrete Furnish (furnish)");
    const section = (title: string) => spec.sections?.find((s) => s.title === title)?.rows ?? [];
    expect(section("Drawings index")).toEqual([["A-101", "LEVEL 1 PLAN", "1", "Plan"]]);
    expect(section("Open questions").map((r) => [r[0], r[3]])).toEqual([
      ["Q-1", "Blocks issue (element)"],
      ["Q-2", "Open (discipline)"],
      ["Q-5", "Open (sheet)"],
    ]);
    expect(JSON.stringify(spec)).not.toMatch(/USD|\$/);

    // Answering Q-1 live-updates the cover sheet spec immediately.
    const answered = commit(model, { type: "answer_question", questionId: "q-1", answer: "5000 psi per S-001." });
    const after = bidPackageScopeSheetSpec(answered, { package: BP_CONCRETE, options: { discipline: "structural" } });
    const afterQs = after.sections?.find((s) => s.title === "Open questions")?.rows ?? [];
    expect(afterQs.map((r) => r[0])).toEqual(["Q-2", "Q-5"]);
    expect(after.inputs.find((i) => i.key === "open_questions")?.bind).toEqual({ from: "typed", value: 2 });
  });
});
