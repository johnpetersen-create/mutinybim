/**
 * @jest-environment node
 *
 * Site yield study → reviewable block massing planner (#2268, later step 1):
 * reuses `evaluateSiteYieldInternal` directly (single source of truth), fits
 * per-storey footprints strictly inside the setback boundary (convex and
 * concave), handles height-, coverage-, step-back-, and FAR-capped parcels,
 * integrates with `evaluateMassingFit` (both drawn setback zone and derived
 * setbacks), and fails closed with exact reasons on blocked/missing studies.
 */
import { DEFAULT_SETTINGS, outlineAreaMm2, planAreaCoverage, type ModelState } from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { WHOLE_MODEL_READ_SCOPE, bindModelPacks } from "@permitzip/bim-pack";
import { evaluateMassingFit } from "../src/massing-fit";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "../src/site-layout";
import { type SiteYieldInput } from "../src/site-yield";
import { evaluateSiteYieldMassingPlan, type SiteYieldMassingPlan } from "../src/site-yield-massing";
import { CIVIL_SET, FT, commit } from "./fixtures/synthetic-site";

const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const rect = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];
const SF = FT * FT;
const sf = (mm2: number | null | undefined) => (mm2 === null || mm2 === undefined ? null : Math.round(mm2 / SF));

const src = (what: string) => ({ source: `Test table, ${what}`, verified: true as const });

function makeSite(
  modelId: string,
  opts: {
    parcel?: readonly { x: number; y: number }[];
    setback?: readonly { x: number; y: number }[] | null;
    maxFar?: number;
  } = {},
): ModelState {
  bindModelPacks(modelId, CIVIL_SET);
  let m: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const steps: unknown[] = [
    { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 0 },
    { type: "create_zone", zoneId: "parcel", name: "Lot 7", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "lvl", outline: opts.parcel ?? rect(0, 0, 200, 100) } },
  ];
  if (opts.setback !== null) {
    steps.push({ type: "create_zone", zoneId: "setback", name: "Lot 7 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline: opts.setback ?? rect(10, 10, 190, 90) } });
  }
  if (opts.maxFar !== undefined) {
    steps.push({ type: "set_element_values", elementIds: ["parcel"], values: { [SITE_LAYOUT_PARAM.maxFar]: opts.maxFar } });
  }
  for (const step of steps) m = commit(m, step);
  return m;
}

function baseInput(overrides: Partial<SiteYieldInput> = {}): SiteYieldInput {
  return {
    parcelId: "parcel",
    display: "imperial",
    controls: {
      maxHeightMm: { value: 65 * FT, ...src("height") },
      maxFar: { value: 3, ...src("FAR") },
      maxCoveragePct: { value: 80, ...src("coverage") },
    },
    floorToFloor: { groundMm: 15 * FT, typicalMm: 10.5 * FT },
    efficiency: 0.82,
    unitSizeMm2: 850 * SF,
    parkingPerUnit: 1,
    ...overrides,
  };
}

function plan(model: ModelState, input: SiteYieldInput): SiteYieldMassingPlan {
  const out = evaluateSiteYieldMassingPlan(model, input, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

/** Stages a ready plan into a model and checks it with `evaluateMassingFit`. */
function stageAndFit(
  model: ModelState,
  ready: Extract<SiteYieldMassingPlan, { state: "ready" }>,
  input: SiteYieldInput,
) {
  let m = commit(model, { type: "create_group", groupId: "opt", name: "Yield massing" });
  const ids: string[] = [];
  for (const s of ready.storeys) {
    const id = `slab-${s.storey}`;
    m = commit(m, {
      type: "create_element", elementId: id, levelId: "lvl", kind: "slab",
      placement: { kind: "area", outline: s.outline }, baseOffsetMm: s.elevationFromMm,
      size: { thicknessMm: 300 }, values: { "struct.occupancy": "residential" },
    });
    ids.push(id);
  }
  m = commit(m, {
    type: "create_element", elementId: "slab-roof", levelId: "lvl", kind: "slab",
    placement: { kind: "area", outline: ready.roof.outline }, baseOffsetMm: ready.roof.offsetMm,
    size: { thicknessMm: 300 }, values: { "struct.occupancy": "struct.roof_ordinary" },
  });
  ids.push("slab-roof");
  m = commit(m, { type: "assign_elements_to_group", groupId: "opt", ids });
  const fit = evaluateMassingFit(m, {
    parcelId: input.parcelId,
    groupId: "opt",
    display: input.display,
    ...(input.buildableZoneId !== undefined ? { buildableZoneId: input.buildableZoneId } : {}),
    ...(input.envelope !== undefined ? { envelope: input.envelope } : {}),
    ...(input.controls !== undefined ? { controls: input.controls } : {}),
  }, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in fit) throw new Error(fit.refused);
  return fit;
}

describe("site yield study to block massing planner (#2268)", () => {
  it("plans a height-and-setbacks-limited rectangular parcel and passes every massingFit check", () => {
    const model = makeSite("ym-rect");
    // 200×100 parcel = 20,000 sf; 180×80 setback = 14,400 sf; height 65 ft with 15 + 10.5 → 5 storeys (57 ft).
    // 5 × 14,400 = 72,000 sf; FAR 4 → 80,000 sf so height + setbacks bind.
    const input = baseInput({ controls: { ...baseInput().controls, maxFar: { value: 4, ...src("FAR") } } });
    const res = plan(model, input);
    expect(res.state).toBe("ready");
    if (res.state !== "ready") return;
    expect(res.storeys).toHaveLength(5);
    expect(res.roof.offsetMm).toBeCloseTo(57 * FT, 2);
    expect(sf(res.storeys.reduce((s, r) => s + r.actualAreaMm2, 0))).toBe(72_000);

    const fit = stageAndFit(model, res, input);
    expect(fit).toMatchObject({ state: "checked", envelope: "inside", storeys: 5, breaches: [] });
    expect(fit.checks.map((c) => [c.control, c.result])).toEqual([
      ["setbacks", "inside"], ["height", "inside"], ["coverage", "inside"], ["far", "inside"],
    ]);
  });

  it("insets upper storeys for stepBacks (inset, footprintFactor, and maxFootprint) inside lower storeys", () => {
    const model = makeSite("ym-stepbacks");
    const input = baseInput({
      controls: { ...baseInput().controls, maxFar: { value: 5, ...src("FAR") } },
      stepBacks: [
        { fromStorey: 3, insetMm: 10 * FT, source: "Mid-rise step-back" },
        { fromStorey: 5, footprintFactor: 0.4, source: "Penthouse tier" },
      ],
    });
    const res = plan(model, input);
    expect(res.state).toBe("ready");
    if (res.state !== "ready") return;
    expect(res.storeys).toHaveLength(5);
    const areas = res.storeys.map((s) => sf(s.actualAreaMm2));
    // Storeys 1–2: 14,400 sf; Storeys 3–4: 160×60 = 9,600 sf; Storey 5: 40% of 14,400 = 5,760 sf
    expect(areas).toEqual([14_400, 14_400, 9_600, 9_600, 5_760]);
    // Every upper storey stays strictly inside the storey below it.
    for (let i = 1; i < res.storeys.length; i++) {
      const cov = planAreaCoverage({ outline: res.storeys[i]!.outline }, [], [{ outline: res.storeys[i - 1]!.outline }]);
      expect(typeof cov).not.toBe("string");
      if (typeof cov !== "string") expect(measureIn(cov.uncoveredArea, "mm2")).toBe(0);
    }
    const fit = stageAndFit(model, res, input);
    expect(fit).toMatchObject({ state: "checked", envelope: "inside", storeys: 5, breaches: [] });
  });

  it("shrinks floorplates cleanly for coverage-capped parcels without breaching setbacks or coverage", () => {
    const model = makeSite("ym-coverage");
    // 50% coverage = 10,000 sf (< 14,400 sf setback zone); 5 storeys → 50,000 sf.
    const input = baseInput({
      controls: { ...baseInput().controls, maxCoveragePct: { value: 50, ...src("coverage") }, maxFar: { value: 5, ...src("FAR") } },
    });
    const res = plan(model, input);
    expect(res.state).toBe("ready");
    if (res.state !== "ready") return;
    expect(res.storeys).toHaveLength(5);
    for (const s of res.storeys) {
      expect(s.actualAreaMm2).toBeLessThanOrEqual(10_000 * SF);
      expect(sf(s.actualAreaMm2)).toBe(10_000);
    }
    const fit = stageAndFit(model, res, input);
    expect(fit).toMatchObject({ state: "checked", envelope: "inside", breaches: [] });
    expect(sf(fit.footprintMm2)).toBe(10_000);
    expect(sf(fit.grossAreaMm2)).toBe(50_000);
  });

  it("trims partial top storey and omits zero-area storeys on FAR-capped parcels", () => {
    const model = makeSite("ym-far");
    // FAR 1.5 → 30,000 sf cap. Setback = 14,400 sf → storey 1 (14,400) + storey 2 (14,400) + storey 3 (1,200); storeys 4–5 omitted!
    const input = baseInput({
      controls: { ...baseInput().controls, maxFar: { value: 1.5, ...src("FAR") } },
    });
    const res = plan(model, input);
    expect(res.state).toBe("ready");
    if (res.state !== "ready") return;
    expect(res.study.storeys).toBe(5);
    expect(res.storeys).toHaveLength(3);
    expect(res.storeys.map((s) => sf(s.actualAreaMm2))).toEqual([14_400, 14_400, 1_200]);
    const totalMm2 = res.storeys.reduce((sum, s) => sum + s.actualAreaMm2, 0);
    expect(totalMm2).toBeLessThanOrEqual(30_000 * SF);
    expect(sf(totalMm2)).toBe(30_000);

    const fit = stageAndFit(model, res, input);
    expect(fit).toMatchObject({ state: "checked", envelope: "inside", storeys: 3, breaches: [] });
    expect(sf(fit.grossAreaMm2)).toBe(30_000);
  });

  it("keeps concave (L-shaped) setback polygons strictly inside setbacks under coverage and FAR caps", () => {
    // L-shaped setback zone inside 200×120 parcel: 160×80 minus 100×40 notch = 12,800 - 4,000 = 8,800 sf
    const lSetback = [pt(20, 20), pt(180, 20), pt(180, 100), pt(120, 100), pt(120, 60), pt(20, 60)];
    const model = makeSite("ym-concave", { parcel: rect(0, 0, 200, 120), setback: lSetback });
    // Coverage 30% of 24,000 = 7,200 sf (< 8,800 sf), FAR 0.65 → 15,600 sf (2 full 7,200 + 1,200 partial 3rd floor!)
    const input = baseInput({
      controls: {
        maxHeightMm: { value: 55 * FT, ...src("height") },
        maxCoveragePct: { value: 30, ...src("coverage") },
        maxFar: { value: 0.65, ...src("FAR") },
      },
    });
    const res = plan(model, input);
    expect(res.state).toBe("ready");
    if (res.state !== "ready") return;
    expect(res.storeys).toHaveLength(3);
    for (const s of res.storeys) {
      expect(outlineAreaMm2(s.outline)).toBeLessThanOrEqual(s.targetAreaMm2);
      const cov = planAreaCoverage({ outline: s.outline }, [], [{ outline: lSetback }]);
      expect(typeof cov).not.toBe("string");
      if (typeof cov !== "string") expect(measureIn(cov.uncoveredArea, "mm2")).toBe(0);
    }
    const fit = stageAndFit(model, res, input);
    expect(fit).toMatchObject({ state: "checked", envelope: "inside", storeys: 3, breaches: [] });
    expect(sf(fit.grossAreaMm2)).toBe(15_600);
  });

  it("works with derived parcel setbacks (envelope) even without a drawn setback zone, and massingFit verifies it", () => {
    const model = makeSite("ym-derived", { setback: null });
    const input = baseInput({
      envelope: {
        edges: ["front", "side", "rear", "side"],
        setbacks: {
          front: { valueMm: 15 * FT, ...src("front") },
          side: { valueMm: 10 * FT, ...src("side") },
          rear: { valueMm: 15 * FT, ...src("rear") },
        },
      },
    });
    const res = plan(model, input);
    expect(res.state).toBe("ready");
    if (res.state !== "ready") return;
    // 180×70 = 12,600 sf per storey; 5 storeys = 63,000 sf capped by FAR 3 → 60,000 sf!
    expect(res.storeys).toHaveLength(5);
    const fit = stageAndFit(model, res, input);
    expect(fit).toMatchObject({ state: "checked", envelope: "inside", storeys: 5, breaches: [] });
    expect(sf(fit.grossAreaMm2)).toBe(60_000);
  });

  it("fails closed with the study's exact reasons when blocked, missing inputs, or zero storeys", () => {
    // 1. Missing setback zone (blocked)
    const noSetback = makeSite("ym-blocked-setback", { setback: null });
    const r1 = plan(noSetback, baseInput());
    expect(r1.state).toBe("refused");
    if (r1.state === "refused") {
      expect(r1.study.state).toBe("blocked");
      expect(r1.reasons.join(" ")).toMatch(/No building setback zone/);
    }

    // 2. Missing control (not_checked with missing inputs)
    const model = makeSite("ym-missing-ctrl");
    const r2 = plan(model, baseInput({
      controls: { maxHeightMm: { value: 65 * FT, ...src("height") }, maxFar: { value: 3, ...src("FAR") } },
    }));
    expect(r2.state).toBe("refused");
    if (r2.state === "refused") {
      expect(r2.study.missing).toContainEqual(expect.stringContaining("controls.maxCoveragePct"));
      expect(r2.reasons.join(" ")).toMatch(/maxCoveragePct/);
    }

    // 3. Height cap shorter than ground storey (0 storeys)
    const r3 = plan(model, baseInput({
      controls: { ...baseInput().controls, maxHeightMm: { value: 10 * FT, ...src("height") } },
    }));
    expect(r3.state).toBe("refused");
    if (r3.state === "refused") {
      expect(r3.study.storeys).toBe(0);
      expect(r3.reasons.join(" ")).toMatch(/no storeys/i);
    }
  });
});
