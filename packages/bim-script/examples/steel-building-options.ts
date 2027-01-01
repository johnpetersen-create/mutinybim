// SPDX-License-Identifier: Apache-2.0
/**
 * Cold-formed steel framing of a small two-story building, chosen together:
 * a gable roof, the walls under it, a joist floor and the walls under that.
 *
 * 1. The roof, the floor and four walls are framed, and structural.gravityTransfer
 *    carries their loads down to two footings. design.takedown on each wall takes
 *    the load on every stud, header and jack from that path, story over story,
 *    in place of numbers typed by hand.
 * 2. structural.steelSetsOnPath says what carries what.
 * 3. structural.optimizeSteelBuilding looks for the least steel in all of it.
 *    A floor with its joists further apart weighs less and puts more on each
 *    stud and on the track under it, so every wall is checked under what is
 *    chosen over it. Groups name the walls that have to share one stud: it says
 *    what each size weighs, which wall stops one, and what sharing adds.
 * 4. structural.previewSteelBuilding shows what one of them would change, and
 *    structural.applySteelBuilding puts it on every set at once. Anything
 *    changed since the comparison refuses it. keep stores the choices for the
 *    schedule struct.cfs_building.
 *
 * It follows gravity. How wind or an earthquake reaches a wall through the
 * floors is not worked out, and the footings are only told what they get.
 *
 * Every load, strength and source is a SAMPLE.
 *
 * Run it: `npm run example -- steel-building-options`.
 */
import { building, defineScript, structural, units, type SteelBuildingComparison, type SteelBuildingSearch, type SteelFloorSpec, type SteelRoofSpec, type SteelWallSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const IN = 25.4;
const X0 = 1500 * 12;
const Y0 = -720 * 12;
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const elsewhere = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, `SAMPLE: calculation ${k}`]));
const holds = (availableLb: number, upliftLb: number) => ({ availableLb, upliftLb, source: SAMPLE });
const WALL_ELSEWHERE = ["connections", "anchorage", "top_track", "opening_track", "header_ends", "uplift", "lateral"];
const DECK_ELSEWHERE = ["edges", "supports", "diaphragm", "built_up", "uplift", "other_loads", "vibration"];
/** Thin sections are usually stocked at 33 ksi. Each that can be had stronger is confirmed by itself. */
const thin = ["600S162-33", "600S162-43", "600T125-33", "600T125-43"].map((section) => ({ section, fyKsi: 50, fuKsi: 65, source: "SAMPLE: supplier's quote 12, item by item" }));
/** The engineer's word on what was stated for the framing as it is and holds for the choices listed too. */
const carries = {
  studLoad: "SAMPLE: each stud's load comes from the path", steel: thin,
  evidence: [
    { of: ["bracing", "carrier_bracing", "pair_ties", "seat", ...[...new Set([...WALL_ELSEWHERE, ...DECK_ELSEWHERE])].map((k) => `separately.${k}`)], for: "listed" as const, why: "SAMPLE: worked out for every size and spacing listed" },
    { of: ["joist_beam"], for: "listed" as const, why: "SAMPLE: the same angle and screws fit every joist listed" },
  ],
};
const STEEL = { method: "ASD", fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H" } as const;
const settled = {
  bracing: { topIn: "held", bottomIn: "held", source: SAMPLE }, pairTies: { spacingIn: 6, gaugeIn: 6, tensionLb: 1000, source: SAMPLE },
  separately: elsewhere(...DECK_ELSEWHERE),
} as const;
const lb = (n: number | null) => n === null ? "weight unknown" : `${Math.round(n)} lb`;

const told = (r: SteelBuildingComparison) => ({
  outcome: r.why, searched: r.searched.said,
  compared: [r.current, ...r.configurations].map((c) => `${c.name}: ${c.standing}, ${lb(c.weightLb)}, ${c.studSizes} stud sizes${c.why ? `. ${c.why.slice(0, 220)}` : ""}`),
  sharing: r.groups.map((g) => `${g.name}: ${g.options.map((o) => `${o.value} ${o.weightLb === null ? `no passing result (${o.why.slice(0, 120)})` : lb(o.weightLb)}`).join(", ")}`), sharingAdds: r.groupsAddLb === null ? null : lb(r.groupsAddLb),
  open: r.open, notWorkedOut: r.notWorkedOut,
});

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "beam", "column", "component", "part", "determination", "architecture.roof"] },
  parameters: {},
  notes: { publicNote: "Frame a small two-story building in cold-formed steel from stated SAMPLE loads, carry them down to its footings, and choose the lightest roof, floor and wall framing that passes together." },
  run(ctx) {
    for (const [key, instrument, edition, name] of [["aisi_s100", "AISI S100", "2016", "AISI S100-16"], ["aisi_s240", "AISI S240", "2015", "AISI S240-15"]] as const) {
      const has = ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === `code_of_record.structural.${key}`);
      if (!has) ctx.edit({
        type: "record_determination", determinationId: `det-code-structural-${key}-sample`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record: ${name} (SAMPLE)`, value: name,
        inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-30T00:00:00Z", edition, confidence: "low",
      });
    }
    // 16 ft x 12 ft, two stories of 8 ft and 9 ft walls, stacked. A door in the lower west wall.
    const l1 = building.level(ctx, { name: "Steel Building Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Steel Building Level 2", elevation: ft(10) });
    const pair = (level: string, height: number) => [2.75, 189.25].map((x) => building.wall(ctx, { level, from: at(x, 0), to: at(x, 144), thickness: inch(5.5), height: inch(height) }));
    const lower = pair(l1, 120 - 10.75);
    const upper = pair(l2, 96);
    building.wallOpening(ctx, { wall: lower[0] ?? "", along: ft(6), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" });
    const plan = (x0: number, x1: number) => [at(x0, 0), at(x1, 0), at(x1, 144), at(x0, 144)];
    const floor = building.floor(ctx, { level: l2, thickness: inch(0.75), points: plan(0, 192) });
    const roof = building.roof(ctx, { level: l2, points: plan(-12, 204), form: "gable", slopeDirectionDeg: 0, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(96 + 8 * Math.sqrt(1.25) - 6) });
    for (const [mark, x] of [["F1", 2.75], ["F2", 189.25]] as const) building.footing(ctx, { level: l1, at: at(x, 72), width: inch(24), depth: ft(14), thickness: inch(10), classId: "struct.footing_pad", mark });

    const SF = structural.steelFloor(ctx, { floor, layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 0, supports: lower, headerPlies: 2, trimmerPlies: 2 }, design: { ...STEEL, ...settled, connections: { joist_beam: holds(1800, 700) }, combination: "SAMPLE: D + L", loadSource: SAMPLE, steadyPsf: 15, patternPsf: 40, service: { steadyPsf: 0, patternPsf: 40, spanOver: 360, source: SAMPLE } } } as SteelFloorSpec);
    const SR = structural.steelRoof(ctx, { roof, layout: { rafter: "800S162-54", spacingMm: 16 * IN, supports: upper, headerPlies: 2, trimmerPlies: 2, ridge: { size: "800S162-54", plies: 1, postsMm: [] }, ties: { size: "600S162-54" } }, design: { ...STEEL, ...settled, connections: { rafter_wall: holds(1500, 700), rafter_ridge: holds(1500, 700) }, combination: "SAMPLE: D + S", loadSource: SAMPLE, steadyPsf: 12, patternPsf: 25, service: { steadyPsf: 0, patternPsf: 25, spanOver: 240, source: SAMPLE }, uplift: { netPsf: 0, combination: "SAMPLE: no net uplift", source: SAMPLE } } } as SteelRoofSpec);
    const path = structural.gravityTransfer(ctx, { framing: [SF, SR], floorLoads: { dead: { psf: 15, source: SAMPLE }, live: { psf: 40, source: SAMPLE } }, roofLoads: { dead: { psf: 12, source: SAMPLE }, snow: { psf: 25, source: SAMPLE } } });
    // Nothing vertical is typed for a wall: studAxialLb is 0, and the path brings the rest.
    const wall = (wallId: string): SteelWallSpec => ({
      wallId,
      layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 16 * IN, bearing: "bearing", header: "800S162-68", jacks: 1, kings: 1, punchouts: structural.steelPunchouts("standard", "600S162-54"), bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 1220 } },
      design: {
        ...STEEL, combination: "SAMPLE: ASCE 7-22 ASD", loadSource: SAMPLE, trackFuKsi: 65, studAxialLb: 0, transversePsf: 15, servicePsf: 10, spanOver: 360, seat: { gapIn: 0.125, source: SAMPLE },
        takedown: { path, asce7: "2022", ownWeight: { psf: 8, source: SAMPLE }, throughFloor: { availableLb: 5000, source: "SAMPLE: solid blocking under each stud" } },
        bracing: { perStudLb: 200, anchorLb: 3000, stiffnessLbPerIn: 2000, anchored: ["*"], source: SAMPLE }, separately: elsewhere(...WALL_ELSEWHERE),
      },
    });
    const walls = [...lower, ...upper].map((id) => structural.steelWall(ctx, wall(id)));
    const [west, east, westUp, eastUp] = walls;
    if (!west || !east || !westUp || !eastUp) throw new Error("A wall was not framed.");

    const down = structural.gravityTransferOf(ctx, path);
    ctx.report("1. What reaches the footings", down.foundations.map((f) => ({ footing: f.id, dead: f.reaction.dead, live: f.reaction.floorLive, snow: f.reaction.snow })));
    ctx.report("2. What carries what, from the top down", structural.steelSetsOnPath(ctx, path).map((s) => `${s.kind} ${s.set}${s.over.length ? ` under ${s.over.join(", ")}` : ""}`));

    const stud = { studs: ["600S162-33", "600S162-43", "600S162-54"], carries };
    const search: SteelBuildingSearch = {
      sets: {
        [SF]: { joists: ["1000S162-54", "1000S200-68"], spacingsMm: [16 * IN, 24 * IN], carries },
        [west]: { ...stud, headers: ["800S162-54", "800S162-68"] }, [east]: stud, [westUp]: stud, [eastUp]: stud,
      },
      groups: [{ name: "Every wall", sets: walls }],
    };
    const r = structural.optimizeSteelBuilding(ctx, path, search);
    ctx.report("3. Chosen together, one stud for every wall", told(r));
    // The same with nobody saying that what was worked out for these sizes holds for others: open, and nothing is recommended.
    ctx.report("3b. The same with nothing carried over", structural.optimizeSteelBuilding(ctx, path, { sets: { [westUp]: { studs: ["600S162-33"] } } }).why);
    if (!r.recommended) return;
    const p = structural.previewSteelBuilding(ctx, path, r.recommended, search);
    ctx.report("4. What it would change", { weight: lb(p.weightLb), sets: p.sets.map((s) => ({ on: s.host, settings: s.settings, pieces: s.members.changed.length })), footings: p.reactions.map((x) => ({ on: x.label, lb: x.afterLb, left: x.outstanding })), settle: p.outstanding.slice(0, 6) });
    structural.applySteelBuilding(ctx, path, { id: r.recommended, basis: r.basis, search, keep: true });
    ctx.report("5. Compared again from the model", structural.optimizeSteelBuilding(ctx, path).why);
  },
});
