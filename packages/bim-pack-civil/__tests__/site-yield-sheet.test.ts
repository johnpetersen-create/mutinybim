/**
 * @jest-environment node
 *
 * The site yield study as a live calculation sheet: the block works the same
 * read as `civil.yieldStudy` every time it draws, so the figures follow an
 * edit to the parcel or its setback zone, a missing input prints "not worked"
 * instead of a figure, and the block names the setback zones it reads.
 */
import { DEFAULT_SETTINGS, renderCalcBlock, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WHOLE_MODEL_READ_SCOPE, bindModelPacks } from "@permitzip/bim-pack";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "../src/site-layout";
import { evaluateUncheckedSiteYield, type SiteYieldInput, type SiteYieldResult, type UncheckedSiteYieldInput } from "../src/site-yield";
import { SITE_YIELD_SHEET_ID, siteYieldInputFromSheet, siteYieldSheetOptions } from "../src/site-yield-sheet";
import { CIVIL_SET, FT, commit } from "./fixtures/synthetic-site";

const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const rect = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];
const SF = FT * FT;

/** A 200 × 100 ft parcel (20,000 sf) storing FAR 1.5, with a 180 × 80 ft setback envelope (14,400 sf). */
function site(modelId: string): ModelState {
  bindModelPacks(modelId, CIVIL_SET);
  let m: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const step of [
    { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 0 },
    { type: "create_zone", zoneId: "parcel", name: "Lot 7", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "lvl", outline: rect(0, 0, 200, 100) } },
    { type: "create_zone", zoneId: "setback", name: "Lot 7 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline: rect(10, 10, 190, 90) } },
    { type: "set_element_values", elementIds: ["parcel"], values: { [SITE_LAYOUT_PARAM.maxFar]: 1.5 } },
  ]) m = commit(m, step);
  return m;
}

const src = (what: string) => ({ source: `Test table, ${what}`, verified: true as const });

/** Height 40 ft, 12 + 10 ft storeys → 3 storeys of 14,400 sf = 43,200 sf; the stored FAR 1.5 caps it at 30,000 sf. */
const INPUT: SiteYieldInput = {
  parcelId: "parcel",
  display: "imperial",
  controls: {
    maxHeightMm: { value: 40 * FT, ...src("height") },
    maxFar: { fromParcel: true, verified: true },
    maxCoveragePct: { value: 80, ...src("coverage") },
  },
  floorToFloor: { groundMm: 12 * FT, typicalMm: 10 * FT },
  efficiency: 0.8,
  unitSizeMm2: 800 * SF,
  parkingPerUnit: 1.5,
  basis: "Test assumptions",
};

function study(model: ModelState, input: SiteYieldInput | UncheckedSiteYieldInput = INPUT): SiteYieldResult {
  const out = evaluateUncheckedSiteYield(model, input, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

function sheet(model: ModelState, input: SiteYieldInput = INPUT) {
  const { subjectId, options } = siteYieldSheetOptions(input);
  return withModelStatePacks(model, () => renderCalcBlock(model, { template: SITE_YIELD_SHEET_ID, options }, subjectId as never));
}

const row = (text: string, label: string) => text.split("\n").find((l) => l.startsWith(`${label} | `)) ?? "";

describe("site yield study sheet", () => {
  const model = site("site-yield-sheet");

  it("stores the study as flat block options and reads back the same input", () => {
    const { subjectId, options } = siteYieldSheetOptions(INPUT);
    expect(subjectId).toBe("parcel");
    for (const v of Object.values(options)) expect(["string", "number", "boolean"]).toContain(typeof v);
    for (const v of Object.values(options)) if (typeof v === "string") expect(v.length).toBeLessThanOrEqual(400);
    expect(study(model, siteYieldInputFromSheet(subjectId, options))).toEqual(study(model));
    const none = { ...INPUT, controls: { ...INPUT.controls, maxFar: { none: true as const, ...src("FAR") }, maxCoveragePct: { none: true as const, ...src("coverage") } } };
    const back = siteYieldSheetOptions(none);
    expect(study(model, siteYieldInputFromSheet(back.subjectId, back.options))).toEqual(study(model, none));
    // A stored value of the wrong type reaches the read, which names it.
    expect(() => study(model, siteYieldInputFromSheet(subjectId, { ...options, efficiency: "most" }))).toThrow(/^efficiency: /);
  });

  it("prints every figure, the controls, the binding control and the result the read works", () => {
    const s = study(model);
    expect(s).toMatchObject({ state: "computed", storeys: 3, units: 30, stalls: 45, binding: ["far"] });
    const { text, unresolved, dependsOn } = sheet(model);
    expect(unresolved).toEqual([]);
    expect(row(text, "Parcel area")).toBe("Parcel area | 20,000 | sf | Outline of Lot 7");
    expect(row(text, "Envelope gross area")).toContain("| 43,200 | sf |");
    expect(row(text, "FAR cap")).toContain("| 30,000 | sf | 1.5 × 20,000 sf");
    expect(row(text, "Gross floor area")).toContain("| 30,000 | sf |");
    expect(row(text, "Units")).toContain("| 30 | units |");
    expect(row(text, "Parking stalls")).toContain("| 45 | stalls |");
    expect(text).toContain(`Binding control | FAR: ${s.bindingMessage}`);
    expect(text).toContain("Result | COMPUTED");
    expect(text).toContain("Height cap | 40 ft | Test table, height | verified");
    expect(text).toContain("Result: Units = 30");
    // The block reads the parcel and every setback zone, so editing either re-runs it.
    expect(dependsOn).toEqual(["parcel", "setback"]);
  });

  it("follows an edit to the parcel's stored FAR and to the setback envelope", () => {
    const higherFar = commit(model, { type: "set_element_values", elementIds: ["parcel"], values: { [SITE_LAYOUT_PARAM.maxFar]: 3 } });
    expect(study(higherFar)).toMatchObject({ units: 43, binding: ["height", "setbacks"] });
    expect(row(sheet(higherFar).text, "Gross floor area")).toContain("| 43,200 | sf |");
    expect(row(sheet(higherFar).text, "Units")).toContain("| 43 |");

    const redrawn = commit(higherFar, { type: "delete_zones", zoneIds: ["setback"] });
    const smallerEnvelope = commit(redrawn, { type: "create_zone", zoneId: "setback-2", name: "Lot 7 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline: rect(20, 20, 180, 80) } });
    const s = study(smallerEnvelope);
    expect(Math.round(s.buildableFootprintMm2! / SF)).toBe(9_600);
    expect(row(sheet(smallerEnvelope).text, "Buildable footprint")).toContain("| 9,600 | sf |");
    expect(row(sheet(smallerEnvelope).text, "Units")).toContain(`| ${s.units} |`);
    // The model it started from still prints its own figures.
    expect(row(sheet(model).text, "Units")).toContain("| 30 |");
  });

  it("prints a missing input as not worked, never as a figure", () => {
    const { maxCoveragePct: _dropped, ...controls } = INPUT.controls!;
    const { text } = sheet(model, { ...INPUT, controls });
    expect(row(text, "Units")).toBe("Units | — | units | not worked: an input is missing");
    expect(text).toContain("Result | NOT CHECKED (MISSING INPUT)");
    expect(text).toContain("Missing input: controls.maxCoverage");
    expect(text).not.toContain("Gross floor area");
  });

  it("says what is wrong when the subject is not a parcel", () => {
    const { options } = siteYieldSheetOptions(INPUT);
    const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const { text, unresolved } = withModelStatePacks(model, () => renderCalcBlock(model, { template: SITE_YIELD_SHEET_ID, options }, "setback" as never));
    expect(text).toBe('Site yield study: Zone "setback" is not a parcel (civil.parcel).');
    expect(unresolved).toEqual([SITE_YIELD_SHEET_ID]);
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it("keeps existing single-unit unstepped sheets free of extra unit-mix or storey-breakdown sections", () => {
    const { text } = sheet(model);
    expect(text).not.toContain("Unit mix");
    expect(text).not.toContain("Storey breakdown");
    expect(text).not.toContain("Footprint source");
  });

  it("round-trips unitMix, stepBacks and derived envelope via flat options and prints their live sections", () => {
    const richInput: SiteYieldInput = {
      parcelId: "parcel",
      display: "imperial",
      envelope: {
        edges: ["front", "side", "rear", "side"],
        setbacks: {
          front: { valueMm: 10 * FT, ...src("front setback") },
          side: { valueMm: 10 * FT, ...src("side setback") },
          rear: { valueMm: 10 * FT, ...src("rear setback") },
        },
      },
      controls: {
        maxHeightMm: { value: 52 * FT, ...src("height") },
        maxFar: { value: 2.5, ...src("FAR") },
        maxCoveragePct: { value: 80, ...src("coverage") },
      },
      floorToFloor: { groundMm: 12 * FT, typicalMm: 10 * FT },
      stepBacks: [
        { fromStorey: 4, insetMm: 15 * FT, source: "Code §4.2 upper step-back" },
      ],
      efficiency: 0.8,
      unitMix: [
        { name: "Studio", areaMm2: 550 * SF, share: 0.25, parkingPerUnit: 0.75 },
        { name: "1BR", areaMm2: 750 * SF, share: 0.50, parkingPerUnit: 1.0 },
        { name: "2BR", areaMm2: 1050 * SF, share: 0.25, parkingPerUnit: 1.5 },
      ],
      basis: "Multifamily test-fit",
    };

    const { subjectId, options } = siteYieldSheetOptions(richInput);
    for (const v of Object.values(options)) {
      expect(["string", "number", "boolean"]).toContain(typeof v);
      if (typeof v === "string") expect(v.length).toBeLessThanOrEqual(400);
    }
    expect(study(model, siteYieldInputFromSheet(subjectId, options))).toEqual(study(model, richInput));

    const { text, unresolved } = sheet(model, richInput);
    expect(unresolved).toEqual([]);
    expect(text).toContain("Storey breakdown");
    expect(text).toContain("15 ft inset");
    expect(text).toContain("Unit mix");
    expect(text).toContain("Studio | 550 sf | 25%");
    expect(text).toContain("1BR | 750 sf | 50%");
    expect(text).toContain("2BR | 1,050 sf | 25%");
    expect(text).toContain("Total | 775 sf avg");
    expect(text).toContain("Footprint source | Derived from parcel setbacks (exact:");
    expect(text).toContain("Result | COMPUTED");

    // Malformed JSON chunk in options is refused cleanly by field name.
    expect(() => study(model, siteYieldInputFromSheet(subjectId, { ...options, unitMix_0: "{not-json" }))).toThrow(/^unitMix:/);
  });
});
