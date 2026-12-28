// SPDX-License-Identifier: Apache-2.0
/**
 * Two wood roofs with more than one gable.
 *
 * A house 40 ft x 24 ft with a wing of the same width: two 6/12 gable roofs
 * that cross. The wing's roof is drawn as its own roof up to the main ridge,
 * and structural.frameRoof frames the two together: a valley rafter up each
 * valley, jack rafters of both roofs hung on it, ridge beams on posts, the
 * wing's beam hung on the main one. Its gravity load goes to the footings, and
 * a valley rafter is read under the load that reaches it.
 *
 * A garage 24 ft x 24 ft on a ridge board: rafter ties at the plates stop the
 * rafters pushing the walls out, collar ties join the pairs near the ridge, and
 * a small gable over the door is built over the main roof, its jacks standing
 * on plates laid flat along the valleys. structural.designRafterTies gives the
 * ties' force from the stated load.
 *
 * Loads and capacities are SAMPLE numbers. Nothing is sized.
 *
 * Run it: `npm run example -- residential-cross-gable-roof`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building.
const X0 = 1300 * 12;
const Y0 = -420 * 12;
const WALL = 96;
const L = 480;
const W = 288;
/** The wing: 24 ft wide, running 10 ft south of the main house. */
const [WX0, WX1, WY] = [120, 408, -120];
const RIDGE_X = (WX0 + WX1) / 2;
// 2x8 at 6/12: a 2 in. heel at the walls' outer face, 12 in. in from the eave edge.
const BASE = WALL + 7.25 * Math.sqrt(1.25) - 2 - 6;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "architecture.roof", "beam", "column", "component", "part"] },
  parameters: {},
  notes: { publicNote: "Build a 40 ft x 24 ft house with a cross gable framed with valley rafters, carry its roof load to the footings, and a garage with rafter ties, collar ties and an overbuilt gable. SAMPLE loads." },
  run(ctx) {
    const level = building.level(ctx, { name: "CG Level 1", elevation: ft(0) });
    const plan = (dx: number) => (x: number, y: number) => ({ x: inch(X0 + dx + x), y: inch(Y0 + y) });
    const wallAt = (at: ReturnType<typeof plan>) => (from: [number, number], to: [number, number]) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(WALL) });
    const footing = (at: ReturnType<typeof plan>) => (x: number, y: number, w: number, d: number, mark: string) => building.footing(ctx, { level, at: at(x, y), width: inch(w), depth: inch(d), thickness: inch(10), mark });

    // 1. The house: eave walls that carry rafters, gable walls that carry the ridge beams' end posts.
    const at = plan(0);
    const wall = wallAt(at);
    const north = wall([0, W - 2.75], [L, W - 2.75]);
    const southWest = wall([0, 2.75], [WX0 + 5.5, 2.75]);
    const southEast = wall([WX1 - 5.5, 2.75], [L, 2.75]);
    const wingWest = wall([WX0 + 2.75, WY], [WX0 + 2.75, 0]);
    const wingEast = wall([WX1 - 2.75, WY], [WX1 - 2.75, 0]);
    wall([2.75, 5.5], [2.75, W - 5.5]);
    wall([L - 2.75, 5.5], [L - 2.75, W - 5.5]);
    wall([WX0 + 5.5, WY + 2.75], [WX1 - 5.5, WY + 2.75]);
    const strip = footing(at);
    strip(L / 2, W - 2.75, L + 24, 24, "CF1");
    strip(WX0 / 2, 2.75, WX0 + 24, 24, "CF2");
    strip((WX1 + L) / 2, 2.75, L - WX1 + 24, 24, "CF3");
    strip(WX0 + 2.75, WY / 2, 24, -WY + 24, "CF4");
    strip(WX1 - 2.75, WY / 2, 24, -WY + 24, "CF5");
    strip(2.75, W / 2, 24, W - 24, "CF6");
    strip(L - 2.75, W / 2, 24, W - 24, "CF7");
    strip(RIDGE_X, WY + 2.75, WX1 - WX0 - 24, 24, "CF8");
    strip(RIDGE_X, W / 2, 36, 36, "CP1");

    const gable = { level, form: "gable" as const, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(BASE) };
    const main = building.roof(ctx, { ...gable, points: [at(0, -12), at(L, -12), at(L, W + 12), at(0, W + 12)], slopeDirectionDeg: 90 });
    const wing = building.roof(ctx, { ...gable, points: [at(WX0 - 12, WY), at(WX1 + 12, WY), at(WX1 + 12, W / 2), at(WX0 - 12, W / 2)], slopeDirectionDeg: 0 });
    const roof = structural.frameRoof(ctx, {
      roof: main, joined: { roofs: [wing], valley: "rafters", valleySize: "2-2x10" }, rafterSize: "2x8", spacing: inch(16),
      supports: [north, southWest, southEast, wingWest, wingEast],
      ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), inch(RIDGE_X), inch(L - 2.75)], postsByRidge: { RB2: [inch(2.75)] }, postSize: "6x6", postBase: ft(0) },
    });
    const framed = structural.roofFraming(ctx, roof);
    const valley = framed.members.find((m) => m.role === "valley_rafter");
    ctx.report("1. Cross gable", {
      complete: framed.complete,
      planes: framed.planes.map((p) => `${p.id}: ${Math.round(p.slope * 1200) / 100}/12`),
      schedule: framed.schedule.map((r) => `${r.count} ${r.role.replace(/_/g, " ")} ${r.size}`),
      findings: framed.findings.map((f) => `${f.severity}: ${f.message}`),
    });

    // 2. Its load to the footings.
    const transfer = structural.gravityTransfer(ctx, {
      framing: [roof], roofLoads: { dead: { psf: 15, source: "SAMPLE dead load takeoff" }, snow: { psf: 25, source: "SAMPLE roof snow, balanced" } },
    });
    const path = structural.gravityTransferOf(ctx, transfer);
    const lb = (m: { readonly value: number }) => Math.round(m.value / 4.4482216152605);
    ctx.report("2. Load path", {
      complete: path.complete,
      applied: `D ${lb(path.equilibrium.applied.dead)} lb, S ${lb(path.equilibrium.applied.snow)} lb`,
      atFoundations: `D ${lb(path.equilibrium.atFoundations.dead)} lb, S ${lb(path.equilibrium.atFoundations.snow)} lb`,
      valley: valley ? `${valley.key} bears on ${valley.bearsOn?.join(" and ")}` : "none",
      findings: path.findings.map((f) => `${f.severity}: ${f.message}`),
    });

    // 3. The garage: a ridge board, ties, and a gable over the door built over the main roof.
    const g = plan(60 * 12);
    const side = wallAt(g);
    const [gs, gn] = [side([0, 2.75], [W, 2.75]), side([0, W - 2.75], [W, W - 2.75])];
    side([2.75, 5.5], [2.75, W - 5.5]);
    side([W - 2.75, 5.5], [W - 2.75, W - 5.5]);
    const garage = building.roof(ctx, { ...gable, points: [g(0, -12), g(W, -12), g(W, W + 12), g(0, W + 12)], slopeDirectionDeg: 90 });
    const over = building.roof(ctx, { ...gable, points: [g(84, -12), g(204, -12), g(204, 60), g(84, 60)], slopeDirectionDeg: 0 });
    const garageFraming = structural.frameRoof(ctx, {
      roof: garage, joined: { roofs: [over], valley: "overbuilt", valleySize: "2x8" }, rafterSize: "2x8", spacing: inch(16), supports: [gs, gn],
      ridge: { kind: "board", size: "2x10" },
      rafterTies: { size: "2x6", abovePlate: inch(0), every: 1 }, collarTies: { size: "2x4", belowRidge: inch(18), every: 3 },
    });
    const garageRead = structural.roofFraming(ctx, garageFraming);
    const ties = structural.designRafterTies(ctx, {
      framing: garageFraming, down_psf: [40, 40], net_uplift_psf: 8, load_source: "SAMPLE: 15 psf dead and 25 psf snow on plan",
      tie_capacity_lb: 3000, tie_capacity_source: "SAMPLE tie tension capacity", heel_connection_capacity_lb: 900, heel_connection_source: "SAMPLE heel nailing capacity",
      collar_connection_capacity_lb: 500, collar_connection_source: "SAMPLE collar tie nailing capacity",
    });
    ctx.report("3. Garage", {
      complete: garageRead.complete,
      schedule: garageRead.schedule.map((r) => `${r.count} ${r.role.replace(/_/g, " ")} ${r.size}`),
      findings: garageRead.findings.map((f) => `${f.severity}: ${f.message}`),
      ties: { status: ties.status, tieForceLb: ties.tieForceLb, ridgePullLb: ties.ridgePullLb, checks: ties.checks.map((c) => c.words), notes: ties.notes },
    });
    ctx.label("Cross gable and garage roofs framed as derived members. SAMPLE loads and capacities; not a design.");
  },
});
