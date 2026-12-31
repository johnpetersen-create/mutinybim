// SPDX-License-Identifier: Apache-2.0
/**
 * Compare two layout parameter sets side by side — standard vs generous workstation spacing — and compare
 * two specification options on the same model revision with `checks.compareOptions` and
 * `documents.measureDesignOption`, reporting each metric separately with no blended score.
 *
 * 1. Builds a conditioned 10 m by 7 m studio room (`ST-1`) with exterior walls, roof, three windows, an
 *    inswing door `D-1`, and a structural column `C-1`.
 * 2. Reads `building.roomConstraints` once and evaluates two layout parameter sets (`standard` vs
 *    `generous` aisle width, wall setback, chair zone and obstruction clearance) against the same
 *    room constraints without inventing a composite score.
 * 3. Places the chosen parameter set (`parameters.layout`, default `"standard"`) and runs post-layout
 *    verification (`building.pathOfTravel`, `building.roomConstraints`, `checks.doorClearance`,
 *    `checks.clashes`).
 * 4. Calls `documents.measureDesignOption` to check the studio against a typed space-program area brief,
 *    and calls `checks.compareOptions` to compare baseline double glazing against two `ScenarioOverlay`
 *    alternatives (triple glazing and unpriced specialty glazing) on energy, quantities and first cost
 *    from one model revision — ranked per metric with explicit `notCompared` reasons and no blended score.
 *
 * A layout comparison and check, not a code determination or cost guarantee.
 * Run it: `npm run example -- assistant-layout-compare`, or paste it to an assistant connected to MutinyBIM.
 */
import {
  building, checks, defineScript, documents, units,
  type CostSourceDef, type DesignOptionBrief, type PlanPoint, type ScenarioOverlay,
} from "@permitzip/bim-script";

const mm = units.mm;
// Clear of anything else in the model.
const X = 700_000;
const Y = 300_000;
const at = (x: number, y: number) => ({ x: mm(X + x), y: mm(Y + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const local = (p: PlanPoint) => ({ x: units.in_(p.x, "mm") - X, y: units.in_(p.y, "mm") - Y });

type Box = { x0: number; y0: number; x1: number; y1: number };
const boxOf = (outline: readonly PlanPoint[], grow = 0): Box => {
  const pts = outline.map(local);
  return {
    x0: Math.min(...pts.map((p) => p.x)) - grow, y0: Math.min(...pts.map((p) => p.y)) - grow,
    x1: Math.max(...pts.map((p) => p.x)) + grow, y1: Math.max(...pts.map((p) => p.y)) + grow,
  };
};
const meets = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

interface LayoutParameterSet {
  readonly id: "standard" | "generous";
  readonly label: string;
  readonly deskWidthMm: number;
  readonly deskDepthMm: number;
  readonly deskGapMm: number;
  readonly chairZoneMm: number;
  readonly aisleMm: number;
  readonly fromWallMm: number;
  readonly offObstructionsMm: number;
}

const LAYOUT_SETS: readonly LayoutParameterSet[] = [
  {
    id: "standard", label: "Standard workstation spacing",
    deskWidthMm: 1500, deskDepthMm: 750, deskGapMm: 100, chairZoneMm: 750,
    aisleMm: 1050, fromWallMm: 800, offObstructionsMm: 350,
  },
  {
    id: "generous", label: "Generous circulation spacing",
    deskWidthMm: 1500, deskDepthMm: 750, deskGapMm: 250, chairZoneMm: 950,
    aisleMm: 1400, fromWallMm: 1050, offObstructionsMm: 600,
  },
];

interface PlannedSeat {
  readonly label: string;
  readonly deskCenter: PlanPoint;
  readonly seatPoint: PlanPoint;
}

function planDesks(
  outline: readonly PlanPoint[],
  obstructions: readonly (readonly PlanPoint[])[],
  keepOut: readonly (readonly PlanPoint[])[],
  set: LayoutParameterSet,
): PlannedSeat[] {
  const blocked = [
    ...obstructions.map((o) => boxOf(o, set.offObstructionsMm)),
    ...keepOut.map((k) => boxOf(k)),
  ];
  const inside = boxOf(outline, -set.fromWallMm);
  const stationDepth = set.deskDepthMm + set.chairZoneMm;
  const seats: PlannedSeat[] = [];
  for (let y0 = inside.y0; y0 + stationDepth <= inside.y1; y0 += stationDepth + set.aisleMm) {
    for (let x0 = inside.x0; x0 + set.deskWidthMm <= inside.x1; x0 += set.deskWidthMm + set.deskGapMm) {
      const spot: Box = { x0, y0, x1: x0 + set.deskWidthMm, y1: y0 + stationDepth };
      if (blocked.some((b) => meets(spot, b))) continue;
      seats.push({
        label: `Desk ${seats.length + 1}`,
        deskCenter: at(x0 + set.deskWidthMm / 2, y0 + set.chairZoneMm + set.deskDepthMm / 2),
        seatPoint: at(x0 + set.deskWidthMm / 2, y0 + set.chairZoneMm / 2),
      });
    }
  }
  return seats;
}

const DOUBLE = "alc-window-double";
const TRIPLE = "alc-window-triple";
const SPECIAL = "alc-window-special";

/** Made-up script-local unit rates (never stored). Intentionally omits SPECIAL so cost reports "not compared". */
const priceBook: CostSourceDef = {
  id: "alc-estimate",
  party: { kind: "owner", id: "owner-1", label: "Owner" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility: { kind: "party_only" },
  rates: () =>
    ([[DOUBLE, 85_000], [TRIPLE, 125_000]] as const).map(([typeId, minor]) => ({
      typeId,
      unitRate: { minor, currency: "USD" },
      measure: "qto.count",
      per: "ea",
      provenance: { ownedBy: { party: "owner-1" }, source: "alc-estimate", date: "2026-12-01" },
    })),
};

const envelopeOptions: readonly ScenarioOverlay[] = [
  { scenario: { id: "triple", label: "Triple glazing package", kind: "alternative" }, selectors: [{ where: { typeId: DOUBLE }, typeId: TRIPLE }] },
  { scenario: { id: "special", label: "Unpriced specialty glazing", kind: "alternative" }, selectors: [{ where: { typeId: DOUBLE }, typeId: SPECIAL }] },
];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    layout: {
      type: "choice",
      label: "Layout parameter set to place",
      choices: [
        { value: "standard", label: "Standard workstation spacing" },
        { value: "generous", label: "Generous circulation spacing" },
      ],
      default: "standard",
    },
  },
  run(ctx, values) {
    const chosenId = values.layout === "generous" ? "generous" : "standard";
    const chosen = LAYOUT_SETS.find((s) => s.id === chosenId)!;
    ctx.label(`Compare layout parameter sets side by side (placing ${chosen.id})`);
    ctx.note({
      publicNote: `Evaluate standard vs generous layout parameter sets against room constraints, place ${chosen.id}, verify routes and clearances, and compare design options per metric with checks.compareOptions (no blended score).`,
    });

    // --- Setup: conditioned studio room with exterior walls, roof, windows, door and column. ---
    const site = building.siteLocation(ctx);
    if (!site.climate && !site.location) building.setSiteLocation(ctx, { climate: { climateZone: "4A" } });
    for (const [typeId, name, u, shgc] of [
      [DOUBLE, "Double glazed studio window", 2.8, 0.4],
      [TRIPLE, "Triple glazed studio window", 1.0, 0.25],
      [SPECIAL, "Specialty studio window", 0.8, 0.2],
    ] as const) {
      ctx.edit({
        type: "create_element_type",
        typeId,
        name,
        forKinds: ["opening"],
        values: { "architecture.thermal_transmittance": u, "architecture.shgc": shgc },
      });
    }

    const level = building.level(ctx, { name: "Layout compare sample", elevation: mm(0) });
    const shell = rect(0, 0, 10000, 7000);
    const slab = building.floor(ctx, { level, points: shell, thickness: mm(150) });
    const walls = building.walls(ctx, {
      level, points: shell, closed: true, thickness: mm(278), height: mm(3000),
      values: { "material.layer_set": "architecture.ext_wall_stucco_r20", "architecture.is_external": true },
    });
    building.roof(ctx, {
      level, form: "flat", baseOffset: mm(3000), points: shell,
      values: { "material.layer_set": "architecture.roof_standing_seam_r30" },
    });
    building.door(ctx, { wall: walls.element(4), along: mm(3500), width: units.in(36), height: units.in(84), mark: "D-1", swing: "inward" });
    for (const along of [2000, 5000, 8000]) {
      building.window(ctx, { wall: walls.element(1), along: mm(along), width: mm(1800), height: mm(1500), sill: mm(900), typeId: DOUBLE });
    }
    building.column(ctx, { level, at: at(5000, 3500), width: mm(400), depth: mm(400), height: mm(3000), mark: "C-1" });
    const space = building.space(ctx, {
      level, number: "ST-1", name: "Studio", outline: rect(139, 139, 9861, 6861), use: "office_space",
    });

    // --- 1. Compare both layout parameter sets against the same roomConstraints read. ---
    const room = building.roomConstraints(ctx, { space });
    const obsOutlines = room.obstructions.flatMap((o) => o.outlines);
    const keepOutlines = room.keepOut.map((k) => k.outline);
    const roomAreaM2 = units.in_(room.area, "m2");

    const layoutComparison = LAYOUT_SETS.map((set) => {
      const seats = planDesks(room.outline, obsOutlines, keepOutlines, set);
      const deskAreaM2 = (seats.length * set.deskWidthMm * set.deskDepthMm) / 1e6;
      return {
        option: set.id,
        label: set.label,
        stations: seats.length,
        aisleMm: set.aisleMm,
        chairZoneMm: set.chairZoneMm,
        fromWallMm: set.fromWallMm,
        offObstructionsMm: set.offObstructionsMm,
        deskFootprintPct: Number(((deskAreaM2 / roomAreaM2) * 100).toFixed(1)),
        placedInPreview: set.id === chosen.id,
        seats,
      };
    });

    // --- 2. Place the chosen layout parameter set and verify it. ---
    const selectedPlan = layoutComparison.find((row) => row.option === chosen.id)!;
    for (const seat of selectedPlan.seats) {
      building.furniture(ctx, {
        level, at: seat.deskCenter, width: mm(chosen.deskWidthMm), depth: mm(chosen.deskDepthMm), height: mm(740), label: seat.label,
      });
    }

    const after = building.roomConstraints(ctx, { space });
    const deskIds = new Set(after.obstructions.filter((o) => o.label.startsWith("Desk ")).map((o) => o.id));
    const inKeepOut = after.keepOut.filter((k) => k.standing.some((id) => deskIds.has(id))).map((k) => k.label);
    const routes = building.pathOfTravel(ctx, {
      level,
      from: selectedPlan.seats.map((s) => ({ label: s.label, at: s.seatPoint })),
      to: room.doors.map((d) => d.id),
      width: units.in(36),
      doorWidth: units.in(32),
    });
    const everySeatClear = selectedPlan.seats.length > 0 && routes.summary.reached === selectedPlan.seats.length && routes.routes.every((r) => r.clear);
    const doorFindings = checks.doorClearance(ctx, { level });
    const clashFindings = checks.clashes(ctx, { level });
    const clashErrors = clashFindings.filter((f) => f.severity === "error");

    // --- 3. Measure native area brief (documents.measureDesignOption) and compare options (checks.compareOptions). ---
    const brief: DesignOptionBrief = {
      title: "Studio layout area brief",
      sources: ["Synthetic studio layout comparison"],
      envelopeId: slab,
      levelIds: [level],
      program: [
        { id: space, label: "Studio floor", minimumArea: units.of("area", 55, "m2"), priority: "required", retainOutline: true },
      ],
    };
    const areaEvidence = documents.measureDesignOption(ctx, brief);
    const optionTable = checks.compareOptions(ctx, { options: envelopeOptions, cost: { source: priceBook } });
    const usd = (minor: number) => `$${(minor / 100).toLocaleString("en-US")}`;

    ctx.report("Layout parameter sets compared (no blended score)", {
      room: `${room.number} ${room.name}`,
      roomAreaM2: Number(roomAreaM2.toFixed(2)),
      rankingNote: "Metrics are reported separately per parameter set; there is no blended score.",
      sets: layoutComparison.map(({ seats: _seats, ...summary }) => summary),
      rankedBy: {
        mostStations: [...layoutComparison].sort((a, b) => b.stations - a.stations).map((r) => r.option),
        widestAisle: [...layoutComparison].sort((a, b) => b.aisleMm - a.aisleMm).map((r) => r.option),
      },
    });
    ctx.report(`Placed layout (${chosen.id}) verified: ${everySeatClear && inKeepOut.length === 0 && clashErrors.length === 0 ? "yes" : "no"}`, {
      placedStations: selectedPlan.seats.length,
      reachedExit: routes.summary.reached,
      longestRoute: routes.summary.longest,
      inKeepOut,
      doorClearanceFindings: doorFindings.map((f) => f.message),
      clashErrors: clashErrors.map((f) => f.message),
    });
    ctx.report("Design options compared via checks.compareOptions (no blended score)", {
      basis: optionTable.basis,
      rows: [optionTable.baseline, ...optionTable.rows].map((r) => ({
        option: r.label,
        euiKbtuFt2: r.energy ? Number(r.energy.siteEuiKbtuPerFt2Yr.toFixed(2)) : "not compared",
        annualEnergyCost: r.energy ? `$${Math.round(r.energy.annualEnergyCostUsd)}` : "not compared",
        firstCost: r.cost ? usd(r.cost.totalMinor) : "not compared",
        costDelta: r.cost ? usd(r.cost.deltaMinor) : "not compared",
        changed: r.changedIds.length,
        notCompared: r.notCompared.map((n) => `${n.metric}: ${n.reason}`),
      })),
      rankedBy: optionTable.rankedBy,
      areaBrief: areaEvidence.status === "measured"
        ? {
          status: areaEvidence.status,
          title: areaEvidence.title,
          program: areaEvidence.program.map((p) => ({
            id: p.id,
            label: p.label,
            status: p.status,
            areaM2: p.shape ? Number(units.in_(p.shape.area, "m2").toFixed(2)) : null,
          })),
        }
        : { status: areaEvidence.status, reason: areaEvidence.reason },
    });
  },
});
