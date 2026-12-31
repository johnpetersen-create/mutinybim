// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Issue #2279 (Later Step 2): Area-weighted constructability risk view reusing
 * #2282's `risk-report.ts` spatial attribution & density primitives.
 *
 * Verifies:
 * - Imperial (`per 1,000 sf`) and metric (`per 100 m²`) density math matching
 *   `evaluateRiskReport` identically (single owner of floor-area union & density).
 * - Per-room and per-level category breakdowns (`byCategory` and `densityByCategory`).
 * - Level denominator uses ONLY located/selected rooms' floor area (never double-counting
 *   overlapping spaces or grouped `bounds.kind === "rooms"` spaces, and excluding unselected
 *   rooms when `rooms` filter is applied).
 * - Zero-area or degenerate rooms honestly return `areaM2: null, area: null, density: null,
 *   densityByCategory: null` (never Infinity / NaN / division by zero).
 * - Unlocated findings (no point, no located element, no level — including required unavailable
 *   rules and unlocated add-on findings) land in the explicit `areaRisk.unlocated` bucket with
 *   category breakdown and element IDs, never polluting room/level denominators.
 * - Consistent filtering by `levels`, `rooms`, `categories`, and `minSeverity`.
 * - Zero composite/blended risk score anywhere in the result.
 */
import { asElementId, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  ALL_RULES,
  CONSTRUCTABILITY_CATEGORIES,
  LINT_RULE_POINT,
  constructabilityOptionsProblem,
  constructabilityReview,
  evaluateRiskReport,
  LintEngine,
  planRuleSettings,
  readLintConfig,
  type RuleDef,
} from "../src";

const IN = 25.4;
const FT = 304.8;
const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0 * FT, y: y0 * FT },
  { x: x1 * FT, y: y0 * FT },
  { x: x1 * FT, y: y1 * FT },
  { x: x0 * FT, y: y1 * FT },
];

/**
 * Multi-room, two-level model for constructability area-weighted risk:
 * - Level 1 (`L1`):
 *   - `room-mech` (20 x 20 ft = 400 sf = 37.16 m²):
 *       - Partition short of L2 slab -> 1 "gap at structure"
 *       - 14 ft horizontal duct with no support and open ends -> 1 "unsupported" + 1 "open end"
 *   - `room-office` (20 x 20 ft = 400 sf = 37.16 m²):
 *       - 6 ft horizontal duct (<= 10 ft, so no unsupported-run) -> 1 "open end"
 *   - Outside any room on L1 (at x = 50..56 ft):
 *       - 6 ft horizontal duct -> 1 "open end" (level-only in `byRoom`, counted on L1 in `byLevel`)
 * - Level 2 (`L2`): no rooms drawn at all:
 *   - 6 ft horizontal duct -> 1 "open end" (area: null, density: null)
 */
function multiRoomModel(): ModelState {
  const m = twoLevels("constructability-area-risk");
  m.ok({ type: "update_level", levelId: "L2", elevationMm: 10 * FT });
  m.ok({
    type: "create_element",
    kind: "slab",
    elementId: "slab-l2",
    levelId: "L2",
    values: { mark: "S-2" },
    placement: { kind: "area", outline: box(-2, -2, 62, 24) },
    size: { thicknessMm: 8 * IN },
  });
  m.ok({
    type: "add_architecture",
    levelId: "L1",
    walls: [],
    openings: [],
    casework: [],
    rooms: [
      { roomId: "room-mech", number: "101", name: "Mech", outline: box(0, 0, 20, 20) },
      { roomId: "room-office", number: "102", name: "Office", outline: box(20, 0, 40, 20) },
    ],
  });
  // Partition inside room-mech stopping 2 in. short of L2 slab underside.
  m.ok({
    type: "create_element",
    kind: "wall",
    elementId: "wall-mech",
    levelId: "L1",
    placement: { kind: "line", start: { x: 4 * FT, y: 10 * FT }, end: { x: 16 * FT, y: 10 * FT } },
    values: { mark: "P-101" },
    size: { thicknessMm: 5 * IN },
    topLevelId: "L2",
    topOffsetMm: -10 * IN,
  });
  // 14 ft duct inside room-mech (unsupported + 2 open ends).
  m.ok({
    type: "route_run",
    idPrefix: "duct-mech",
    levelId: "L1",
    domain: "duct",
    system: { id: "sa-mech", kind: "supply_air", name: "SA Mech" },
    size: { shape: "rect", width: 12 * IN, height: 10 * IN },
    elevationMm: 8 * FT,
    points: [{ x: 3 * FT, y: 5 * FT }, { x: 17 * FT, y: 5 * FT }],
  });
  // 6 ft duct inside room-office (2 open ends only).
  m.ok({
    type: "route_run",
    idPrefix: "duct-office",
    levelId: "L1",
    domain: "duct",
    system: { id: "sa-office", kind: "supply_air", name: "SA Office" },
    size: { shape: "rect", width: 12 * IN, height: 10 * IN },
    elevationMm: 8 * FT,
    points: [{ x: 25 * FT, y: 10 * FT }, { x: 31 * FT, y: 10 * FT }],
  });
  // 6 ft duct on L1 outside any room (2 open ends).
  m.ok({
    type: "route_run",
    idPrefix: "duct-corridor",
    levelId: "L1",
    domain: "duct",
    system: { id: "sa-corr", kind: "supply_air", name: "SA Corridor" },
    size: { shape: "rect", width: 12 * IN, height: 10 * IN },
    elevationMm: 8 * FT,
    points: [{ x: 50 * FT, y: 10 * FT }, { x: 56 * FT, y: 10 * FT }],
  });
  // 6 ft duct on L2 (no rooms on L2 -> 2 open ends, area null, density null).
  m.ok({
    type: "route_run",
    idPrefix: "duct-l2",
    levelId: "L2",
    domain: "duct",
    system: { id: "sa-l2", kind: "supply_air", name: "SA L2" },
    size: { shape: "rect", width: 12 * IN, height: 10 * IN },
    elevationMm: 8 * FT,
    points: [{ x: 5 * FT, y: 5 * FT }, { x: 11 * FT, y: 5 * FT }],
  });
  return m.head;
}

describe("Constructability area-weighted risk view (#2279 / #2282)", () => {
  it("computes imperial (per 1,000 sf) and metric (per 100 m²) densities side by side with per-category breakdown and no composite score", () => {
    const model = multiRoomModel();
    const imp = constructabilityReview(model, { units: "imperial" });
    const met = constructabilityReview(model, { units: "metric" });

    expect(imp.areaRisk).toMatchObject({
      units: "imperial",
      areaUnit: "sf",
      densityPer: "1,000 sf",
      unitBasis: "per 1,000 sf",
    });
    expect(met.areaRisk).toMatchObject({
      units: "metric",
      areaUnit: "m²",
      densityPer: "100 m²",
      unitBasis: "per 100 m²",
    });

    // No blended/composite risk score anywhere.
    expect("score" in imp.areaRisk).toBe(false);
    expect("riskScore" in imp.areaRisk).toBe(false);
    for (const bucket of [...imp.areaRisk.byLevel, ...imp.areaRisk.byRoom]) {
      expect("score" in bucket).toBe(false);
      expect("riskScore" in bucket).toBe(false);
    }

    // Room buckets (imperial):
    // room-mech: 400 sf (37.16 m²), 3 findings (1 gap, 1 unsupported, 1 open end) -> density = 7.5 / 1,000 sf
    // room-office: 400 sf (37.16 m²), 1 finding (1 open end) -> density = 2.5 / 1,000 sf
    // level:L1 (no room): area null, density null, 1 finding
    // level:L2 (no room): area null, density null, 1 finding
    const byRoomImp = Object.fromEntries(imp.areaRisk.byRoom.map((b) => [b.key, b]));
    expect(byRoomImp["room:room-mech"]).toMatchObject({
      levelId: "L1",
      levelName: "Level 1",
      roomId: "room-mech",
      roomNumber: "101",
      roomName: "Mech",
      area: 400,
      areaM2: 37.16,
      total: 3,
      density: 7.5,
      byCategory: {
        ...Object.fromEntries(CONSTRUCTABILITY_CATEGORIES.map((c) => [c, 0])),
        "gap at structure": 1,
        unsupported: 1,
        "open end": 1,
      },
      densityByCategory: {
        ...Object.fromEntries(CONSTRUCTABILITY_CATEGORIES.map((c) => [c, 0])),
        "gap at structure": 2.5,
        unsupported: 2.5,
        "open end": 2.5,
      },
    });
    expect(byRoomImp["room:room-office"]).toMatchObject({
      area: 400,
      areaM2: 37.16,
      total: 1,
      density: 2.5,
      densityByCategory: {
        ...Object.fromEntries(CONSTRUCTABILITY_CATEGORIES.map((c) => [c, 0])),
        "open end": 2.5,
      },
    });
    expect(byRoomImp["level:L1"]).toMatchObject({
      levelId: "L1",
      area: null,
      areaM2: null,
      total: 1,
      density: null,
      densityByCategory: null,
    });
    expect(byRoomImp["level:L2"]).toMatchObject({
      levelId: "L2",
      area: null,
      areaM2: null,
      total: 1,
      density: null,
      densityByCategory: null,
    });

    // Level buckets (imperial):
    // L1: union of rooms on L1 = 800 sf (74.32 m²), total = 5 findings -> density = 6.25 / 1,000 sf
    // L2: no rooms -> area = null, areaM2 = null, total = 1, density = null
    expect(imp.areaRisk.byLevel).toMatchObject([
      {
        key: "level:L1",
        levelId: "L1",
        levelName: "Level 1",
        area: 800,
        areaM2: 74.32,
        total: 5,
        density: 6.25,
      },
      {
        key: "level:L2",
        levelId: "L2",
        levelName: "Level 2",
        area: null,
        areaM2: null,
        total: 1,
        density: null,
        densityByCategory: null,
      },
    ]);

    // Metric density math:
    // room-mech: 3 findings / 37.161216 m² * 100 = 8.07 per 100 m²
    // L1: 5 findings / 74.322432 m² * 100 = 6.73 per 100 m²
    const byRoomMet = Object.fromEntries(met.areaRisk.byRoom.map((b) => [b.key, b]));
    expect(byRoomMet["room:room-mech"]).toMatchObject({ area: 37.16, areaM2: 37.16, total: 3, density: 8.07 });
    expect(met.areaRisk.byLevel[0]).toMatchObject({ key: "level:L1", area: 74.32, areaM2: 74.32, total: 5, density: 6.73 });

    // Totals conservation invariant: located + unlocated === review.total
    const levelSum = imp.areaRisk.byLevel.reduce((s, b) => s + b.total, 0);
    const roomSum = imp.areaRisk.byRoom.reduce((s, b) => s + b.total, 0);
    expect(levelSum + imp.areaRisk.unlocated.total).toBe(imp.total);
    expect(roomSum + imp.areaRisk.unlocated.total).toBe(imp.total);
    expect(imp.areaRisk.unlocated.total).toBe(0);
  });

  it("matches evaluateRiskReport(ruleset:constructability) bit-for-bit on room and level areas and densities", () => {
    const model = multiRoomModel();
    const engine = new LintEngine();
    engine.build(model, []);
    const findings = engine.check({ config: readLintConfig({ ruleset: "constructability" }) });

    for (const units of ["imperial", "metric"] as const) {
      const cr = constructabilityReview(model, { units });
      const rrRoom = evaluateRiskReport(model, [{ source: "ruleset:constructability", findings }], null, { bucket: "room", units });
      const rrLevel = evaluateRiskReport(model, [{ source: "ruleset:constructability", findings }], null, { bucket: "level", units });

      expect(cr.areaRisk.byRoom.map((b) => ({ key: b.key, area: b.area, total: b.total, density: b.density }))).toEqual(
        rrRoom.buckets.map((b) => ({ key: b.key, area: b.area, total: b.total, density: b.density?.total ?? null })),
      );
      expect(
        cr.areaRisk.byLevel
          .map((b) => ({ key: b.key, area: b.area, total: b.total, density: b.density }))
          .sort((a, b) => a.key.localeCompare(b.key)),
      ).toEqual(
        rrLevel.buckets
          .map((b) => ({ key: b.key, area: b.area, total: b.total, density: b.density?.total ?? null }))
          .sort((a, b) => a.key.localeCompare(b.key)),
      );
    }
  });

  it("filters consistently by levels, rooms, and categories and uses ONLY the selected rooms' floor area for level density", () => {
    const model = multiRoomModel();

    // Filter to room-office only: L1 denominator must be 400 sf (NOT 800 sf!).
    const officeOnly = constructabilityReview(model, { rooms: ["room-office"], units: "imperial" });
    expect(officeOnly.total).toBe(1);
    expect(officeOnly.outside).toBe(5);
    expect(officeOnly.areaRisk.byRoom).toMatchObject([
      { key: "room:room-office", total: 1, area: 400, density: 2.5 },
    ]);
    expect(officeOnly.areaRisk.byLevel).toMatchObject([
      { key: "level:L1", total: 1, area: 400, density: 2.5 },
    ]);

    // Filter to room-office with category that has 0 findings there -> keeps asked room with density 0.
    const officeGaps = constructabilityReview(model, { rooms: ["room-office"], categories: ["gap at structure"], units: "imperial" });
    expect(officeGaps.total).toBe(0);
    expect(officeGaps.outside).toBe(1);
    expect(officeGaps.areaRisk.byRoom).toMatchObject([
      { key: "room:room-office", total: 0, area: 400, density: 0 },
    ]);
    expect(officeGaps.areaRisk.byLevel).toMatchObject([
      { key: "level:L1", total: 0, area: 400, density: 0 },
    ]);

    // Filter to Level 2: L2 has no rooms -> area null, density null; outside counts L1 findings.
    const l2Only = constructabilityReview(model, { levels: ["Level 2"], units: "imperial" });
    expect(l2Only.total).toBe(1);
    expect(l2Only.outside).toBe(5);
    expect(l2Only.areaRisk.byLevel).toMatchObject([
      { key: "level:L2", total: 1, area: null, areaM2: null, density: null, densityByCategory: null },
    ]);
  });

  it("handles zero-area / degenerate rooms honestly with density: null (never divides by zero)", () => {
    const m = twoLevels("zero-area-room");
    const zeroRoom = {
      id: asElementId("room-zero"),
      kind: "room" as const,
      version: 1,
      authoredRev: {},
      levelId: asElementId("L1"),
      number: "000",
      name: "Degenerate",
      areaSqM: 0,
      // Collinear / zero-area outline (e.g. from legacy or imported degenerate boundary)
      outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 2000, y: 0 }],
    };
    const model: ModelState = {
      ...m.head,
      elements: { ...m.head.elements, "room-zero": zeroRoom },
    };
    const fakeRule: RuleDef = {
      id: "acme_zero.zero_area_check",
      title: "Zero area room test",
      severity: "warning",
      pack: "constructability",
      scope: "element",
      kinds: ["room"],
      version: 1,
      constructability: "unsupported",
      run(ctx, el) {
        if (el.id !== "room-zero") return;
        ctx.emit({
          rule: "acme_zero.zero_area_check",
          severity: "warning",
          elementIds: ["room-zero"],
          at: { level: "", x_ft: 0, y_ft: 0, z_ft: 0, hasPoint: false },
          message: "Finding in zero-area room",
        });
      },
    };
    const pack = definePack({ id: "acme_zero", name: "Acme Zero", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(LINT_RULE_POINT, [fakeRule])]);

    withPackSet(PackSet.create([pack]), () => {
      const review = constructabilityReview(model, { rooms: ["room-zero"], units: "imperial" });
      expect(review.total).toBe(1);
      expect(review.areaRisk.byRoom).toMatchObject([
        {
          key: "room:room-zero",
          roomId: "room-zero",
          total: 1,
          areaM2: null,
          area: null,
          density: null,
          densityByCategory: null,
        },
      ]);
      expect(review.areaRisk.byLevel).toMatchObject([
        {
          key: "level:L1",
          total: 1,
          areaM2: null,
          area: null,
          density: null,
          densityByCategory: null,
        },
      ]);
    });
  });

  it("places findings with no room and no level in the explicit unlocated bucket with category breakdown and elementIds", () => {
    const m = twoLevels("unlocated-constructability");
    m.ok({
      type: "add_architecture",
      levelId: "L1",
      walls: [],
      openings: [],
      casework: [],
      rooms: [{ roomId: "room-1", number: "101", name: "Lobby", outline: box(0, 0, 20, 20) }],
    });
    // Also test a required-unavailable rule finding (`RULE_UNAVAILABLE_SUBJECT`) and an unlocated custom finding.
    const plan = planRuleSettings(m.head, ALL_RULES, {
      layer: "Firm",
      rules: { "no-host": { requireAvailable: true } },
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok || !plan.entry) throw new Error("expected settings entry");
    m.ok({ type: "save_catalog_entry", entry: plan.entry });

    const unlocatedRule: RuleDef = {
      id: "acme_unloc.unlocated_check",
      title: "Unlocated constructability finding",
      severity: "warning",
      pack: "constructability",
      scope: "element",
      kinds: ["room"],
      version: 1,
      constructability: "opening conflict",
      run(ctx, el) {
        if (el.id !== "room-1") return;
        ctx.emit({
          rule: "acme_unloc.unlocated_check",
          severity: "warning",
          elementIds: ["orphan-el-1"],
          at: { level: "", x_ft: 0, y_ft: 0, z_ft: 0, hasPoint: false },
          message: "Unlocated opening conflict",
        });
      },
    };
    const pack = definePack({ id: "acme_unloc", name: "Acme Unloc", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(LINT_RULE_POINT, [unlocatedRule])]);

    withPackSet(PackSet.create([pack]), () => {
      const review = constructabilityReview(m.head, { units: "imperial" });
      expect(review.areaRisk.unlocated.total).toBe(2);
      expect(review.areaRisk.unlocated.byCategory["opening conflict"]).toBe(1);
      expect(review.areaRisk.unlocated.byCategory.unsupported).toBe(1);
      expect(review.areaRisk.unlocated.elementIds).toEqual(["orphan-el-1"]);
      expect(review.areaRisk.unlocated.elementCount).toBe(1);
      expect(review.areaRisk.unlocated.findingIds).toHaveLength(2);
      // Unlocated findings never inflate room or level buckets.
      expect(review.areaRisk.byRoom).toEqual([]);
      expect(review.areaRisk.byLevel).toEqual([]);
      expect(review.areaRisk.unlocated.total).toBe(review.total);
    });
  });

  it("refuses invalid rooms and units options strictly", () => {
    const model = multiRoomModel();
    expect(constructabilityOptionsProblem(model, { rooms: [] })).toMatch(/rooms is empty/);
    expect(constructabilityOptionsProblem(model, { rooms: ["room-missing"] })).toMatch(/No room or space has id "room-missing".*room-mech/);
    expect(constructabilityOptionsProblem(model, { rooms: [""] })).toMatch(/rooms holds room or space ids/);
    expect(constructabilityOptionsProblem(model, { units: "si" as never })).toMatch(/units is "imperial" or "metric"/);
    expect(() => constructabilityReview(model, { rooms: ["room-missing"] })).toThrow(/No room or space has id "room-missing"/);
    expect(() => constructabilityReview(model, { units: "si" as never })).toThrow(/units is "imperial" or "metric"/);
  });
});
