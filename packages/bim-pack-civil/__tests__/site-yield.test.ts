/**
 * @jest-environment node
 *
 * The site yield study (#2268, first slice): each control binds in turn, a
 * missing input stops the study with no figures, an unverified control leaves
 * it not checked with its figures, and metric and imperial agree.
 */
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "../src/site-layout";
import { evaluateSiteYield, type SiteYieldInput, type SiteYieldResult } from "../src/site-yield";
import { CIVIL_SET, FT, commit } from "./fixtures/synthetic-site";
import { bindModelPacks } from "@permitzip/bim-pack";

const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const rect = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];
const SF = FT * FT;

/** A 200 × 100 ft parcel (20,000 sf) with a 180 × 80 ft setback envelope (14,400 sf). */
function site(modelId: string, extra: readonly unknown[] = []): ModelState {
  bindModelPacks(modelId, CIVIL_SET);
  let m: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const step of [
    { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 0 },
    { type: "create_zone", zoneId: "parcel", name: "Lot 7", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "lvl", outline: rect(0, 0, 200, 100) } },
    { type: "create_zone", zoneId: "setback", name: "Lot 7 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline: rect(10, 10, 190, 90) } },
    ...extra,
  ]) m = commit(m, step);
  return m;
}

const src = (what: string) => ({ source: `Test table, ${what}`, verified: true as const });

/** Height 40 ft with 12 + 10 ft storeys → 3 storeys. Coverage 80% → 16,000 sf (footprint 14,400 binds). FAR 3 → 60,000 sf. */
function inputs(overrides: Partial<SiteYieldInput> = {}): SiteYieldInput {
  return {
    parcelId: "parcel",
    display: "imperial",
    controls: {
      maxHeightMm: { value: 40 * FT, ...src("height") },
      maxFar: { value: 3, ...src("FAR") },
      maxCoveragePct: { value: 80, ...src("coverage") },
    },
    floorToFloor: { groundMm: 12 * FT, typicalMm: 10 * FT },
    efficiency: 0.8,
    unitSizeMm2: 800 * SF,
    parkingPerUnit: 1.5,
    ...overrides,
  };
}

function run(model: ModelState, input: SiteYieldInput): SiteYieldResult {
  const out = evaluateSiteYield(model, input, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

const sf = (mm2: number | null) => (mm2 === null ? null : Math.round(mm2 / SF));

describe("site yield study", () => {
  const model = site("site-yield");

  it("counts an exact FAR-limited fit without granting a unit for a real shortfall", () => {
    const at = (far: number) => run(model, inputs({
      controls: { ...inputs().controls, maxFar: { value: far, ...src("FAR") } },
      unitSizeMm2: 160 * SF,
      parkingPerUnit: 1,
    }));
    // 20,000 sf × 0.57 × 0.8 = 9,120 sf, exactly 57 units of 160 sf.
    expect(at(0.57)).toMatchObject({ units: 57, stalls: 57 });
    expect(at(0.57 - 1e-12)).toMatchObject({ units: 56, stalls: 56 });
  });

  it("lets the height and setbacks bind when FAR allows more", () => {
    const r = run(model, inputs());
    expect(r.state).toBe("computed");
    expect(r.storeys).toBe(3);
    expect(sf(r.parcelAreaMm2)).toBe(20_000);
    expect(sf(r.buildableFootprintMm2)).toBe(14_400);
    expect(sf(r.envelopeGrossMm2)).toBe(43_200);
    expect(sf(r.farCapMm2)).toBe(60_000);
    expect(sf(r.grossAreaMm2)).toBe(43_200);
    expect(sf(r.netAreaMm2)).toBe(34_560);
    expect(r.units).toBe(43); // 34,560 ÷ 800 = 43.2, rounded down
    expect(r.stalls).toBe(65); // 43 × 1.5 = 64.5, rounded up
    expect(r.binding).toEqual(["height", "setbacks"]);
    expect(r.bindingMessage).toBe("The height and setbacks limit this site to 43,200 sf, below the 60,000 sf FAR allows.");
    expect(r.steps.map((s) => s.label)).toEqual([
      "Parcel area", "Buildable footprint", "Storeys under the height cap", "Gross area per storey", "Envelope gross area",
      "FAR cap", "Gross floor area", "Net area", "Units", "Parking stalls",
    ]);
    expect(r.steps.every((s) => s.source.length > 0)).toBe(true);
    expect(r.steps[2]!.source).toContain("Test table, height");
  });

  it("names FAR when it limits the site below the envelope", () => {
    const r = run(model, inputs({ controls: { ...inputs().controls, maxFar: { value: 1.5, ...src("FAR") } } }));
    expect(r.binding).toEqual(["far"]);
    expect(sf(r.grossAreaMm2)).toBe(30_000);
    expect(r.bindingMessage).toBe("FAR limits this site to 30,000 sf, below the 43,200 sf the height and setbacks allow.");
  });

  it.each([
    { coverage: 80, far: 2.16, area: 43_200, footprint: "setbacks", words: "height and setbacks" },
    { coverage: 50, far: 1.5, area: 30_000, footprint: "coverage", words: "height and lot coverage" },
  ])("reports both FAR and the envelope when they tie at $area sf", ({ coverage, far, area, footprint, words }) => {
    const r = run(model, inputs({
      controls: {
        ...inputs().controls,
        maxFar: { value: far, ...src("FAR") },
        maxCoveragePct: { value: coverage, ...src("coverage") },
      },
    }));
    expect(sf(r.envelopeGrossMm2)).toBe(area);
    expect(sf(r.farCapMm2)).toBe(area);
    expect(sf(r.grossAreaMm2)).toBe(area);
    expect(r.binding).toEqual(["far", "height", footprint]);
    expect(r.bindingMessage).toContain("FAR");
    expect(r.bindingMessage).toContain(words);
    expect(r.bindingMessage).not.toContain("below");
    expect(r.steps.find((s) => s.label === "Gross floor area")).toMatchObject({
      value: expect.stringContaining("FAR cap and envelope"),
      source: "FAR cap equals the envelope",
    });
  });

  it.each([
    { far: 3, binding: ["height", "coverage", "setbacks"] },
    { far: 2.16, binding: ["far", "height", "coverage", "setbacks"] },
    { far: 1.5, binding: ["far"] },
  ])("shows the footprint and coverage tie at 72% with FAR $far", ({ far, binding }) => {
    const result = run(model, inputs({ controls: {
      ...inputs().controls,
      maxCoveragePct: { value: 72, ...src("coverage") },
      maxFar: { value: far, ...src("FAR") },
    } }));
    expect(sf(result.footprintPerStoreyMm2)).toBe(14_400);
    expect(result.steps.find((s) => s.label === "Gross area per storey")?.value).toContain("footprint equals the 72% coverage cap");
    expect(result.binding).toEqual(binding);
    expect(result.bindingMessage).toContain("height, lot coverage and setbacks");
  });

  it("uses the exact smaller area even when both limits print the same number", () => {
    const check = (value: number) => run(model, inputs({ controls: { ...inputs().controls, maxCoveragePct: { value, ...src("coverage") } } }));
    const below = check(71.9999999), above = check(72.0000001);
    expect(below.binding).toEqual(["height", "coverage"]);
    expect(below.footprintPerStoreyMm2).toBeLessThan(below.buildableFootprintMm2!);
    expect(above.binding).toEqual(["height", "setbacks"]);
    expect(above.footprintPerStoreyMm2).toBe(above.buildableFootprintMm2);
  });

  it("counts only storeys that fit under the stated height cap", () => {
    const check = (value: number) => run(model, inputs({ controls: { ...inputs().controls, maxHeightMm: { value, ...src("height") } } }));
    expect(check(12 * FT - 0.0000005).storeys).toBe(0);
    expect(check(32 * FT - 0.001).storeys).toBe(2);
    expect(check(32 * FT).storeys).toBe(3);
  });

  it("fits an 18 ft ground storey and a 10 ft storey under exactly 28 ft", () => {
    const check = (value: number) => run(model, inputs({
      controls: { ...inputs().controls, maxHeightMm: { value, ...src("height") } },
      floorToFloor: { groundMm: 18 * FT, typicalMm: 10 * FT },
    }));
    expect(check(28 * FT)).toMatchObject({ storeys: 2, units: 28, stalls: 42 });
    expect(check(28 * FT - 0.0000005)).toMatchObject({ storeys: 1, units: 14, stalls: 21 });
  });

  it("rounds 2.9999995 units down and retains a full third unit when it fits", () => {
    // Each 54,864 × 24,384 mm storey holds exactly one unit at full efficiency.
    const unitSizeMm2 = 54_864 * 24_384;
    expect(run(model, inputs({ unitSizeMm2, efficiency: 2.9999995 / 3 })).units).toBe(2);
    expect(run(model, inputs({ unitSizeMm2, efficiency: 1 })).units).toBe(3);
  });

  it("rounds 1.0000002 stalls up and leaves an exact decimal ratio alone", () => {
    const spec = { unitSizeMm2: 54_864 * 24_384, efficiency: 1 };
    const full = run(model, inputs({ ...spec, parkingPerUnit: 0.3333334 }));
    expect(full).toMatchObject({ units: 3, stalls: 2 });
    expect(full.steps.at(-1)?.value).toContain("0.3333334 per unit");
    expect(run(model, inputs({ ...spec, parkingPerUnit: 0.3333333 }))).toMatchObject({ units: 3, stalls: 1 });
    expect(run(model, inputs({ unitSizeMm2: 40_000_000, efficiency: 1, parkingPerUnit: 0.07 }))).toMatchObject({ units: 100, stalls: 7 });
  });

  it("lets lot coverage limit each storey when it is smaller than the footprint", () => {
    const r = run(model, inputs({ controls: { ...inputs().controls, maxCoveragePct: { value: 50, ...src("coverage") } } }));
    expect(sf(r.footprintPerStoreyMm2)).toBe(10_000);
    expect(r.binding).toEqual(["height", "coverage"]);
    expect(sf(r.grossAreaMm2)).toBe(30_000);
  });

  it("counts fewer storeys under a lower height cap", () => {
    const r = run(model, inputs({ controls: { ...inputs().controls, maxHeightMm: { value: 21.9 * FT, ...src("height") } } }));
    expect(r.storeys).toBe(1);
    expect(sf(r.grossAreaMm2)).toBe(14_400);
    const none = run(model, inputs({ controls: { ...inputs().controls, maxHeightMm: { value: 11 * FT, ...src("height") } } }));
    expect(none.storeys).toBe(0);
    expect(none.units).toBe(0);
  });

  it("accepts a stated absence of FAR and coverage controls", () => {
    const r = run(model, inputs({ controls: { ...inputs().controls, maxFar: { none: true, ...src("no FAR") }, maxCoveragePct: { none: true, ...src("no coverage") } } }));
    expect(r.state).toBe("computed");
    expect(r.farCapMm2).toBeNull();
    expect(r.bindingMessage).toBe("The height and setbacks limit this site to 43,200 sf. No FAR control applies.");
  });

  it("stops with no figures and names each missing input, never a default", () => {
    const { maxCoveragePct: _c, ...noCoverage } = inputs().controls!;
    const r = run(model, inputs({ controls: noCoverage, efficiency: undefined }));
    expect(r.state).toBe("not_checked");
    expect(r.missing).toEqual([expect.stringContaining("controls.maxCoveragePct"), expect.stringContaining("efficiency")]);
    expect(r.grossAreaMm2).toBeNull();
    expect(r.units).toBeNull();
    expect(r.stalls).toBeNull();
    expect(r.binding).toBeNull();
  });

  it("leaves stalls unworked, not zero, without a parking ratio", () => {
    const r = run(model, inputs({ parkingPerUnit: undefined }));
    expect(r.state).toBe("computed");
    expect(r.stalls).toBeNull();
    expect(r.steps.at(-1)!.value).toContain("not worked");
  });

  it("reports an unverified control as not checked, with its figures", () => {
    const r = run(model, inputs({ controls: { ...inputs().controls, maxFar: { value: 3, source: "Draft memo" } } }));
    expect(r.state).toBe("not_checked");
    expect(r.unverified).toEqual(["FAR limit"]);
    expect(r.reasons[0]).toContain("Unverified: FAR limit");
    expect(sf(r.grossAreaMm2)).toBe(43_200);
  });

  it("uses the parcel's stored FAR only when asked, as unverified", () => {
    const stored = site("site-yield-stored", [{ type: "set_element_values", elementIds: ["parcel"], values: { [SITE_LAYOUT_PARAM.maxFar]: 1 } }]);
    const r = run(stored, inputs({ controls: { ...inputs().controls, maxFar: { fromParcel: true } } }));
    expect(r.state).toBe("not_checked");
    expect(sf(r.grossAreaMm2)).toBe(20_000);
    expect(r.controls.find((c) => c.control === "far")!.source).toContain("civil.max_far");
    const missing = run(model, inputs({ controls: { ...inputs().controls, maxFar: { fromParcel: true } } }));
    expect(missing.missing).toEqual([expect.stringContaining("stores no FAR")]);
  });

  it("gives the same yield in metric", () => {
    const imperial = run(model, inputs());
    const metric = run(model, inputs({ display: "metric" }));
    expect(metric.grossAreaMm2).toBeCloseTo(imperial.grossAreaMm2!, 6);
    expect(metric.units).toBe(imperial.units);
    expect(metric.steps[0]!.value).toBe("1,858 m²");
  });

  it("blocks when the parcel or its buildable footprint is missing", () => {
    expect(run(model, inputs({ parcelId: "nope" })).state).toBe("blocked");
    const bare = site("site-yield-bare", [{ type: "create_zone", zoneId: "setback-2", name: "Second", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline: rect(20, 20, 60, 60) } }]);
    const two = run(bare, inputs());
    expect(two.state).toBe("blocked");
    expect(two.reasons[0]).toContain("More than one setback zone");
    expect(run(bare, inputs({ buildableZoneId: "setback-2" })).state).toBe("computed");
    const partial = evaluateSiteYield(model, inputs(), { holdsAll: () => false });
    expect("refused" in partial ? null : partial.reasons[0]).toContain("reads do not hold every zone");
  });

  it("refuses malformed input", () => {
    expect(evaluateSiteYield(model, { ...inputs(), efficiency: 1.2 }, WHOLE_MODEL_READ_SCOPE)).toEqual({ refused: expect.stringContaining("efficiency") });
  });
});
