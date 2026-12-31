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

  describe("unit mix", () => {
    const mix = [
      { name: "Studio", areaMm2: 550 * SF, share: 0.25, parkingPerUnit: 0.75 },
      { name: "1BR", areaMm2: 750 * SF, share: 0.50, parkingPerUnit: 1.0 },
      { name: "2BR", areaMm2: 1050 * SF, share: 0.25, parkingPerUnit: 1.5 },
    ] as const;

    it("reconciles whole unit counts, residual area, weighted average and per-type parking stalls", () => {
      // Base case: gross 43,200 sf, net 34,560 sf. Weighted avg = 0.25*550 + 0.5*750 + 0.25*1050 = 775 sf.
      // Continuous total = 34,560 / 775 = 44.5935... → Studio 11.148, 1BR 22.297, 2BR 11.148.
      // Floor: 11*550 + 22*750 + 11*1050 = 6,050 + 16,500 + 11,550 = 34,100 sf, residual = 460 sf (< 550 sf).
      const r = run(model, inputs({ unitSizeMm2: undefined, parkingPerUnit: undefined, unitMix: mix }));
      expect(r.state).toBe("computed");
      expect(sf(r.weightedAverageUnitSizeMm2)).toBe(775);
      expect(r.units).toBe(44);
      expect(sf(r.residualNetAreaMm2)).toBe(460);
      expect(r.unitMixBreakdown).toHaveLength(3);
      expect(r.unitMixBreakdown!.map((u) => [u.name, u.units, sf(u.allocatedAreaMm2), u.stalls])).toEqual([
        ["Studio", 11, 6_050, 8.25],
        ["1BR", 22, 16_500, 22],
        ["2BR", 11, 11_550, 16.5],
      ]);
      // Total raw stalls = 8.25 + 22 + 16.5 = 46.75 → rounded up once to 47.
      expect(r.stalls).toBe(47);
      expect(r.steps.find((s) => s.label === "Units")?.value).toContain("11 Studio, 22 1BR, 11 2BR");
      expect(r.steps.find((s) => s.label === "Parking stalls")?.value).toContain("47 (11 Studio × 0.75 + 22 1BR × 1 + 11 2BR × 1.5 = 46.75, rounded up)");
    });

    it("allocates leftover area to fitting types by largest fractional deficit without exceeding net area", () => {
      // FAR 1.0 → gross 20,000 sf, efficiency 0.5 → net 10,000 sf.
      // Continuous: Studio 3.2258, 1BR 6.4516, 2BR 3.2258.
      // Floor: 3*550 + 6*750 + 3*1050 = 9,300 sf, leftover 700 sf → only Studio (550 sf) fits → 4 Studio, 6 1BR, 3 2BR = 9,850 sf, residual 150 sf.
      const r = run(model, inputs({
        controls: { ...inputs().controls, maxFar: { value: 1.0, ...src("FAR") } },
        efficiency: 0.5,
        unitSizeMm2: undefined,
        parkingPerUnit: undefined,
        unitMix: mix,
      }));
      expect(r.units).toBe(13);
      expect(r.unitMixBreakdown!.map((u) => [u.name, u.units])).toEqual([["Studio", 4], ["1BR", 6], ["2BR", 3]]);
      expect(sf(r.residualNetAreaMm2)).toBe(150);
      // 4*0.75 + 6*1.0 + 3*1.5 = 3 + 6 + 4.5 = 13.5 → 14 stalls.
      expect(r.stalls).toBe(14);
    });

    it("hits an exact zero-residual fit when net area is an exact multiple of the mix", () => {
      // 20,000 sf × FAR 0.96875 × eff 0.8 = 15,500 sf = exact 5 Studio + 10 1BR + 5 2BR.
      const r = run(model, inputs({
        controls: { ...inputs().controls, maxFar: { value: 0.96875, ...src("FAR") } },
        efficiency: 0.8,
        unitSizeMm2: undefined,
        parkingPerUnit: undefined,
        unitMix: mix,
      }));
      expect(r.units).toBe(20);
      expect(r.unitMixBreakdown!.map((u) => [u.name, u.units])).toEqual([["Studio", 5], ["1BR", 10], ["2BR", 5]]);
      expect(r.residualNetAreaMm2).toBeLessThan(1e-3);
      // 5*0.75 + 10*1.0 + 5*1.5 = 3.75 + 10 + 7.5 = 21.25 → 22 stalls.
      expect(r.stalls).toBe(22);
    });

    it("supports a single top-level parkingPerUnit or no parking ratio with unitMix", () => {
      const bareMix = mix.map(({ name, areaMm2, share }) => ({ name, areaMm2, share }));
      const withTop = run(model, inputs({ unitSizeMm2: undefined, unitMix: bareMix, parkingPerUnit: 1.25 }));
      expect(withTop.units).toBe(44);
      expect(withTop.stalls).toBe(55); // 44 × 1.25 = 55 exact
      expect(withTop.unitMixBreakdown!.every((u) => u.parkingPerUnit === 1.25)).toBe(true);

      const noParking = run(model, inputs({ unitSizeMm2: undefined, unitMix: bareMix, parkingPerUnit: undefined }));
      expect(noParking.stalls).toBeNull();
      expect(noParking.unitMixBreakdown!.every((u) => u.parkingPerUnit === null && u.stalls === null)).toBe(true);
    });

    it("refuses invalid share sums, duplicate names, dual unitSize/unitMix, and ambiguous or partial parking ratios", () => {
      const bare = (entries: SiteYieldInput["unitMix"], extra: Partial<SiteYieldInput> = {}) =>
        evaluateSiteYield(model, inputs({ unitSizeMm2: undefined, parkingPerUnit: undefined, unitMix: entries, ...extra }), WHOLE_MODEL_READ_SCOPE);

      expect(bare([
        { name: "Studio", areaMm2: 550 * SF, share: 0.4 },
        { name: "1BR", areaMm2: 750 * SF, share: 0.4 },
      ])).toEqual({ refused: expect.stringContaining("shares must sum to 1.0") });

      expect(bare([
        { name: "Studio", areaMm2: 550 * SF, share: 0.6 },
        { name: "1BR", areaMm2: 750 * SF, share: 0.5 },
      ])).toEqual({ refused: expect.stringContaining("shares must sum to 1.0") });

      expect(bare([
        { name: "Studio", areaMm2: -100 * SF, share: 1 },
      ])).toEqual({ refused: expect.stringContaining("areaMm2") });

      expect(bare([
        { name: "1BR", areaMm2: 700 * SF, share: 0.5 },
        { name: "1br", areaMm2: 800 * SF, share: 0.5 },
      ])).toEqual({ refused: expect.stringContaining("duplicate unit type name") });

      // Dual unitSize + unitMix refused.
      expect(evaluateSiteYield(model, inputs({ unitMix: mix, parkingPerUnit: undefined }), WHOLE_MODEL_READ_SCOPE)).toEqual({
        refused: expect.stringContaining("either unitSize or unitMix, not both"),
      });

      // Partial per-type parkingPerUnit refused.
      expect(bare([
        { name: "Studio", areaMm2: 550 * SF, share: 0.5, parkingPerUnit: 0.75 },
        { name: "1BR", areaMm2: 750 * SF, share: 0.5 },
      ])).toEqual({ refused: expect.stringContaining("parkingPerUnit is missing on 1BR") });

      // Both top-level and per-type parkingPerUnit refused.
      expect(bare(mix, { parkingPerUnit: 1.0 })).toEqual({
        refused: expect.stringContaining("either once at the top level or on every entry of unitMix, not both"),
      });
    });

    it("handles extreme area ratios in bounded time without exceeding net area", () => {
      const r = run(model, inputs({
        unitSizeMm2: undefined,
        parkingPerUnit: undefined,
        unitMix: [
          { name: "Tiny", areaMm2: 100, share: 0.5 },
          { name: "Huge", areaMm2: 10_000 * SF, share: 0.5 },
        ],
      }));
      expect(r.state).toBe("computed");
      const allocated = r.unitMixBreakdown!.reduce((sum, u) => sum + u.allocatedAreaMm2, 0);
      expect(allocated).toBeLessThanOrEqual(r.netAreaMm2! + 1e-3);
      expect(r.residualNetAreaMm2!).toBeLessThan(100);
    });
  });

  describe("per-storey step-backs", () => {
    it("reduces upper-storey floorplates with multi-tier insets and shifts binding control from FAR to height & stepped setbacks", () => {
      // Height 52 ft with 12 + 10 ft → 5 storeys. Parcel 20,000 sf, base footprint 180×80 = 14,400 sf.
      // Without step-backs: envelope = 5 × 14,400 = 72,000 sf > FAR 2.5 (50,000 sf) → FAR binds!
      const baseInput = inputs({
        controls: {
          maxHeightMm: { value: 52 * FT, ...src("height") },
          maxFar: { value: 2.5, ...src("FAR") },
          maxCoveragePct: { value: 80, ...src("coverage") },
        },
      });
      const unstepped = run(model, baseInput);
      expect(unstepped.storeys).toBe(5);
      expect(sf(unstepped.envelopeGrossMm2)).toBe(72_000);
      expect(unstepped.binding).toEqual(["far"]);
      expect(sf(unstepped.grossAreaMm2)).toBe(50_000);

      // With multi-tier step-backs:
      // Storeys 1–2: 180×80 = 14,400 sf each (28,800)
      // Storeys 3–4 (15 ft inset): 150×50 = 7,500 sf each (15,000)
      // Storey 5 (25 ft inset): 130×30 = 3,900 sf (3,900)
      // Total envelope = 28,800 + 15,000 + 3,900 = 47,700 sf < FAR 50,000 sf → height & stepped setbacks bind!
      const stepped = run(model, {
        ...baseInput,
        stepBacks: [
          { fromStorey: 3, insetMm: 15 * FT, source: "Code §4.2 podium step-back" },
          { fromStorey: 5, insetMm: 25 * FT, source: "Code §4.3 crown step-back" },
        ],
      });
      expect(stepped.state).toBe("computed");
      expect(stepped.binding).toEqual(["height", "setbacks"]);
      expect(stepped.bindingMessage).toContain("stepped setbacks");
      expect(sf(stepped.envelopeGrossMm2)).toBe(47_700);
      expect(sf(stepped.grossAreaMm2)).toBe(47_700);
      expect(stepped.units).toBeLessThan(unstepped.units!);
      expect(stepped.stalls).toBeLessThan(unstepped.stalls!);
      expect(stepped.storeyBreakdown!.map((s) => [s.storey, sf(s.envelopeGrossMm2), sf(s.grossAreaMm2), s.binding])).toEqual([
        [1, 14_400, 14_400, ["setbacks"]],
        [2, 14_400, 14_400, ["setbacks"]],
        [3, 7_500, 7_500, ["setbacks"]],
        [4, 7_500, 7_500, ["setbacks"]],
        [5, 3_900, 3_900, ["setbacks"]],
      ]);
    });

    it("supports footprintFactor and maxFootprint and allocates FAR cap bottom-up across storeys", () => {
      // Height 52 ft → 5 storeys; FAR 1.8 → 36,000 sf.
      // Storeys 1–2: 14,400 sf; Storeys 3–4: 0.75 factor = 10,800 sf; Storey 5: maxFootprint 8,000 sf.
      // Envelope = 28,800 + 21,600 + 8,000 = 58,400 sf > FAR 36,000 sf → bottom-up: 14,400, 14,400, 7,200, 0, 0.
      const r = run(model, inputs({
        controls: {
          maxHeightMm: { value: 52 * FT, ...src("height") },
          maxFar: { value: 1.8, ...src("FAR") },
          maxCoveragePct: { value: 80, ...src("coverage") },
        },
        stepBacks: [
          { fromStorey: 5, maxFootprintMm2: 8_000 * SF },
          { fromStorey: 3, footprintFactor: 0.75 },
        ],
      }));
      expect(r.binding).toEqual(["far"]);
      expect(sf(r.envelopeGrossMm2)).toBe(58_400);
      expect(sf(r.grossAreaMm2)).toBe(36_000);
      expect(r.storeyBreakdown!.map((s) => [s.storey, sf(s.envelopeGrossMm2), sf(s.grossAreaMm2), s.binding])).toEqual([
        [1, 14_400, 14_400, ["setbacks"]],
        [2, 14_400, 14_400, ["setbacks"]],
        [3, 10_800, 7_200, ["far"]],
        [4, 10_800, 0, ["far"]],
        [5, 8_000, 0, ["far"]],
      ]);
    });

    it("blocks when a step-back inset is too deep for the footprint and refuses invalid step-back specs", () => {
      // Base footprint is 180 × 80 ft, so a 45 ft inset collapses the 80 ft depth.
      const collapsed = run(model, inputs({ stepBacks: [{ fromStorey: 2, insetMm: 45 * FT }] }));
      expect(collapsed.state).toBe("blocked");
      expect(collapsed.reasons[0]).toContain("Step-back from storey 2");

      // Expanding upper storey refused.
      expect(evaluateSiteYield(model, inputs({
        stepBacks: [
          { fromStorey: 2, footprintFactor: 0.5 },
          { fromStorey: 3, footprintFactor: 0.75 },
        ],
      }), WHOLE_MODEL_READ_SCOPE)).toEqual({ refused: expect.stringContaining("cannot expand outside lower storeys") });

      // Duplicate fromStorey refused.
      expect(evaluateSiteYield(model, inputs({
        stepBacks: [
          { fromStorey: 2, footprintFactor: 0.8 },
          { fromStorey: 2, insetMm: 5 * FT },
        ],
      }), WHOLE_MODEL_READ_SCOPE)).toEqual({ refused: expect.stringContaining("duplicate fromStorey 2") });

      // Multiple reduction modes on one tier refused.
      expect(evaluateSiteYield(model, inputs({
        stepBacks: [{ fromStorey: 2, insetMm: 5 * FT, footprintFactor: 0.8 }],
      }), WHOLE_MODEL_READ_SCOPE)).toEqual({ refused: expect.stringContaining("supply exactly one") });
    });
  });

  describe("derived setback footprint", () => {
    /** A 200 × 100 ft parcel with NO drawn civil.setback zone at all. */
    function parcelOnly(modelId: string, outline = rect(0, 0, 200, 100), extra: readonly unknown[] = []): ModelState {
      bindModelPacks(modelId, CIVIL_SET);
      let m: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
      for (const step of [
        { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 0 },
        { type: "create_zone", zoneId: "parcel", name: "Lot 9", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "lvl", outline } },
        ...extra,
      ]) m = commit(m, step);
      return m;
    }

    const derivedEnvelope = {
      edges: ["front", "side", "rear", "side"] as const,
      setbacks: {
        front: { valueMm: 10 * FT, ...src("front setback") },
        side: { valueMm: 10 * FT, ...src("side setback") },
        rear: { valueMm: 10 * FT, ...src("rear setback") },
      },
    };

    it("derives the same yield as an identical drawn setback zone and names the footprint source clearly", () => {
      const drawn = run(model, inputs());
      expect(drawn.footprintSource).toEqual({
        kind: "drawn_setback_zone",
        zoneId: "setback",
        zoneName: "Lot 7 setbacks",
        source: "Drawn setback zone: Lot 7 setbacks",
      });

      const bareParcel = parcelOnly("site-yield-derived");
      // Without envelope and without drawn zone → blocked with guidance.
      const noFootprint = run(bareParcel, inputs());
      expect(noFootprint.state).toBe("blocked");
      expect(noFootprint.reasons[0]).toContain("envelope");

      // With envelope → derives 180 × 80 = 14,400 sf exactly, matching the drawn setback zone!
      const derived = run(bareParcel, inputs({ envelope: derivedEnvelope }));
      expect(derived.state).toBe("computed");
      expect(derived.buildableZoneId).toBeNull();
      expect(derived.footprintSource).toMatchObject({
        kind: "derived_setbacks",
        geometry: "exact",
        source: expect.stringContaining("Derived from parcel setbacks (exact:"),
      });
      expect(sf(derived.buildableFootprintMm2)).toBe(14_400);
      expect(sf(derived.grossAreaMm2)).toBe(sf(drawn.grossAreaMm2));
      expect(derived.units).toBe(drawn.units);
      expect(derived.stalls).toBe(drawn.stalls);
      expect(derived.steps[1]!.source).toContain("Derived from parcel setbacks");
    });

    it("propagates unverified or missing derived setbacks honestly and flags concave parcels approximate", () => {
      const withStored = parcelOnly("site-yield-derived-stored", rect(0, 0, 200, 100), [
        { type: "set_element_values", elementIds: ["parcel"], values: { [SITE_LAYOUT_PARAM.frontSetbackFt]: 15 } },
      ]);
      const unverified = run(withStored, inputs({
        envelope: {
          edges: ["front", "side", "rear", "side"],
          setbacks: {
            front: { fromParcel: true },
            side: { valueMm: 10 * FT, ...src("side") },
            rear: { valueMm: 10 * FT, ...src("rear") },
          },
        },
      }));
      expect(unverified.state).toBe("not_checked");
      expect(unverified.unverified).toEqual(["front setback"]);
      expect(sf(unverified.buildableFootprintMm2)).toBe(180 * 75); // 13,500 sf

      const missing = run(withStored, inputs({
        envelope: { edges: ["front", "side", "rear", "side"], setbacks: { front: { valueMm: 10 * FT, ...src("front") } } },
      }));
      expect(missing.state).toBe("not_checked");
      expect(missing.missing).toEqual(expect.arrayContaining([
        expect.stringContaining("envelope.setbacks.side"),
        expect.stringContaining("envelope.setbacks.rear"),
      ]));
      expect(missing.grossAreaMm2).toBeNull();

      // Concave L-parcel flags approximate geometry.
      const concave = parcelOnly("site-yield-concave", [pt(0, 0), pt(100, 0), pt(100, 60), pt(40, 60), pt(40, 120), pt(0, 120)]);
      const approx = run(concave, inputs({
        envelope: {
          edges: ["front", "side", "rear", "side", "rear", "side"],
          setbacks: derivedEnvelope.setbacks,
        },
      }));
      expect(approx.state).toBe("computed");
      expect(approx.footprintSource).toMatchObject({ kind: "derived_setbacks", geometry: "approximate" });
      expect(approx.reasons.join(" ")).toContain("Approximate footprint");
    });

    it("refuses providing both buildableZoneId and envelope", () => {
      expect(evaluateSiteYield(model, inputs({ buildableZoneId: "setback", envelope: derivedEnvelope }), WHOLE_MODEL_READ_SCOPE)).toEqual({
        refused: expect.stringContaining("either buildableZone or envelope"),
      });
    });
  });
});
