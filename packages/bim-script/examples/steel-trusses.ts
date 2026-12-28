// SPDX-License-Identifier: Apache-2.0
/**
 * A roof and a floor on cold-formed steel trusses that a supplier designed.
 *
 * 1. A 24 ft fink truss from its shop drawing (building.steelTruss), placed at
 *    24 in on two walls. structural.steelRoof with `trusses` checks how they
 *    fit the roof, compares the loads the project needs with the loads the
 *    drawing states, and the clips' strength with the drawing's reactions.
 * 2. The same drawing without its snow load: the roof is open, and says so.
 *    Nothing is filled in.
 * 3. The drawing revised for less snow than the project needs: over.
 * 4. A 16 ft parallel chord floor truss, checked the same way.
 * 5. A schedule of the steel trusses.
 *
 * What a truss itself can carry, its joints and its fabrication stay on the
 * supplier's drawing: nothing here works them out, and no truss is replaced by
 * rafters or joists.
 *
 * Every load, strength and name is a SAMPLE.
 *
 * Run it: `npm run example -- steel-trusses`.
 */
import { building, defineScript, documents, structural, units, type SteelDeckInfo, type SteelRoofSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const lbf = (n: number) => units.of("force", n, "lbf");
const psf = (n: number) => units.of("area_load", n, "psf");
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const X0 = 1500 * 12;
const Y0 = -900 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const WALL = 96;
/** Where the top chord crosses the wall's face, over the wall's top: an 8 in heel at 6 in 12, measured plumb. */
const HEEL = 8 * Math.sqrt(1.25);
/** The floor truss is 16 in deep under a 3/4 in deck at the second level. */
const UNDER = 144 - 0.75 - 16;

const settled: NonNullable<SteelRoofSpec["trusses"]>["separately"] = {
  truss_bracing: "SAMPLE: the supplier's bracing plan", supports: "SAMPLE: wall calculation", diaphragm: "SAMPLE: deck calculation", other_loads: "SAMPLE: no other load",
};
const story = (r: SteelDeckInfo) => ({
  complete: r.complete, engineering: r.engineering, trusses: r.trusses.length,
  checks: r.design.map((d) => `${d.target}: ${d.status}${d.worst === null ? "" : ` at ${d.worst.toFixed(2)}`}${d.why ? `, ${d.why}` : ""}`),
  bearings: r.supportLoads.map((s) => `${s.id}: ${Math.round(s.mostLb)} lb down and ${Math.round(s.upliftLb)} lb up at each of ${s.places}`),
  unresolved: r.unresolved, findings: r.findings.map((f) => `${f.severity}: ${f.message}`),
});

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["wall", "slab", "architecture.roof", "component", "determination", "part", "part_type"] },
  notes: { publicNote: "Places SAMPLE supplier-designed steel trusses under a roof and a floor and checks their fit and stated loads." },
  run(ctx) {
    const l1 = building.level(ctx, { name: "Steel Truss Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Steel Truss Level 2", elevation: ft(12) });
    const wall = (x0: number, y0: number, x1: number, y1: number, height: number) => building.wall(ctx, { level: l1, from: at(x0, y0), to: at(x1, y1), thickness: inch(5.5), height: inch(height) });

    // 1. The roof trusses, as the drawing gives them.
    const south = wall(0, 2.75, 290, 2.75, WALL);
    const north = wall(0, 285.25, 290, 285.25, WALL);
    const roof = building.roof(ctx, { level: l1, points: [at(0, -12), at(290, -12), at(290, 300), at(0, 300)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(WALL + HEEL - 6) });
    const bearing = (from: number, down: number, uplift: number) => ({ from: inch(from), width: inch(5.5), down: lbf(down), uplift: lbf(uplift) });
    const drawing = (snow: number | null) => ({
      mark: "ST1", configuration: "fink" as const, span: ft(24), pitch: 6, heel: inch(HEEL), overhang: inch(12), spacing: inch(24), quantity: 13,
      sections: { topChord: "350S162-54", bottomChord: "350S162-54", webs: "350S137-43" },
      bearings: [bearing(0, 1100, 390), bearing(282.5, 1100, 390)],
      designLoads: { ...(snow === null ? {} : { topSnow: psf(snow) }), topDead: psf(12), bottomDead: psf(5) },
      supplier: { name: "Sample Steel Truss Co.", job: "EX-1", drawing: "ST1", revision: "A" }, source: "SAMPLE: shop drawing ST1",
    });
    const truss = building.steelTruss(ctx, drawing(25));
    const parts = building.placeWoodTrusses(ctx, { truss: truss.type, level: l1, at: at(1, 0), rotationDeg: 90, side: "right", height: inch(WALL), count: 13 });
    const asked: NonNullable<SteelRoofSpec["trusses"]> = {
      parts, supports: [south, north],
      loads: { topSnowPsf: 25, topDeadPsf: 10, bottomDeadPsf: 5, source: SAMPLE },
      seat: { downLb: 1500, upliftLb: 700, source: "SAMPLE: clip calculation, by the project" }, separately: settled,
    };
    const set = structural.steelRoof(ctx, { roof, trusses: asked });
    ctx.report("1. Roof on supplier trusses", { members: truss.members.map((m) => `${m.id}: ${m.size}, ${units.in_(m.length, "in").toFixed(2)} in`), ...story(structural.steelRoofOf(ctx, set)) });

    // 2 and 3. The same mark, revised by its supplier: every placed truss follows.
    building.steelTruss(ctx, { ...drawing(null), id: truss.type });
    ctx.report("2. A drawing without its snow load", story(structural.steelRoofOf(ctx, set)));
    building.steelTruss(ctx, { ...drawing(20), id: truss.type });
    ctx.report("3. A drawing for less snow", story(structural.steelRoofOf(ctx, set)));
    building.steelTruss(ctx, { ...drawing(25), id: truss.type });

    // 4. The floor.
    const F = 400;
    const west = wall(F + 2.75, 0, F + 2.75, 146, UNDER);
    const east = wall(F + 189.25, 0, F + 189.25, 146, UNDER);
    const floor = building.floor(ctx, { level: l2, points: [at(F, 0), at(F + 192, 0), at(F + 192, 146), at(F, 146)], thickness: inch(0.75) });
    const joist = building.steelTruss(ctx, {
      mark: "SF1", configuration: "parallel_chord", span: ft(16), depth: inch(16), panels: 6, spacing: inch(24), quantity: 7,
      sections: { topChord: "250S162-54", bottomChord: "250S162-54", webs: "250S137-43" }, bearings: [bearing(0, 900, 0), bearing(186.5, 900, 0)],
      designLoads: { topLive: psf(40), topDead: psf(15) }, supplier: { name: "Sample Steel Truss Co.", job: "EX-1", drawing: "SF1" }, source: "SAMPLE: shop drawing SF1",
    });
    const floorParts = building.placeWoodTrusses(ctx, { truss: joist.type, level: l1, at: at(F, 1), height: inch(UNDER), count: 7 });
    const floorSet = structural.steelFloor(ctx, { floor, trusses: { parts: floorParts, supports: [west, east], loads: { topLivePsf: 40, topDeadPsf: 15, source: SAMPLE }, seat: { downLb: 1500, source: "SAMPLE: clip calculation, by the project" }, separately: settled } });
    ctx.report("4. Floor on supplier trusses", story(structural.steelFloorOf(ctx, floorSet)));

    // 5. The schedule.
    documents.schedule(ctx, { template: "struct:schedule_template:steel_truss_schedule", name: "Steel Trusses" });
    ctx.label(`${parts.length + floorParts.length} steel trusses under a roof and a floor. SAMPLE values, not for construction.`);
  },
});
