// SPDX-License-Identifier: Apache-2.0
/**
 * Compare pipe and round-duct routes past a wall, then review each route's
 * stock catalogue basis.
 *
 * Draws a synthetic wall across a straight line, uses `routes.comparePreview`
 * to compare direct and detour routes for a wrapped 2 in. copper water pipe
 * and a 12 in. round supply duct without staging the alternatives, then draws
 * the winning pipe, the winning duct, an open data tray and a busway envelope
 * and runs `routes.reviewBasis` to report each member's catalogue row (OD, ID,
 * wall thickness, standard, end types) or state honestly when no stock product
 * backs it.
 */
import { building, defineScript, routes, units, type RouteBasisMember, type RouteChoiceResult } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  notes: { publicNote: "Compare wrapped pipe and round duct routes past a wall, then review stock catalogue basis across pipe, duct, tray and busway." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    if (ctx.model.find("example-basis-wall-1")) throw new Error("This model already has the example's wall. Use a fresh model.");
    const at = (x: number, y: number) => ({ x: units.mm(-95_000 + x), y: units.mm(-95_000 + y) });
    const detour = (y: number) => [at(1000, 0), at(1000, y), at(5000, y), at(5000, 0)];
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const wall = building.wall(ctx, { id: "example-basis-wall", level, from: at(3000, -1500), to: at(3000, 1500), height: units.mm(3600), thickness: units.mm(200) });

    // 1. Compare wrapped 2 in. Type L copper water pipe routes (OD 53.975 mm + 25.4 mm wrap each side).
    const pipeCompare = routes.comparePreview(ctx, {
      level,
      system: { id: "example-basis-dcw", kind: "domestic_cold_water", name: "Cold Water (basis example)" },
      size: routes.pipe(units.in(2), "copper"),
      insulation: { kind: "wrap", thicknessMm: 25.4 },
      elevation: units.mm(2800),
      start: at(0, 0),
      end: at(6000, 0),
      minimumClearance: units.mm(150),
      obstacles: [wall],
      choices: [
        { id: "direct", via: [] },
        { id: "tight", via: detour(1620) },
        { id: "clear-north", via: detour(2000) },
      ],
    });

    // 2. Compare 12 in. (304.8 mm) round supply duct routes past the same wall.
    const ductCompare = routes.comparePreview(ctx, {
      level,
      system: { id: "example-basis-sa", kind: "supply_air", name: "Supply Air (basis example)" },
      size: routes.round(units.in(12)),
      elevation: units.mm(3100),
      start: at(0, 0),
      end: at(6000, 0),
      minimumClearance: units.mm(200),
      obstacles: [wall],
      choices: [
        { id: "direct", via: [] },
        { id: "north", via: detour(2200) },
        { id: "wide-north", via: detour(2800) },
      ],
    });

    const summarizeChoice = (c: RouteChoiceResult) => ({
      id: c.id,
      status: c.status,
      rank: c.rank,
      lengthM: c.length && Math.round(units.in_(c.length, "m") * 100) / 100,
      fittings: c.fittings,
      reasons: c.reasons,
    });
    ctx.report("Pipe route options", { best: pipeCompare.best, ranked: pipeCompare.ranked, choices: pipeCompare.choices.map(summarizeChoice) });
    ctx.report("Round duct route options", { best: ductCompare.best, ranked: ductCompare.ranked, choices: ductCompare.choices.map(summarizeChoice) });

    // 3. Draw the winning pipe and duct plus an open data tray and enclosed busway, then review their catalogue basis.
    const bestPipe = pipeCompare.choices.find((c) => c.id === pipeCompare.best);
    const bestDuct = ductCompare.choices.find((c) => c.id === ductCompare.best);
    if (!bestPipe || !bestDuct) throw new Error("Expected one clear pipe choice and one clear duct choice.");
    const pipeRun = routes.along(ctx, { ...bestPipe.route, id: "example-basis-pipe" });
    const ductRun = routes.along(ctx, { ...bestDuct.route, id: "example-basis-duct" });
    const trayRun = routes.along(ctx, {
      id: "example-basis-tray",
      level,
      domain: "profile",
      size: routes.openRect(units.mm(300), units.mm(100), units.mm(2)),
      system: { id: "example-basis-tray-sys", kind: "electrical.data_tray", name: "Data Tray (basis example)" },
      height: units.mm(2500),
      points: [at(0, 3200), at(4000, 3200)],
    });
    const buswayRun = routes.along(ctx, {
      id: "example-basis-busway",
      level,
      domain: "profile",
      size: routes.rect(units.mm(200), units.mm(120)),
      system: { id: "example-basis-busway-sys", kind: "electrical.busway_path", name: "Busway (basis example)" },
      height: units.mm(2500),
      points: [at(0, 3800), at(4000, 3800)],
    });

    const basis = routes.reviewBasis(ctx, {
      members: [pipeRun.segment(1), `${pipeRun.prefix}-f1`, ductRun.segment(1), trayRun.segment(1), buswayRun.segment(1)],
    });
    const row = (m: RouteBasisMember) => ({
      id: m.id,
      kind: m.kind,
      basis: m.basis,
      product: m.productName,
      standard: m.standard,
      material: m.materialName,
      schedule: m.scheduleLabel,
      odMm: m.outsideDiameterMm,
      idMm: m.insideDiameterMm,
      wallMm: m.wallThicknessMm,
      insulationMm: m.insulation?.thicknessMm ?? null,
      endTypes: m.endTypes.map((e) => e.label),
      reason: m.reason,
    });
    ctx.report("Route catalogue basis", { message: basis.message, counts: basis.counts, members: basis.members.map(row), notChecked: basis.notChecked });
  },
});
