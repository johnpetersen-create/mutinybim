/**
 * @jest-environment node
 *
 * Massing fit (#2290, first slice): one option, the slabs in a group, against
 * the parcel's zoning envelope. Each control can fail on its own and says by
 * how much and where, an exact fit is inside, a missing control leaves the fit
 * unknown, an unreadable slab is named, and a partial read is refused. The
 * live sheet block follows an edit and an undo prints the same table again.
 */
import { DEFAULT_SETTINGS, renderCalcBlock, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WHOLE_MODEL_READ_SCOPE, bindModelPacks } from "@permitzip/bim-pack";
import { evaluateMassingFit, evaluateUncheckedMassingFit, type MassingFitInput, type MassingFitResult, type UncheckedMassingFitInput } from "../src/massing-fit";
import { MASSING_FIT_SHEET, MASSING_FIT_SHEET_ID, massingFitInputFromSheet, massingFitSheetOptions } from "../src/massing-fit-sheet";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "../src/site-layout";
import { CIVIL_SET, FT, commit } from "./fixtures/synthetic-site";

const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const rect = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];
const SF = FT * FT;
const sf = (mm2: number | null | undefined) => (mm2 === null || mm2 === undefined ? null : Math.round(mm2 / SF));

let floorN = 0;
/** A floor slab in group `g` with its top `topFt` above the level. */
const floor = (g: string, outline: readonly { x: number; y: number }[], topFt: number, use = "residential") => {
  const id = `${g}-slab-${++floorN}`;
  return [
    { type: "create_element", elementId: id, levelId: "lvl", kind: "slab", placement: { kind: "area", outline }, baseOffsetMm: topFt * FT, size: { thicknessMm: 300 }, values: { "struct.occupancy": use } },
    { type: "assign_elements_to_group", groupId: g, ids: [id] },
  ];
};

/** A 200 × 100 ft parcel (20,000 sf) storing FAR 1.5, with a 180 × 80 ft setback zone (14,400 sf). */
function site(modelId: string, extra: readonly unknown[] = []): ModelState {
  bindModelPacks(modelId, CIVIL_SET);
  let m: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const step of [
    { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 0 },
    { type: "create_zone", zoneId: "parcel", name: "Lot 7", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "lvl", outline: rect(0, 0, 200, 100) } },
    { type: "create_zone", zoneId: "setback", name: "Lot 7 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline: rect(10, 10, 190, 90) } },
    { type: "set_element_values", elementIds: ["parcel"], values: { [SITE_LAYOUT_PARAM.maxFar]: 1.5 } },
    { type: "create_group", groupId: "opt", name: "Option A" },
    ...extra,
  ]) m = commit(m, step);
  return m;
}

const src = (what: string) => ({ source: `Test table, ${what}`, verified: true as const });
/** Height 40 ft, coverage 60% (12,000 sf), FAR from the parcel (1.5 → 30,000 sf). */
const INPUT: MassingFitInput = {
  parcelId: "parcel", groupId: "opt", display: "imperial",
  controls: { maxHeightMm: { value: 40 * FT, ...src("height") }, maxFar: { fromParcel: true, verified: true }, maxCoveragePct: { value: 60, ...src("coverage") } },
  targetGrossMm2: 25_000 * SF,
};

/** Three 100 × 80 ft floors (8,000 sf) 12 ft apart and a roof at 36 ft: inside everything. */
const BAR = [
  ...floor("opt", rect(20, 10, 120, 90), 0, "retail"),
  ...floor("opt", rect(20, 10, 120, 90), 12),
  ...floor("opt", rect(20, 10, 120, 90), 24),
  ...floor("opt", rect(20, 10, 120, 90), 36, "struct.roof_ordinary"),
];

function fit(model: ModelState, input: MassingFitInput | UncheckedMassingFitInput = INPUT, scope = WHOLE_MODEL_READ_SCOPE): MassingFitResult {
  const out = evaluateUncheckedMassingFit(model, input, scope);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

describe("massing fit", () => {
  it("subtracts an open courtyard once and counts any upper level spanning it", () => {
    const courtyard = {
      type: "create_element", elementId: "court", levelId: "lvl", kind: "slab", size: { thicknessMm: 300 },
      placement: { kind: "area", outline: rect(20, 10, 120, 90), holes: [rect(30, 20, 40, 40)] },
    };
    const steps = [courtyard, { type: "assign_elements_to_group", groupId: "opt", ids: ["court"] }];
    const open = fit(site("mf-court", steps));
    expect(sf(open.footprintMm2)).toBe(7800);
    expect(sf(open.grossAreaMm2)).toBe(7800);
    const spanned = fit(site("mf-bridge", [...steps, ...floor("opt", rect(20, 10, 120, 90), 12)]));
    expect(sf(spanned.footprintMm2)).toBe(8000);
    expect(sf(spanned.grossAreaMm2)).toBe(15800);
  });

  it("measures multi-building options with combined footprint, per-building storeys, and accurate setback breach storeys", () => {
    const bldgFloor = (id: string, building: string, outline: readonly { x: number; y: number }[], topFt: number, use = "residential", holes?: readonly (readonly { x: number; y: number }[])[]) => [
      { type: "create_element", elementId: id, levelId: "lvl", kind: "slab", placement: { kind: "area", outline, ...(holes ? { holes } : {}) }, baseOffsetMm: topFt * FT, size: { thicknessMm: 300 }, values: { "struct.occupancy": use, "development.building": building } },
      { type: "assign_elements_to_group", groupId: "opt", ids: [id] },
    ];
    // North: 3 storeys at 0, 12, 24 ft (60 x 60 = 3,600 sf minus 20 x 20 = 400 sf courtyard = 3,200 sf net)
    // South: 3 storeys at 0, 11, 22 ft (different floor-to-floor; 60 x 60 = 3,600 sf, 3rd floor overhangs setback by 5 ft)
    const steps = [
      ...bldgFloor("n1", "North", rect(20, 15, 80, 75), 0, "residential", [rect(40, 35, 60, 55)]),
      ...bldgFloor("n2", "North", rect(20, 15, 80, 75), 12, "residential", [rect(40, 35, 60, 55)]),
      ...bldgFloor("n3", "North", rect(20, 15, 80, 75), 24, "residential", [rect(40, 35, 60, 55)]),
      ...bldgFloor("nr", "North", rect(20, 15, 80, 75), 36, "struct.roof_ordinary", [rect(40, 35, 60, 55)]),
      ...bldgFloor("s1", "South", rect(120, 15, 180, 75), 0),
      ...bldgFloor("s2", "South", rect(120, 15, 180, 75), 11),
      ...bldgFloor("s3", "South", rect(125, 15, 195, 75), 22),
      ...bldgFloor("sr", "South", rect(120, 15, 180, 75), 33, "struct.roof_ordinary"),
    ];
    const f = fit(site("mf-multi", steps));
    // Two 3-storey buildings with different floor-to-floor heights still count as 3 storeys (not 5).
    expect(f.storeys).toBe(3);
    expect(f.heightMm).toBeCloseTo(36 * FT);
    // North footprint 3,200 + South union (120..195 x 15..75 = 75 x 60 = 4,500) = 7,700 sf.
    expect(sf(f.footprintMm2)).toBe(7_700);
    // Gross: 3*3,200 + 2*3,600 + 70*60 (4,200) = 9,600 + 7,200 + 4,200 = 21,000 sf.
    expect(sf(f.grossAreaMm2)).toBe(21_000);
    // South's 3rd floor extends 5 ft past east setback (x=190..195 x 15..75 = 300 sf) on storey 3 (not storey 5).
    expect(f.envelope).toBe("outside");
    const sb = f.breaches.find((b) => b.control === "setbacks")!;
    expect(sb.elementIds).toEqual(["s3"]);
    expect(sf(sb.overMm2)).toBe(300);
    expect(sb.regions[0]!.storey).toBe(3);
  });

  it("measures an option inside every control, with the roof setting the top and not counted as floor area", () => {
    const f = fit(site("mf-inside", BAR));
    expect(f).toMatchObject({ envelope: "inside", state: "checked", storeys: 3, breaches: [], reasons: [] });
    expect(f.floorIds).toHaveLength(3);
    expect(f.roofIds).toHaveLength(1);
    expect(f.heightMm).toBeCloseTo(36 * FT);
    expect(sf(f.grossAreaMm2)).toBe(24_000);
    expect(sf(f.footprintMm2)).toBe(8_000);
    expect(f.byUse.map((u) => [u.use, sf(u.areaMm2), u.floors])).toEqual([["retail", 8_000, 1], ["residential", 16_000, 2]]);
    expect(f.target).toMatchObject({ met: false });
    expect(sf(f.target?.differenceMm2)).toBe(-1_000);
    expect(f.checks.map((c) => [c.control, c.result])).toEqual([["setbacks", "inside"], ["height", "inside"], ["coverage", "inside"], ["far", "inside"]]);
  });

  it("counts an exact fit as inside: height on the cap, footprint on the setback line, area on the target", () => {
    const exact = [...floor("opt", rect(10, 10, 160, 90), 0), ...floor("opt", rect(10, 10, 160, 90), 40, "struct.roof_ordinary")];
    const f = fit(site("mf-exact", exact), { ...INPUT, controls: { ...INPUT.controls, maxCoveragePct: { value: 60, ...src("coverage") } }, targetGrossMm2: 12_000 * SF });
    expect(f.envelope).toBe("inside");
    expect(f.target).toMatchObject({ met: true });
    expect(sf(f.target?.differenceMm2)).toBe(0);
  });

  it("reports a floor outside the setbacks with how much and where, without trimming it", () => {
    const f = fit(site("mf-setback", [...BAR, ...floor("opt", rect(20, 10, 125, 95), 48)]));
    expect(f.envelope).toBe("outside");
    const b = f.breaches.find((x) => x.control === "setbacks");
    expect(sf(b?.overMm2)).toBe(105 * 5);
    expect(b?.regions).toHaveLength(1);
    expect(b?.regions[0]?.storey).toBe(4);
    expect(b?.message).toBe("525 sf of floor is outside the buildable footprint (Lot 7 setbacks), on storey 4.");
    // The floor keeps its whole area: nothing is trimmed.
    expect(sf(f.grossAreaMm2)).toBe(24_000 + 105 * 85);
  });

  it("reports height, coverage and FAR breaches each with the overrun", () => {
    const big = rect(10, 10, 190, 90); // 14,400 sf: over the 12,000 sf coverage cap
    const steps = [0, 12, 24].flatMap((t) => floor("opt", big, t));
    const f = fit(site("mf-over", [...steps, ...floor("opt", big, 44, "struct.roof_ordinary")]));
    expect(f.envelope).toBe("outside");
    const by = Object.fromEntries(f.breaches.map((b) => [b.control, b]));
    expect(by.height?.overMm).toBeCloseTo(4 * FT);
    expect(by.height?.message).toBe("The top is 44 ft above the lowest floor, 4 ft over the 40 ft height cap.");
    expect(by.height?.elementIds).toEqual([f.roofIds[0]]);
    expect(sf(by.coverage?.overMm2)).toBe(2_400);
    expect(sf(by.far?.overMm2)).toBe(43_200 - 30_000);
    expect(by.setbacks).toBeUndefined();
  });

  it("leaves the fit unknown, not inside, when a control isn't stated, and not checked when one is unverified", () => {
    const model = site("mf-missing", BAR);
    const missing = fit(model, { ...INPUT, controls: { maxHeightMm: INPUT.controls!.maxHeightMm!, maxFar: INPUT.controls!.maxFar! } });
    expect(missing).toMatchObject({ envelope: "unknown", state: "not_checked" });
    expect(missing.missing).toEqual([expect.stringContaining("controls.maxCoveragePct")]);
    const none = fit(model, { ...INPUT, controls: { ...INPUT.controls, maxCoveragePct: { none: true, ...src("coverage") } } });
    expect(none).toMatchObject({ envelope: "inside", state: "checked" });
    expect(none.checks.find((c) => c.control === "coverage")?.result).toBe("none");
    const unverified = fit(model, { ...INPUT, controls: { ...INPUT.controls, maxFar: { fromParcel: true } } });
    expect(unverified).toMatchObject({ envelope: "inside", state: "not_checked", unverified: ["FAR limit"] });
    // Omitted controls and an empty controls object both leave every control open.
    expect(fit(model, { ...INPUT, controls: {} }).missing).toHaveLength(3);
    const { controls: _c, ...omitted } = INPUT;
    expect(fit(model, omitted).missing).toHaveLength(3);
    // A breach still makes it outside even with a control open.
    const breached = fit(site("mf-missing-2", [...BAR, ...floor("opt", rect(0, 0, 50, 50), 48)]), { ...INPUT, controls: {} });
    expect(breached.envelope).toBe("outside");
  });

  it("names a slab it can't read instead of dropping it, and a deleted floor stops counting", () => {
    const sloped = { type: "create_element", elementId: "ramp", levelId: "lvl", kind: "slab", placement: { kind: "area", outline: rect(130, 20, 180, 80), slope: { directionDeg: 0, rise: 0.05 } }, size: { thicknessMm: 300 } };
    const model = site("mf-unreadable", [...BAR, sloped, { type: "assign_elements_to_group", groupId: "opt", ids: ["ramp"] }]);
    const f = fit(model);
    expect(f.checks.find(check => check.control === "setbacks")).toMatchObject({ result: "unknown", value: "not fully checked" });
    expect(f.unreadable).toEqual([{ id: "ramp", reason: expect.stringContaining("sloped") }]);
    expect(f).toMatchObject({ envelope: "unknown", state: "not_checked" });
    expect(f.target?.met).toBeNull();
    const gone = commit(model, { type: "delete_elements", ids: ["ramp"], policy: "refuse" });
    expect(fit(gone)).toMatchObject({ envelope: "inside", unreadable: [] });
  });

  it("refuses a read that doesn't hold every slab, a level-limited one included, and blocks without a group or floors", () => {
    const model = site("mf-scope", BAR);
    const partial = fit(model, INPUT, { complete: false, holdsAll: (kind) => kind !== "slab" });
    expect(partial).toMatchObject({ state: "blocked", envelope: "unknown" });
    expect(partial.reasons[0]).toContain("do not hold every slab");
    expect(fit(model, { ...INPUT, groupId: "nope" }).reasons[0]).toContain('No group "nope"');
    const empty = site("mf-empty");
    expect(fit(empty).reasons[0]).toContain("holds no floor slabs");
    expect(evaluateMassingFit(model, { ...INPUT, surprise: 1 } as never)).toEqual({ refused: expect.stringContaining("surprise") });
  });

  it("prints a live block that follows an edit, and an undo prints the same table again", () => {
    const model = site("mf-sheet", BAR);
    const { subjectId, options } = massingFitSheetOptions(INPUT);
    expect(subjectId).toBe("opt");
    for (const v of Object.values(options)) expect(["string", "number", "boolean"]).toContain(typeof v);
    expect(fit(model, massingFitInputFromSheet(subjectId, options))).toEqual(fit(model));
    const draw = (m: ModelState) => withModelStatePacks(m, () => renderCalcBlock(m, { template: MASSING_FIT_SHEET_ID, options }, subjectId as never));
    const before = draw(model);
    expect(before.text).toContain("INSIDE THE ENVELOPE");
    expect(before.dependsOn).toEqual(expect.arrayContaining(["parcel", "setback", "lvl", ...fit(model).floorIds]));
    // Raising the level lifts every floor together: the fit, measured from the lowest floor, prints the same.
    const raised = commit(model, { type: "update_level", levelId: "lvl", elevationMm: 3000 });
    expect(draw(raised).text).toBe(before.text);
    const lastFloor = fit(model).floorIds[2]!;
    const moved = commit(model, { type: "set_element_values", elementIds: [lastFloor], values: { "struct.occupancy": "office" } });
    const after = draw(moved);
    expect(after.text).not.toBe(before.text);
    expect(after.text).toContain("office");
    expect(draw(model).text).toBe(before.text);
    // A slab joining the group after the sheet was drawn redraws it.
    const reads = MASSING_FIT_SHEET.additionalReads!(model, { subjectId: subjectId as never, options });
    const joined = commit(model, floor("opt", rect(20, 10, 120, 90), 48)[0]!);
    const newSlab = Object.values(joined.elements).find((e) => e.kind === "slab" && !(e.id in model.elements))!;
    expect(reads({ ...newSlab, groupId: "opt" } as never)).toBe(true);
    expect(reads({ ...newSlab, groupId: "other" } as never)).toBe(false);
  });
});
