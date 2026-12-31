// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- roof-drainage-review
 * Reviews a roof's drains before and after they are finished, adds a parapet scupper to see how deep water would stand
 * behind it with every drain blocked, then prints the review on a sheet as a live block.
 * The rainfall is an example. Use the 100-year, 1-hour rate for your site from approved local weather data.
 */
import { building, defineScript, documents, equipment, plumbing, routes, units } from "@permitzip/bim-script";

const { ft, inch, mm } = { ft: units.ft, inch: units.in, mm: units.mm };
const RAIN_IN_PER_HR = 3;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "P-139", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Build a sample low-slope roof, review its drains against it, and list the result on a new sheet." });
    const level = building.level(ctx, { name: "Roof drainage study", elevation: ft(300), buildingStory: false });
    // 40 × 30 ft, falling 1/4 in a foot from every edge to one drain.
    const [sw, se, ne, nw, low] = [at(0, 0), at(40, 0), at(40, 30), at(0, 30), at(20, 15)] as const;
    // Every edge is at the same height, so the longer runs fall less.
    const depth = 15 * (0.25 / 12);
    const roof = building.roof(ctx, {
      level, points: [sw, se, ne, nw], thickness: inch(8),
      zones: [
        { points: [sw, se, low], slopeRise: depth / 15, slopeDirectionDeg: 270 },
        { points: [se, ne, low], slopeRise: depth / 20, slopeDirectionDeg: 0 },
        { points: [ne, nw, low], slopeRise: depth / 15, slopeDirectionDeg: 90 },
        { points: [nw, sw, low], slopeRise: depth / 20, slopeDirectionDeg: 180 },
      ],
    });

    const drain = (mark: string, type: string, x: number, system: { id: string; name: string }, sqft?: number) => {
      const part = equipment.place(ctx, { level, type, at: at(x, 15), height: inch(8 + Math.abs(x - 20) * depth * 12 / 20), mark, ...(sqft === undefined ? {} : { values: { roof_area_sqft: sqft } }) });
      routes.along(ctx, {
        level, domain: "pipe", size: routes.pipe(inch(4), "pvc"), system: { ...system, kind: "storm" },
        from: part.connector("out"), height: ft(-2), points: [{ ...at(x, 15), height: ft(-2) }, { ...at(x, 15), height: ft(-8) }],
      });
      plumbing.setSystemDesign(ctx, system.id, { rainfallInPerHr: RAIN_IN_PER_HR });
      return part.id;
    };
    const tell = (title: string, scuppers: string[] = []) => {
      const r = plumbing.reviewRoofDrainage(ctx, { roof, scuppers });
      ctx.report(title, {
        roofSqFt: Math.round(units.in_(r.area, "ft2")),
        drains: r.drains.map((d) => ({ mark: d.mark, role: d.role, gpm: d.flow === null ? null : units.in_(d.flow, "gpm") })),
        waterBeforeOverflowIn: r.overflows.map((o) => (o.standsAtDrain === null ? null : Math.round(units.in_(o.standsAtDrain, "in") * 100) / 100)),
        // With every drain blocked. Whether the roof can carry it is a structural question.
        drainsBlocked: r.standingWater.unknown ?? { depthIn: Math.round(units.in_(r.standingWater.depth!, "in") * 100) / 100, psf: Math.round(units.in_(r.standingWater.load!, "psf") * 10) / 10 },
        problems: r.problems.map((p) => p.problem),
      });
    };

    const main = drain("RD-1", "builtin:plumbing-roof-drain@1", 20, { id: "study-storm", name: "Storm" });
    tell("One drain, no area entered, no overflow");

    // The roof's own area, and an overflow with its own pipe and outlet.
    ctx.edit({ type: "set_parameters", id: main, scope: "instance", values: { roof_area_sqft: 1200 } });
    drain("ORD-1", "builtin:plumbing-overflow-roof-drain@1", 23, { id: "study-overflow", name: "Overflow" }, 1200);
    tell("Area entered and an overflow added");

    // The roof's edge is 3 3/4 in. above its low point, and the scupper's sill is 2 in. above that.
    const parapet = building.wall(ctx, { level, from: nw, to: ne, thickness: inch(8), height: inch(42) });
    const scupper = plumbing.placeRoofScupper(ctx, { level, wall: parapet, along: ft(20), outside: at(20, 40), height: inch(8 + 3.75 + 2), mark: "OS-1" });
    const openings = scupper.opening === null ? [] : [scupper.opening];
    tell("A scupper through the parapet", openings);

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "ROOF DRAINAGE" });
    documents.placeCalcBlock(ctx, sheet, "plumbing.roof_drainage", { x: mm(20), y: mm(20) }, { subjectId: roof, title: "ROOF DRAINAGE", options: { scuppers: openings.join(",") } });
    ctx.label("Roof drains reviewed against the roof");
  },
});
