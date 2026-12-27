/**
 * @jest-environment node
 *
 * #2401: deterministic bank-volume bounds for two TIN surfaces under
 * independently declared surface-elevation uncertainties.
 *
 * Hand calculations (10 m × 10 m = 100 m² plan area; ±0.05 m per surface):
 * 1. Flat 1 m cut (existing z = 10.00 m, proposed z = 9.00 m, Δz = −1.00 m):
 *      nominal: cut = 100 m³, fill = 0 m³, net = −100 m³
 *      opposing shifts (±(0.05 + 0.05) = ±0.10 m on Δz):
 *        Δz = −0.90 m → cut = 90 m³, fill = 0 m³, net = −90 m³
 *        Δz = −1.10 m → cut = 110 m³, fill = 0 m³, net = −110 m³
 *      deterministic bound: cut [90, 110] bank m³, fill [0, 0] bank m³
 * 2. Zero crossing (existing z = 0 m, proposed z = −0.50 + 0.10·x over x ∈ [0, 10]):
 *      nominal zero at x = 5 m: cut = 12.5 m³, fill = 12.5 m³, net = 0 m³
 *      Δz + 0.10 m (zero at x = 4 m): cut = 8.0 m³, fill = 18.0 m³, net = +10.0 m³
 *      Δz − 0.10 m (zero at x = 6 m): cut = 18.0 m³, fill = 8.0 m³, net = −10.0 m³
 *      gross bounds stay separate: cut [8, 18] m³, fill [8, 18] m³, net [−10, +10] m³
 * 3. Missing proposed triangle (only 50 m² covered of 100 m²):
 *      whole-area bound is withheld; coveredArea = 50 m², unknownArea = 50 m².
 *
 * Note: deterministic bounds under uniform opposing surface-elevation shifts,
 * not probabilities, survey certifications, or field/bid quantities.
 */
import { qty, to, type Quantity, type UnitFor } from "@permitzip/bim-units";
import { asElementId, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, runPackCalc } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "../src/pack";
import { gradingSurfaceRecord, type GradingSurface, type SurfaceRole, type TinFace, type TinVertex } from "../src/surfaces";
import { cutFillBetween } from "../src/tin-volume";

const SET = PackSet.create([CIVIL_PACK]);
const AREA_EPS_M2 = 1e-6;

interface Interval {
  readonly min: number;
  readonly nominal: number;
  readonly max: number;
}

interface UncertaintyDeclaration {
  readonly existing?: Quantity<"length"> | null;
  readonly proposed?: Quantity<"length"> | null;
  readonly targetArea?: Quantity<"area"> | null;
}

interface UncertaintyReport {
  readonly status: "Bounded" | "Withheld (incomplete coverage)" | "Not assessed";
  readonly method: "deterministic opposing surface shifts; not probabilistic";
  readonly coveredAreaM2: number;
  readonly unknownAreaM2: number;
  readonly targetAreaM2: number | null;
  readonly cutBankM3: Interval | null;
  readonly fillBankM3: Interval | null;
  readonly netBankM3: Interval | null;
  readonly reason: string;
}

const len = (value: number, unit: UnitFor<"length"> = "m"): Quantity<"length"> => qty("length", value, unit);

function squareTin(
  id: string,
  role: SurfaceRole,
  zAt: (x: number, y: number) => number,
  faces: readonly TinFace[] = [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }],
  unit: "m" | "ft" = "m",
): GradingSurface {
  const coords: readonly [string, number, number][] = [["p1", 0, 0], ["p2", 10, 0], ["p3", 10, 10], ["p4", 0, 10]];
  const points: TinVertex[] = coords.map(([pid, x, y]) => ({
    id: pid,
    easting: len(to(len(x), unit), unit),
    northing: len(to(len(y), unit), unit),
    elevation: len(to(len(zAt(x, y)), unit), unit),
  }));
  return { id, name: id, role, linearUnit: unit, sourceLinearUnit: unit, points, faces };
}

function shiftSurface(surface: GradingSurface, deltaM: number): GradingSurface {
  const unit = surface.linearUnit;
  return {
    ...surface,
    points: surface.points.map((p) => ({
      ...p,
      elevation: len(to(len(to(p.elevation, "m") + deltaM, "m"), unit), unit),
    })),
  };
}

function nonNegativeMeters(q: Quantity<"length"> | null | undefined): number | null {
  if (q === null || q === undefined) return null;
  const v = to(q, "m");
  return Number.isFinite(v) && v >= 0 ? v : null;
}

function boundEarthwork(
  existing: GradingSurface,
  proposed: GradingSurface,
  declared: UncertaintyDeclaration,
): UncertaintyReport {
  const uEx = nonNegativeMeters(declared.existing);
  const uPr = nonNegativeMeters(declared.proposed);
  const targetAreaM2 = declared.targetArea !== null && declared.targetArea !== undefined ? to(declared.targetArea, "m2") : null;
  const nominal = cutFillBetween(existing, proposed);
  const coveredAreaM2 = to(nominal.overlapArea, "m2");
  // Area-only check for these nested synthetic footprints; it does not verify arbitrary target polygon identity.
  const expectedAreaM2 = Math.max(
    targetAreaM2 ?? 0,
    to(nominal.existingArea, "m2"),
    to(nominal.proposedArea, "m2"),
  );
  const unknownAreaM2 = Math.max(0, expectedAreaM2 - coveredAreaM2);

  // The overlay integrates the entire overlap. An area alone cannot clip it to a smaller target.
  const outsideTarget = targetAreaM2 !== null && targetAreaM2 > 0 && coveredAreaM2 - targetAreaM2 > AREA_EPS_M2;
  if (uEx === null || uPr === null || targetAreaM2 === null || !Number.isFinite(targetAreaM2) || targetAreaM2 <= 0 || outsideTarget) {
    return {
      status: "Not assessed",
      method: "deterministic opposing surface shifts; not probabilistic",
      coveredAreaM2,
      unknownAreaM2,
      targetAreaM2,
      cutBankM3: null,
      fillBankM3: null,
      netBankM3: null,
      reason: outsideTarget
        ? "The overlap exceeds the target area. Clip the surfaces to the target before comparing them."
        : "Both surface uncertainties (>= 0) and a positive target area must be declared.",
    };
  }

  if (nominal.issues.length > 0 || unknownAreaM2 > AREA_EPS_M2) {
    return {
      status: "Withheld (incomplete coverage)",
      method: "deterministic opposing surface shifts; not probabilistic",
      coveredAreaM2,
      unknownAreaM2,
      targetAreaM2,
      cutBankM3: null,
      fillBankM3: null,
      netBankM3: null,
      reason: nominal.issues.length > 0
        ? nominal.issues.join(" ")
        : `Incomplete overlap: ${coveredAreaM2} m² covered, ${unknownAreaM2} m² unknown.`,
    };
  }

  // Evaluate all four independent sign combinations; opposing shifts give the extremes.
  const runs = [
    cutFillBetween(shiftSurface(existing, -uEx), shiftSurface(proposed, -uPr)),
    cutFillBetween(shiftSurface(existing, -uEx), shiftSurface(proposed, +uPr)),
    cutFillBetween(shiftSurface(existing, +uEx), shiftSurface(proposed, -uPr)),
    cutFillBetween(shiftSurface(existing, +uEx), shiftSurface(proposed, +uPr)),
  ];
  const interval = (pick: (r: typeof nominal) => Quantity<"volume">): Interval => {
    const vals = runs.map((r) => to(pick(r), "m3"));
    return { min: Math.min(...vals), nominal: to(pick(nominal), "m3"), max: Math.max(...vals) };
  };
  return {
    status: "Bounded",
    method: "deterministic opposing surface shifts; not probabilistic",
    coveredAreaM2,
    unknownAreaM2: 0,
    targetAreaM2,
    cutBankM3: interval((r) => r.cut),
    fillBankM3: interval((r) => r.fill),
    netBankM3: interval((r) => r.net),
    reason: "Deterministic bounds from independent surface-elevation shift extremes.",
  };
}

function expectInterval(actual: Interval | null, expected: Interval): void {
  expect(actual).not.toBeNull();
  expect(actual!.min).toBeCloseTo(expected.min, 6);
  expect(actual!.nominal).toBeCloseTo(expected.nominal, 6);
  expect(actual!.max).toBeCloseTo(expected.max, 6);
}

describe("#2401 earthwork quantity bounds under declared surface uncertainty", () => {
  const TARGET_100_M2 = qty("area", 100, "m2");
  const UNCERTAINTY_005_M = { existing: len(0.05), proposed: len(0.05), targetArea: TARGET_100_M2 };

  it("bounds a 100 m², 1 m nominal cut to 90–110 bank m³ and matches civil.surface_cut_fill", () => {
    const existing = squareTin("gs-existing", "existing", () => 10);
    const proposed = squareTin("gs-proposed", "proposed", () => 9);

    const model: ModelState = {
      modelId: "synthetic-earthwork-2401",
      revision: 0 as ModelState["revision"],
      elements: {
        "gs-existing": gradingSurfaceRecord(asElementId("gs-existing"), existing),
        "gs-proposed": gradingSurfaceRecord(asElementId("gs-proposed"), proposed),
      },
      connections: [],
      settings: DEFAULT_SETTINGS,
    };
    const calc = runPackCalc(SET, { calc: "civil.surface_cut_fill", inputs: { existingId: "gs-existing", proposedId: "gs-proposed" }, model });
    if (!calc.ok) throw new Error(calc.reason);
    const calcCutM3 = calc.run.values.find((v) => v.key === "cut_m3")?.value;
    expect(calcCutM3).toBeCloseTo(100, 6);

    const report = boundEarthwork(existing, proposed, UNCERTAINTY_005_M);
    expect(report.status).toBe("Bounded");
    expect(report.coveredAreaM2).toBeCloseTo(100, 6);
    expect(report.unknownAreaM2).toBe(0);
    expectInterval(report.cutBankM3, { min: 90, nominal: 100, max: 110 });
    expectInterval(report.fillBankM3, { min: 0, nominal: 0, max: 0 });
    expectInterval(report.netBankM3, { min: -110, nominal: -100, max: -90 });

    // Equivalent mixed units (ft surface + mm uncertainty) yield the same metric bound.
    const mixed = boundEarthwork(
      squareTin("gs-existing-ft", "existing", () => 10, undefined, "ft"),
      proposed,
      { existing: len(50, "mm"), proposed: len(50, "mm"), targetArea: TARGET_100_M2 },
    );
    expectInterval(mixed.cutBankM3, { min: 90, nominal: 100, max: 110 });
  });

  it("keeps gross cut and fill bounds separate across a zero crossing rather than cancelling to net", () => {
    const existing = squareTin("gs-existing", "existing", () => 0);
    const proposed = squareTin("gs-proposed", "proposed", (x) => -0.5 + 0.1 * x);

    const report = boundEarthwork(existing, proposed, UNCERTAINTY_005_M);
    expect(report.status).toBe("Bounded");
    expectInterval(report.cutBankM3, { min: 8, nominal: 12.5, max: 18 });
    expectInterval(report.fillBankM3, { min: 8, nominal: 12.5, max: 18 });
    expectInterval(report.netBankM3, { min: -10, nominal: 0, max: 10 });
  });

  it("withholds the whole-area bound and reports covered vs unknown area when a triangle is removed", () => {
    const existing = squareTin("gs-existing", "existing", () => 10);
    // Drop the second triangle (half of the 100 m² square).
    const partial = squareTin("gs-proposed", "proposed", () => 9, [{ a: 0, b: 1, c: 2 }]);

    // Document existing seam behavior: cutFillBetween computes partial overlap without issuing a warning.
    const raw = cutFillBetween(existing, partial);
    expect(to(raw.overlapArea, "m2")).toBeCloseTo(50, 6);
    expect(to(raw.existingArea, "m2")).toBeCloseTo(100, 6);
    expect(to(raw.proposedArea, "m2")).toBeCloseTo(50, 6);
    expect(raw.issues).toEqual([]);

    const report = boundEarthwork(existing, partial, UNCERTAINTY_005_M);
    expect(report.status).toBe("Withheld (incomplete coverage)");
    expect(report.coveredAreaM2).toBeCloseTo(50, 6);
    expect(report.unknownAreaM2).toBeCloseTo(50, 6);
    expect(report.cutBankM3).toBeNull();
    expect(report.fillBankM3).toBeNull();
    expect(report.netBankM3).toBeNull();

    // Even when both surfaces share the same 50 m² triangle, the declared 100 m² target still withholds bounds.
    const bothPartial = boundEarthwork(
      squareTin("gs-existing", "existing", () => 10, [{ a: 0, b: 1, c: 2 }]),
      partial,
      UNCERTAINTY_005_M,
    );
    expect(bothPartial).toMatchObject({
      status: "Withheld (incomplete coverage)",
      cutBankM3: null,
      fillBankM3: null,
      netBankM3: null,
    });
    expect(bothPartial.coveredAreaM2).toBeCloseTo(50, 6);
    expect(bothPartial.unknownAreaM2).toBeCloseTo(50, 6);

    // Non-empty cutFillBetween issues withhold independently of missing area.
    const withDegenerateFace = squareTin("gs-proposed", "proposed", () => 9, [
      { a: 0, b: 1, c: 2 },
      { a: 0, b: 2, c: 3 },
      { a: 0, b: 0, c: 1 },
    ]);
    expect(boundEarthwork(existing, withDegenerateFace, UNCERTAINTY_005_M)).toMatchObject({
      status: "Withheld (incomplete coverage)",
      coveredAreaM2: 100,
      unknownAreaM2: 0,
      cutBankM3: null,
      fillBankM3: null,
      netBankM3: null,
    });
  });

  it("refuses to report the full 100 m² overlay as a bound for a 50 m² target", () => {
    const existing = squareTin("gs-existing", "existing", () => 10);
    const proposed = squareTin("gs-proposed", "proposed", () => 9);
    const report = boundEarthwork(existing, proposed, { ...UNCERTAINTY_005_M, targetArea: qty("area", 50, "m2") });
    expect(report).toMatchObject({
      status: "Not assessed",
      coveredAreaM2: 100,
      targetAreaM2: 50,
      cutBankM3: null,
      fillBankM3: null,
      netBankM3: null,
    });
  });

  it("reduces to the nominal cutFillBetween calculation at zero uncertainty", () => {
    const existing = squareTin("gs-existing", "existing", () => 0);
    const proposed = squareTin("gs-proposed", "proposed", (x) => -0.5 + 0.1 * x);
    const nominal = cutFillBetween(existing, proposed);

    const report = boundEarthwork(existing, proposed, { existing: len(0), proposed: len(0), targetArea: TARGET_100_M2 });
    expect(report.status).toBe("Bounded");
    expect(report.cutBankM3).toEqual({ min: to(nominal.cut, "m3"), nominal: to(nominal.cut, "m3"), max: to(nominal.cut, "m3") });
    expect(report.fillBankM3).toEqual({ min: to(nominal.fill, "m3"), nominal: to(nominal.fill, "m3"), max: to(nominal.fill, "m3") });
    expect(report.netBankM3).toEqual({ min: to(nominal.net, "m3"), nominal: to(nominal.net, "m3"), max: to(nominal.net, "m3") });
  });

  it("returns Not assessed when uncertainty or target area is absent, zero, or negative", () => {
    const existing = squareTin("gs-existing", "existing", () => 10);
    const proposed = squareTin("gs-proposed", "proposed", () => 9);

    const invalidCases: readonly UncertaintyDeclaration[] = [
      { existing: null, proposed: len(0.05), targetArea: TARGET_100_M2 },
      { existing: len(-0.05), proposed: len(0.05), targetArea: TARGET_100_M2 },
      { existing: len(0.05), proposed: null, targetArea: TARGET_100_M2 },
      { existing: len(0.05), proposed: len(-0.05), targetArea: TARGET_100_M2 },
      { existing: len(0.05), proposed: len(0.05) },
      { existing: len(0.05), proposed: len(0.05), targetArea: null },
      { existing: len(0.05), proposed: len(0.05), targetArea: qty("area", 0, "m2") },
      { existing: len(0.05), proposed: len(0.05), targetArea: qty("area", -10, "m2") },
    ];
    for (const declared of invalidCases) {
      expect(boundEarthwork(existing, proposed, declared)).toMatchObject({
        status: "Not assessed",
        cutBankM3: null,
        fillBankM3: null,
        netBankM3: null,
      });
    }
  });
});
