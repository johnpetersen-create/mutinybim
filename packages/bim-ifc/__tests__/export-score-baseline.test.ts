/**
 * @jest-environment node
 *
 * Clean Export P0 Showcase ratchet: runs `scoreIfcExport` on the full Showcase
 * model and holds export-side fault counts at or below the 737b7925 baseline,
 * while proving zero round-trip drops and preserving every kind that already
 * round-trips cleanly. Counts may only improve.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { scoreIfcExport } from "../src";

const PROJECT = { id: "8e4b2d17-3c6a-4f95-b0d1-5a7e9c2f4b31", name: "Showcase Clean Export Baseline" };
const TIME_STAMP = "2026-12-10T00:00:00Z";

/**
 * Baseline ceilings measured at upstream main 737b7925. Ratchet: may only go down.
 * When P1–P5 merge, lower the corresponding caps to 0 so regressions fail immediately
 * (P1: bodilessSilent -> 13, IfcSpatialZone -> 0; P2: brokenCircuits -> 0;
 * P3: IfcGeographicElement -> 0, unplaced -> 0; P4: boxedSteel -> 0;
 * P5: IfcSlab -> 0, IfcStairFlight -> 0).
 */
const MAX_BASELINE = {
  bodilessSilent: 35,
  bodilessWarned: 12,
  unplaced: 8,
  boxedSteel: 120,
  brokenCircuits: 3,
} as const;

/** Per-entity silent bodiless ceilings at 737b7925: no entity may regress or appear unbudgeted. */
const MAX_BODILESS_SILENT_BY_ENTITY: Readonly<Record<string, number>> = {
  IfcSpatialZone: 25,
  IfcGeographicElement: 8,
  IfcSlab: 0,
  IfcStairFlight: 2,
};

/** Superset floor: all 16 kinds that round-trip on Showcase must never regress. */
const MIN_ROUND_TRIP: Readonly<Record<string, number>> = {
  level: 4,
  wall: 68,
  opening: 31,
  beam: 72,
  column: 48,
  component: 39,
  ceiling: 3,
  room: 2,
  slab: 24,
  // Every Showcase roof, the P-001 detail's included (#1112), comes back from its ROOF slab part.
  "architecture.roof": 4,
  mep_system: 18,
  part: 351,
  part_type: 74,
  run_segment: 219,
  run_fitting: 194,
  service_link: 16,
};

describe("Clean Export P0: Showcase IFC export score ratchet", () => {
  let score: ReturnType<typeof scoreIfcExport>;

  beforeAll(() => {
    const model = createShowcaseDemoModel("showcase");
    score = scoreIfcExport(model, { project: PROJECT, timeStamp: TIME_STAMP });
  });

  it("holds every export-side fault ceiling at or below the 737b7925 baseline", () => {
    expect(score.counts.bodilessSilent).toBeLessThanOrEqual(MAX_BASELINE.bodilessSilent);
    for (const [entity, count] of Object.entries(score.bodilessSilentByEntity)) {
      expect(count).toBeLessThanOrEqual(MAX_BODILESS_SILENT_BY_ENTITY[entity] ?? 0);
    }
    expect(score.counts.bodilessWarned).toBeLessThanOrEqual(MAX_BASELINE.bodilessWarned);
    expect(score.counts.unplaced).toBeLessThanOrEqual(MAX_BASELINE.unplaced);
    expect(score.counts.boxedSteel).toBeLessThanOrEqual(MAX_BASELINE.boxedSteel);
    expect(score.counts.brokenCircuits).toBeLessThanOrEqual(MAX_BASELINE.brokenCircuits);
  });

  it("lands with zero dropped records and never regresses any round-tripped kind", () => {
    expect(score.counts.dropped).toBe(0);
    expect(score.counts.converted).toBeGreaterThanOrEqual(1069);
    for (const [kind, floor] of Object.entries(MIN_ROUND_TRIP)) {
      expect(score.byKind[kind]?.roundTrip ?? 0).toBeGreaterThanOrEqual(floor);
    }
  });
});
