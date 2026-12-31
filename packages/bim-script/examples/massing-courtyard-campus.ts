/**
 * Courtyard and multi-building massing options on Showcase Lot M-1 (#2290):
 * 1) A courtyard block: one solid retail podium storey (160 x 80 ft = 12,800 sf)
 *    under three residential storeys with a 60 x 30 ft open central courtyard
 *    cutout (11,000 sf net per floor, 45,800 sf gross; roof carries the cutout).
 * 2) A two-building option staged into a single option group: West Building
 *    (75 x 70 ft, 1 retail + 3 residential storeys) and East Building
 *    (70 x 70 ft, 4 residential storeys), each tagged with development.building
 *    so cost.proForma (columns: "building") breaks area and cost down per wing
 *    while civil.massingFit checks the combined lot coverage, FAR, height and
 *    setbacks against Lot M-1.
 *
 * The zoning figures and pro forma assumptions are PLACEHOLDERS for illustration
 * only. Replace every figure with your own.
 *
 * Run: npm run example -- massing-courtyard-campus --showcase
 */
import { building, civil, cost, defineScript, units, type MassingEnvelopeSpec, type ProFormaInput } from "@permitzip/bim-script";

const ft = units.ft;
/** Lot M-1 sits far from the Showcase campus: a point given in feet from the lot's south-west corner. */
const lot = (x: number, y: number) => ({ x: units.mm(1_400_000 + x * 304.8), y: units.mm(-1_000_000 + y * 304.8) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [lot(x0, y0), lot(x1, y0), lot(x1, y1), lot(x0, y1)];
const table = "Synthetic zoning table for the Showcase massing lot (made-up figures)";
const controls = {
  maxHeight: { value: ft(75), source: table + ", maximum height", verified: true },
  maxFar: { fromParcel: true, verified: true },
  maxCoveragePct: { value: 60, source: table + ", maximum lot coverage", verified: true },
} as const;
const envelope: MassingEnvelopeSpec = { parcel: "massing-lot", controls };
const sf = (m: Parameters<typeof units.in_>[0] | null) => (m === null ? null : Math.round(units.in_(m, "ft2")));
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });

// PLACEHOLDER assumptions, for illustration only. Replace every figure with your own.
const proFormaAssumptions: Omit<ProFormaInput, "groups"> = {
  currency: "USD",
  columns: "none",
  capRate: 0.055,
  vacancy: 0.05,
  opex: { shareOfIncome: 0.35 },
  softCostShare: 0.25,
  uses: {
    retail: { label: "Retail", hardCost: { amount: usd(210), per: "ft2" }, rent: { amount: usd(38), per: "ft2", period: "year" } },
    residential: { label: "Residential", hardCost: { amount: usd(185), per: "ft2" }, rent: { amount: usd(36), per: "ft2", period: "year" } },
  },
};

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Stack a courtyard option and a two-building campus option on Lot M-1, check both against the zoning envelope, and compare them." },
  run(ctx) {
    ctx.label("Massing options: courtyard block and two-building campus on Lot M-1");

    // 1. Courtyard over a solid podium: podium covers the full rectangle; residential ring and roof cut out the courtyard.
    const courtyard = building.stackFloors(ctx, {
      outline: rect(20, 18, 180, 98),
      level: "Level 1",
      group: "massing-example-courtyard",
      groupName: "Example: courtyard over podium",
      visibility: "hide",
      bands: [
        { storeys: 1, use: "retail", floorToFloor: ft(15) },
        { storeys: 3, use: "residential", floorToFloor: ft(11), holes: [rect(70, 43, 130, 73)] },
      ],
      target: units.of("area", 40_000, "ft2"),
      envelope,
    });

    // 2. Multi-building option: two separate buildings staged into one option group, each tagged with development.building.
    const campus = building.stackFloors(ctx, {
      level: "Level 1",
      group: "massing-example-campus",
      groupName: "Example: two-building campus",
      visibility: "hide",
      buildings: [
        {
          name: "West Building",
          outline: rect(15, 20, 90, 90),
          bands: [
            { storeys: 1, use: "retail", floorToFloor: ft(15) },
            { storeys: 3, use: "residential", floorToFloor: ft(11) },
          ],
        },
        {
          name: "East Building",
          outline: rect(115, 20, 185, 90),
          bands: [
            { storeys: 4, use: "residential", floorToFloor: ft(11) },
          ],
        },
      ],
      target: units.of("area", 40_000, "ft2"),
      envelope,
    });

    const comparison = civil.compareMassing(ctx, "massing-lot", {
      options: [courtyard.group, campus.group],
      controls,
      target: units.of("area", 40_000, "ft2"),
      proForma: proFormaAssumptions,
    });

    const byBuilding = cost.proForma(ctx, {
      ...proFormaAssumptions,
      columns: "building",
      groups: [campus.group],
      ignore: ["struct.roof_ordinary"],
    });

    ctx.report("Courtyard and two-building massing options", {
      courtyard: {
        storeys: courtyard.storeys,
        heightFt: Math.round(units.in_(courtyard.height, "ft")),
        grossSf: sf(courtyard.grossArea),
        footprintSf: sf(courtyard.fit?.footprint ?? null),
        bandNetSf: courtyard.bands.map((b) => ({ use: b.use, storeys: b.storeys, floorSf: sf(b.floorArea), holes: b.holeCount })),
        envelope: courtyard.envelope,
      },
      campus: {
        storeys: campus.storeys,
        heightFt: Math.round(units.in_(campus.height, "ft")),
        grossSf: sf(campus.grossArea),
        footprintSf: sf(campus.fit?.footprint ?? null),
        buildings: campus.buildings.map((b) => ({ name: b.name, storeys: b.storeys, grossSf: sf(b.grossArea), roofId: b.roofId })),
        envelope: campus.envelope,
      },
      comparison: comparison.rows.map((r) => ({
        option: r.label,
        grossSf: sf(r.grossArea),
        coveragePct: r.coveragePct === null ? null : Math.round(r.coveragePct * 10) / 10,
        envelope: r.envelope,
        hardCostUsd: r.cost ? Math.round(r.cost.hardCost.minor / 100) : null,
      })),
      campusProFormaByBuilding: byBuilding.columns.map((c) => ({
        building: c.label,
        gsfSf: sf(c.gsf),
        hardCostUsd: Math.round(c.hardCost.minor / 100),
      })),
    });
  },
});
