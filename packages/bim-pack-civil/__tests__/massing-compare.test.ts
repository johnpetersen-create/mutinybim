/**
 * @jest-environment node
 *
 * Massing options side by side (#2290, second slice): several groups of slabs
 * on one parcel in one read and one table. Each row is the option's own
 * massing fit, value for value; the worst breach is the one furthest over its
 * own limit; a missing group is named, not dropped; and the live table follows
 * an edit to any option, and an undo prints the same table again.
 */
import { DEFAULT_SETTINGS, renderCalcBlock, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WHOLE_MODEL_READ_SCOPE, bindModelPacks } from "@permitzip/bim-pack";
import { MAX_MASSING_OPTIONS, evaluateMassingComparison, worstBreachWords, type MassingCompareInput, type MassingCompareResult } from "../src/massing-compare";
import { MASSING_COMPARE_SHEET, MASSING_COMPARE_SHEET_ID, envelopeWords, massingCompareInputFromSheet, massingCompareSheetOptions } from "../src/massing-compare-sheet";
import { evaluateMassingFit } from "../src/massing-fit";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "../src/site-layout";
import { CIVIL_SET, FT, commit } from "./fixtures/synthetic-site";

const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const rect = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];
const SF = FT * FT;

let floorN = 0;
const floor = (g: string, outline: readonly { x: number; y: number }[], topFt: number, use = "residential") => {
  const id = `${g}-slab-${++floorN}`;
  return [
    { type: "create_element", elementId: id, levelId: "lvl", kind: "slab", placement: { kind: "area", outline }, baseOffsetMm: topFt * FT, size: { thicknessMm: 300 }, values: { "struct.occupancy": use } },
    { type: "assign_elements_to_group", groupId: g, ids: [id] },
  ];
};

/** A 200 × 100 ft parcel (20,000 sf) storing FAR 1.5, a 180 × 80 ft setback zone, and three option groups. */
function site(modelId: string, extra: readonly unknown[] = []): ModelState {
  bindModelPacks(modelId, CIVIL_SET);
  let m: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const step of [
    { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 0 },
    { type: "create_zone", zoneId: "parcel", name: "Lot 7", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "lvl", outline: rect(0, 0, 200, 100) } },
    { type: "create_zone", zoneId: "setback", name: "Lot 7 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline: rect(10, 10, 190, 90) } },
    { type: "set_element_values", elementIds: ["parcel"], values: { [SITE_LAYOUT_PARAM.maxFar]: 1.5 } },
    { type: "create_group", groupId: "bar", name: "Option A: bar" },
    { type: "create_group", groupId: "tall", name: "Option B: tall" },
    { type: "create_group", groupId: "wide", name: "Option C: wide" },
    ...extra,
  ]) m = commit(m, step);
  return m;
}

const src = (what: string) => ({ source: `Test table, ${what}`, verified: true as const });
/** Height 40 ft, coverage 60% (12,000 sf), FAR from the parcel (1.5 → 30,000 sf), target 20,000 sf. */
const CONTROLS = { maxHeightMm: { value: 40 * FT, ...src("height") }, maxFar: { fromParcel: true, verified: true }, maxCoveragePct: { value: 60, ...src("coverage") } } as const;
const INPUT: MassingCompareInput = { parcelId: "parcel", groupIds: ["bar", "tall", "wide"], display: "imperial", controls: CONTROLS, targetGrossMm2: 20_000 * SF };

const bar = rect(20, 10, 120, 90); // 8,000 sf
const OPTIONS = [
  // A: three floors and a roof at 36 ft, inside everything.
  ...[0, 12, 24].flatMap((t) => floor("bar", bar, t)), ...floor("bar", bar, 36, "struct.roof_ordinary"),
  // B: four floors, roof at 50 ft: 10 ft (25%) over the height cap, and 32,000 sf, 2,000 sf (6.7%) over FAR.
  ...[0, 12, 24, 36].flatMap((t) => floor("tall", bar, t)), ...floor("tall", bar, 50, "struct.roof_ordinary"),
  // C: one 190 × 80 floor, 15,200 sf: 3,200 sf (26.7%) over coverage and 800 sf outside the setbacks.
  ...floor("wide", rect(10, 10, 200, 90), 0), ...floor("wide", rect(10, 10, 200, 90), 12, "struct.roof_ordinary"),
];

function compare(model: ModelState, input: unknown = INPUT): MassingCompareResult {
  const out = evaluateMassingComparison(model, input, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

describe("massing options compared", () => {
  it("gives one row per option, in order, each value for value its own massing fit", () => {
    const model = site("mc-rows", OPTIONS);
    const cmp = compare(model);
    expect(cmp.basis).toEqual({ modelId: "mc-rows", revision: Number(model.revision) });
    expect(cmp.parcelName).toBe("Lot 7");
    expect(Math.round(cmp.parcelAreaMm2! / SF)).toBe(20_000);
    expect(cmp.rows.map((r) => r.groupId)).toEqual(["bar", "tall", "wide"]);
    for (const row of cmp.rows) {
      const own = evaluateMassingFit(model, { parcelId: "parcel", groupId: row.groupId, display: "imperial", controls: CONTROLS, targetGrossMm2: 20_000 * SF }, WHOLE_MODEL_READ_SCOPE);
      expect(row.fit).toEqual(own);
      expect(row.grossAreaMm2).toBe(row.fit.grossAreaMm2);
      expect(row.storeys).toBe(row.fit.storeys);
      expect(row.breachCount).toBe(row.fit.breaches.length);
    }
    const [a, b, c] = cmp.rows;
    expect(a).toMatchObject({ envelope: "inside", state: "checked", storeys: 3, worstBreach: null });
    expect(Math.round(a!.grossAreaMm2! / SF)).toBe(24_000);
    expect(a!.coveragePct).toBeCloseTo(40);
    expect(envelopeWords(a!)).toBe("PASS");
    expect(worstBreachWords(a!, "imperial")).toBe("none");
    expect(b).toMatchObject({ envelope: "outside", storeys: 4, breachCount: 2 });
    expect(envelopeWords(b!)).toBe("FAIL");
    // Height is 25% over its cap, FAR 6.7% over: height is the worst.
    expect(b!.worstBreach).toMatchObject({ control: "height" });
    expect(b!.worstBreach!.overShare).toBeCloseTo(0.25);
    expect(worstBreachWords(b!, "imperial")).toBe("height 10 ft over (25%), +1 more");
    // Coverage 3,200 sf over a 12,000 sf cap (26.7%) beats 800 of 15,200 sf outside the setbacks (5.3%).
    expect(c!.worstBreach).toMatchObject({ control: "coverage" });
    expect(c!.worstBreach!.overShare).toBeCloseTo(3_200 / 12_000);
    expect(c!.breachCount).toBe(2);
  });

  it("names an option it can't read instead of dropping it, and refuses bad input once, by name", () => {
    const model = site("mc-missing", OPTIONS);
    const cmp = compare(model, { ...INPUT, groupIds: ["bar", "nope"] });
    expect(cmp.rows.map((r) => [r.groupId, r.state])).toEqual([["bar", "checked"], ["nope", "blocked"]]);
    expect(cmp.rows[1]!.reasons[0]).toContain('No group "nope"');
    expect(envelopeWords(cmp.rows[1]!)).toBe("NOT READ");
    // An empty group holds no floors: blocked, with the reason.
    expect(compare(model, { ...INPUT, groupIds: ["bar"] }).rows).toHaveLength(1);
    const refuse = (input: unknown) => evaluateMassingComparison(model, input, WHOLE_MODEL_READ_SCOPE);
    expect(refuse({ ...INPUT, groupIds: [] })).toMatchObject({ refused: expect.stringContaining("groupIds") });
    expect(refuse({ ...INPUT, groupIds: ["bar", "bar"] })).toMatchObject({ refused: expect.stringContaining("same group twice") });
    expect(refuse({ ...INPUT, groupIds: Array.from({ length: MAX_MASSING_OPTIONS + 1 }, (_, i) => `g${i}`) })).toMatchObject({ refused: expect.stringContaining("groupIds") });
    expect(refuse({ ...INPUT, controls: { maxHeightMm: { value: "tall" } } })).toMatchObject({ refused: expect.stringContaining("controls") });
  });

  it("leaves an option unknown, not a pass, when a control isn't stated", () => {
    const model = site("mc-open", OPTIONS);
    const cmp = compare(model, { ...INPUT, controls: { maxHeightMm: CONTROLS.maxHeightMm } });
    expect(cmp.rows[0]).toMatchObject({ envelope: "unknown", state: "not_checked" });
    expect(envelopeWords(cmp.rows[0]!)).toBe("UNKNOWN (NOT CHECKED)");
    expect(worstBreachWords(cmp.rows[0]!, "imperial")).toBe("none found");
    expect(cmp.rows[1]).toMatchObject({ envelope: "outside" });
  });

  it("prints one live table that follows an edit to any option, and an undo prints the same table again", () => {
    const model = site("mc-sheet", OPTIONS);
    const { subjectId, options } = massingCompareSheetOptions(INPUT);
    expect(subjectId).toBe("parcel");
    for (const v of Object.values(options)) expect(["string", "number", "boolean"]).toContain(typeof v);
    expect(options).toMatchObject({ group1: "bar", group2: "tall", group3: "wide", maxFar: "parcel" });
    expect(compare(model, massingCompareInputFromSheet(subjectId, options))).toEqual(compare(model));
    const draw = (m: ModelState) => withModelStatePacks(m, () => renderCalcBlock(m, { template: MASSING_COMPARE_SHEET_ID, options }, subjectId as never));
    const before = draw(model);
    for (const words of ["Options side by side", "Option A: bar", "Option B: tall", "PASS", "FAIL", "height 10 ft over (25%), +1 more", "not available", "Not on a sheet"]) expect(before.text).toContain(words);
    expect(before.dependsOn).toEqual(expect.arrayContaining(["parcel", "setback", "lvl", "bar", "tall", "wide", ...compare(model).rows[2]!.fit.floorIds]));
    // Drop option B's top floor and roof below the cap: the row changes; the others print as before.
    const tall = compare(model).rows[1]!.fit;
    let lower = model;
    for (const id of [...tall.floorIds.slice(3), ...tall.roofIds]) lower = commit(lower, { type: "delete_elements", ids: [id], policy: "refuse" });
    const after = draw(lower);
    expect(after.text).not.toBe(before.text);
    expect(compare(lower).rows[1]!.envelope).not.toBe("outside");
    expect(draw(model).text).toBe(before.text);
    // A slab joining one of the groups after the sheet was drawn redraws it; one in another group does not.
    const reads = MASSING_COMPARE_SHEET.additionalReads!(model, { subjectId: subjectId as never, options });
    const slab = Object.values(model.elements).find((e) => e.kind === "slab")!;
    expect(reads({ ...slab, groupId: "wide" } as never)).toBe(true);
    expect(reads({ ...slab, groupId: "other" } as never)).toBe(false);
  });
});
