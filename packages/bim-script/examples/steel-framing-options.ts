// SPDX-License-Identifier: Apache-2.0
/**
 * Lighter cold-formed steel framing: a wall, a floor and a gable roof, each
 * compared among the sections, spacings and other choices the engineer lists.
 *
 * 1. Each is framed and checked first, as it stands.
 * 2. structural.optimizeSteelFraming makes the combinations, lays each one out
 *    in full and weighs all of its steel, then checks them by AISI S100-16 from
 *    the lightest up. It says what passes, what fails and why, what is left
 *    open, and whether it looked at everything. Nothing in the model changes.
 * 3. Loads go with the geometry by themselves. A connection's strength, bracing
 *    or a calculation done elsewhere doesn't: carries.evidence is the engineer's
 *    word on which of them hold for which choices, and why. What it doesn't cover
 *    stays incomplete. Here the connections hold in steel of 54 mil or more.
 * 4. structural.previewSteelFraming shows what one of them would change.
 * 5. structural.applySteelFraming puts one on, and only one that passes. keep
 *    stores the choices, so a schedule can compare them again from the model
 *    (structural.keepSteelFramingSearch does that by itself).
 *
 * It looks for the least steel in one wall, floor or roof. It prices nothing,
 * and doesn't look at what the reactions do to what is underneath.
 *
 * Every load, strength and source is a SAMPLE.
 *
 * Run it: `npm run example -- steel-framing-options`.
 */
import { building, defineScript, structural, units, type SteelFloorSpec, type SteelFramingComparison, type SteelRoofSpec, type SteelWallSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const IN = 25.4;
const X0 = 1500 * 12;
const Y0 = -640 * 12;
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const at = (dx: number) => (xIn: number, yIn: number) => ({ x: inch(X0 + dx + xIn), y: inch(Y0 + yIn) });
const elsewhere = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, `SAMPLE: calculation ${k}`]));
const holds = (availableLb: number, upliftLb: number) => ({ availableLb, upliftLb, source: SAMPLE });
/** Thin sections are usually stocked at 33 ksi. Each that can be had stronger is confirmed by itself, with its grade and a source. */
const ordered = (...sections: string[]) => sections.map((section) => ({ section, fyKsi: 50, fuKsi: 65, source: "SAMPLE: supplier's quote 12, item by item" }));
const FOR_ALL = "SAMPLE: worked out for every size and spacing listed";
const SCREWS = "SAMPLE: the same screws and hangers fit the sizes named";
const WALL_ELSEWHERE = ["connections", "anchorage", "top_track", "opening_track", "header_ends", "uplift", "lateral"];
const DECK_ELSEWHERE = ["edges", "supports", "diaphragm", "built_up", "uplift", "other_loads", "vibration"];
const separately = (keys: readonly string[]) => keys.map((k) => `separately.${k}`);
/** What is stated for each as it stands and holds for other choices too: which, for which of them, and why. */
const wallCarries = { studLoad: "SAMPLE: joists at 12 in bear on the top track, so the load is spread along the wall", steel: ordered("600S162-33", "600T125-33", "600S162-43", "600T125-43"), evidence: [{ of: ["bracing", ...separately(WALL_ELSEWHERE)], for: "listed" as const, why: FOR_ALL }] };
const deckCarries = (connections: readonly string[], sections: Readonly<Record<string, readonly string[] | { readonly leastMils: number }>>) => ({
  evidence: [{ of: ["bracing", "carrier_bracing", "pair_ties", ...separately(DECK_ELSEWHERE)], for: "listed" as const, why: FOR_ALL }, { of: connections, for: sections, why: SCREWS }],
});
const STEEL = { method: "ASD", fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H", loadSource: SAMPLE } as const;
/** All of what each needs beside its members, settled, so that what is left is the framing's own. */
const deckSettled = {
  bracing: { topIn: "held", bottomIn: "held", source: SAMPLE }, carrierBracing: { topIn: 16, bottomIn: 16, source: SAMPLE }, pairTies: { spacingIn: 6, gaugeIn: 6, tensionLb: 1000, source: SAMPLE },
  connections: { joist_beam: holds(1800, 600), tail_header: holds(1500, 500), header_trimmer: holds(2500, 800), girder_seat: holds(9000, 3000), rafter_wall: holds(1500, 700), rafter_ridge: holds(1500, 700), post_ends: holds(12_000, 3000) },
  separately: elsewhere(...DECK_ELSEWHERE),
} as const;

const told = (r: SteelFramingComparison) => ({
  outcome: r.why, searched: r.searched.said,
  now: `${r.current.standing}, ${Math.round(r.current.amounts.weightLb ?? 0)} lb`,
  choices: r.candidates.map((c) => `${c.label}: ${c.standing}, ${Math.round(c.amounts.weightLb ?? 0)} lb, ${c.amounts.members} pieces, ${c.amounts.sections} sections${c.governs ? `, ${c.governs.target} ${c.governs.check} at ${c.governs.ratio.toFixed(2)}` : ""}${c.reasons[0] ? `. ${c.reasons[0]}` : ""}`),
  close: r.close.map((c) => `${Math.round(c.heavierLb)} lb heavier: ${c.differs.join(", ")}`), stops: r.stops,
});

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "beam", "column", "component", "part", "determination", "architecture.roof"] },
  parameters: {},
  notes: { publicNote: "Compare lighter cold-formed steel framing for a wall, a floor and a gable roof from stated SAMPLE loads, preview each choice, and put the lightest that passes on the wall and the roof." },
  run(ctx) {
    for (const [key, instrument, edition, name] of [["aisi_s100", "AISI S100", "2016", "AISI S100-16"], ["aisi_s240", "AISI S240", "2015", "AISI S240-15"]] as const) {
      const has = ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === `code_of_record.structural.${key}`);
      if (!has) ctx.edit({
        type: "record_determination", determinationId: `det-code-structural-${key}-sample`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record: ${name} (SAMPLE)`, value: name,
        inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low",
      });
    }
    const l1 = building.level(ctx, { name: "Steel Options Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Steel Options Level 2", elevation: ft(10) });

    // A 20 ft wall with a door. The wind on it governs the studs beside the door.
    const w = at(0);
    const wall = building.wall(ctx, { level: l1, from: w(0, 0), to: w(240, 0), thickness: inch(6.125), height: ft(9) });
    building.wallOpening(ctx, { wall, along: ft(10), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" });
    const wallSpec: SteelWallSpec = {
      wallId: wall,
      layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 16 * IN, bearing: "bearing", header: "800S162-54", jacks: 1, kings: 1, punchouts: structural.steelPunchouts("standard", "600S162-54"), bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 48 * IN } },
      design: {
        ...STEEL, combination: "SAMPLE: D + 0.6W", trackFuKsi: 65, studAxialLb: 100, transversePsf: 35, servicePsf: 35, spanOver: 360, headerPlf: { "*": 200 }, headerServicePlf: { "*": 200 }, seat: { gapIn: 0.125, source: SAMPLE },
        bracing: { perStudLb: 200, anchorLb: 3000, stiffnessLbPerIn: 2000, anchored: ["*"], source: SAMPLE }, separately: elsewhere(...WALL_ELSEWHERE),
      },
    };
    const wallSet = structural.steelWall(ctx, wallSpec);
    const wallSearch = { studs: { from: "generic" as const }, spacingsMm: [12 * IN, 16 * IN, 24 * IN], carries: wallCarries };
    const forWall = structural.optimizeSteelFraming(ctx, wallSet, wallSearch);
    ctx.report("1. Wall", told(forWall));
    // Nobody saying that the load is spread along the wall leaves a wider spacing open, never passed.
    ctx.report("1b. The same with nothing carried over", told(structural.optimizeSteelFraming(ctx, wallSet, { ...wallSearch, carries: undefined, most: { checked: 3 } })));
    if (forWall.recommended) {
      const p = structural.previewSteelFraming(ctx, wallSet, forWall.recommended, wallSearch);
      ctx.report("1c. What it would change", { settings: p.settings, weightLb: p.weightLb, added: p.members.added.length, removed: p.members.removed.length, changed: p.members.changed.length, reactions: p.reactions, settle: p.outstanding });
      structural.applySteelFraming(ctx, wallSet, { id: forWall.recommended, basis: forWall.basis, search: wallSearch, keep: true });
      ctx.report("1d. Compared again from the model", structural.optimizeSteelFraming(ctx, wallSet).why);
    }

    // A 16 ft x 12 ft floor with a hole. What it has now is the lightest of these that passes.
    const f = at(420);
    const under = 120 - 10.75;
    const ends = [2.75, 189.25].map((x) => building.wall(ctx, { level: l1, from: f(x, 0), to: f(x, 144), thickness: inch(5.5), height: inch(under) }));
    const floor = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [f(0, 0), f(192, 0), f(192, 144), f(0, 144)], holes: [[f(120, 48), f(120, 84), f(168, 84), f(168, 48)]] });
    const floorSpec: SteelFloorSpec = {
      floor, layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 0, supports: ends, headerPlies: 2, trimmerPlies: 2 },
      design: { ...STEEL, ...deckSettled, combination: "SAMPLE: D + L", steadyPsf: 15, patternPsf: 40, service: { steadyPsf: 0, patternPsf: 40, spanOver: 360, source: SAMPLE } },
    };
    const floorSet = structural.steelFloor(ctx, floorSpec);
    const floorSearch = { joists: ["1000S162-43", "1000S162-54", "1000S162-68"], spacingsMm: [12 * IN, 16 * IN, 24 * IN], carries: deckCarries(["joist_beam", "tail_header", "header_trimmer"], { joist: { leastMils: 54 }, rim: { leastMils: 54 } }), stockLengthsMm: [240 * IN, 288 * IN] };
    ctx.report("2. Floor", told(structural.optimizeSteelFraming(ctx, floorSet, floorSearch)));
    structural.keepSteelFramingSearch(ctx, floorSet, floorSearch);

    // A 30 ft x 24 ft gable at 6/12: rafters, their spacing and the ridge together.
    const r = at(720);
    const eaves = [2.75, 285.25].map((y) => building.wall(ctx, { level: l1, from: r(0, y), to: r(360, y), thickness: inch(5.5), height: inch(96) }));
    const roof = building.roof(ctx, { level: l1, points: [r(0, -12), r(360, -12), r(360, 300), r(0, 300)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(96 + 8 * Math.sqrt(1.25) - 6) });
    const roofSpec: SteelRoofSpec = {
      roof, layout: { rafter: "800S162-54", spacingMm: 24 * IN, supports: eaves, headerPlies: 2, trimmerPlies: 2, ridge: { size: "1200S250-97", plies: 2, postsMm: [2.75, 180, 357.25].map((x) => x * IN), post: "600S250-97", postPlies: 2, postBaseMm: 0 } },
      design: { ...STEEL, ...deckSettled, combination: "SAMPLE: D + S", steadyPsf: 12, patternPsf: 25, service: { steadyPsf: 0, patternPsf: 25, spanOver: 240, source: SAMPLE }, uplift: { netPsf: 10, combination: "SAMPLE: 0.6D + 0.6W", source: SAMPLE } },
    };
    const roofSet = structural.steelRoof(ctx, roofSpec);
    const roofSearch = { rafters: { from: "generic" as const }, spacingsMm: [16 * IN, 24 * IN], ridge: { sizes: ["1200S250-97", "1200S250-68", "1000S250-97"] }, carries: deckCarries(["rafter_wall", "rafter_ridge", "girder_seat", "post_ends"], { rafter: { leastMils: 54 }, ridge: ["1200S250-97", "1000S250-97"] }) };
    const forRoof = structural.optimizeSteelFraming(ctx, roof, roofSearch);
    ctx.report("3. Roof", told(forRoof));
    if (forRoof.recommended) structural.applySteelFraming(ctx, roofSet, { id: forRoof.recommended, basis: forRoof.basis, search: roofSearch, keep: true });
  },
});
