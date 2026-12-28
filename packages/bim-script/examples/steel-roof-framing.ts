// SPDX-License-Identifier: Apache-2.0
/**
 * Roofs framed in cold-formed steel from their planes, alone and where they
 * meet in valleys.
 *
 * 1. Records: AISI S100-16 and S240-15, SAMPLE ones where the model has none.
 *    Without them the roofs are framed and nothing is checked.
 * 2. A 30 ft x 24 ft gable at 6 in 12 (structural.steelRoof): rafters at 24 in
 *    clipped to the eave walls and hung on a ridge beam that stands on posts.
 * 3. A hip roof on four walls: hips of two sections, jacks hung on them, and a
 *    ridge on posts.
 * 4. A shed roof at 3 in 12 with a skylight: headers, trimmers and tails, and
 *    strap bridging along the slope.
 * 5. Uplift: the wall clips stay open until both their strengths are stated,
 *    then the roof is accepted (structural.acceptSteelRoof) and a bigger uplift
 *    makes that stale.
 * 6. Snow on one side of the gable (cases) and a drift by a wall (placed): each
 *    check keeps its worst case, and a load off the roof is reported.
 * 7. Two gables that cross: a valley member up each valley carries the jacks of
 *    both roofs, and the wing's ridge hangs on the main one (joined, valley).
 *    Left out, valley is asked for and the roof can't be saved.
 * 8. A small gable built over a larger roof on track laid flat along the
 *    valleys: its load reaches the rafters under them.
 * 9. A gable whose ridge carries nothing: the rafters lean on each other, and
 *    ties on the walls (ties) hold their feet, down and under uplift.
 *
 * A steel rafter is never notched over the wall. It stays whole and a clip or a
 * stiffened seat carries it, which the engineer states.
 *
 * Every load, strength and product is a SAMPLE number.
 *
 * Run it: `npm run example -- steel-roof-framing`.
 */
import { building, defineScript, structural, units, type ScriptContext, type SteelDeckInfo, type SteelRoofSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const IN = 25.4;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const X0 = 1500 * 12;
const Y0 = -700 * 12;
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const WALL = 96;
/** An 8 in rafter at 6 in 12, measured plumb. */
const PLUMB = 8 * Math.sqrt(1.25);

type Design = NonNullable<SteelRoofSpec["design"]>;
const strength = (availableLb: number, upliftLb: number) => ({ availableLb, upliftLb, source: "SAMPLE: connection calculation, by the project" });
const connections: Design["connections"] = {
  rafter_wall: strength(1500, 700), rafter_ridge: strength(1200, 600), rafter_hip: strength(900, 450), rafter_valley: strength(900, 450), valley_wall: strength(4000, 1500), valley_ridge: strength(4000, 1500), valley_plate: strength(900, 450), ridge_ridge: strength(6000, 2000), tie_rafter: strength(1500, 700), hip_wall: strength(2500, 1000), hip_ridge: strength(2500, 1000), girder_seat: strength(9000, 3000), post_ends: strength(12_000, 4000),
  tail_header: strength(1200, 600), header_trimmer: strength(1800, 800),
};
const design = (upliftPsf: number, more: Partial<Design> = {}): Design => ({
  method: "ASD", combination: "SAMPLE: D + S", loadSource: SAMPLE, fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H",
  steadyPsf: 12, patternPsf: 20, service: { steadyPsf: 0, patternPsf: 20, spanOver: 240, source: "SAMPLE: snow, L/240" },
  // Net load off the roof, in its own combination. It bends the rafters the other way, so the bottom flange is what buckles.
  uplift: { netPsf: upliftPsf, combination: "SAMPLE: 0.6D + 0.6W", source: SAMPLE },
  bracing: { topIn: "held", bottomIn: 48, freeEndHeld: true, source: "SAMPLE: deck on the top flanges, strap below, fascia track at the eave" },
  carrierBracing: { topIn: 24, bottomIn: 24, freeEndHeld: true, source: "SAMPLE: a rafter each side at 24 in, clipped top and bottom" },
  ...more,
});
const settled: Partial<Design> = { connections, separately: Object.fromEntries((["edges", "supports", "diaphragm", "built_up", "uplift", "other_loads"] as const).map((k) => [k, `SAMPLE: calculation ${k}`])) };

function records(ctx: ScriptContext): void {
  for (const [key, instrument, edition, name] of [["aisi_s100", "AISI S100", "2016", "AISI S100-16"], ["aisi_s240", "AISI S240", "2015", "AISI S240-15"]] as const) {
    const has = ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === `code_of_record.structural.${key}`);
    if (!has) ctx.edit({
      type: "record_determination", determinationId: `det-code-structural-${key}-sample`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record: ${name} (SAMPLE)`, value: name,
      inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
      reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low",
    });
  }
}
const story = (r: SteelDeckInfo) => ({
  framed: r.complete, engineering: r.engineering, members: r.members.length,
  cutList: r.cutList.map((c) => `${c.count} x ${c.designation} ${c.role} at ${Math.round((c.lengthMm / IN) * 16) / 16} in${c.slope ? `, ${+(c.slope * 12).toFixed(2)} in 12` : ""}`),
  checks: r.design.map((d) => `${d.target}: ${d.status}${d.worst === null ? "" : ` at ${d.worst.toFixed(2)}`}, ${d.why}`),
  toSupports: r.supportLoads.map((s) => `${s.id}: ${Math.round(s.mostLb)} lb down and ${Math.round(s.upliftLb)} lb up at most at one place`),
  open: r.unresolved, findings: r.findings.map((f) => `${f.severity}: ${f.message}`),
});

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "beam", "column", "component", "part", "determination", "architecture.roof"] },
  parameters: {},
  notes: { publicNote: "Frame a gable, a hip and a shed roof in cold-formed steel, check them to AISI S100-16 from stated SAMPLE loads and uplift, and frame roofs that meet in valleys." },
  run(ctx) {
    records(ctx);
    const l1 = building.level(ctx, { name: "Steel Roof Level 1", elevation: ft(0) });
    const at = (dx: number) => (xIn: number, yIn: number) => ({ x: inch(X0 + dx + xIn), y: inch(Y0 + yIn) });
    const walls = (p: ReturnType<typeof at>, ends: readonly (readonly [number, number, number, number, number])[]) => ends.map(([x0, y0, x1, y1, h]) => building.wall(ctx, { level: l1, from: p(x0, y0), to: p(x1, y1), thickness: inch(5.5), height: inch(h) }));
    // The roof's underside at the eave edge, 12 in outside the wall, so each rafter's underside meets the wall's outer face at its top.
    const baseOffset = inch(WALL + PLUMB - 6);

    // 2. The gable.
    const g = at(0);
    const eaves = walls(g, [[0, 2.75, 360, 2.75, WALL], [0, 285.25, 360, 285.25, WALL]]);
    const gable = building.roof(ctx, { level: l1, points: [g(0, -12), g(360, -12), g(360, 300), g(0, 300)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset });
    const gableLayout: SteelRoofSpec["layout"] = {
      rafter: "800S162-54", spacingMm: 24 * IN, supports: eaves, blockingAtSupports: true, bridging: { widthIn: 1.5, mils: 43, rowsMm: [56 * IN, 98 * IN] },
      ridge: { size: "1200S250-97", plies: 2, postsMm: [2.75, 120, 240, 357.25].map((v) => v * IN), post: "600S250-97", postPlies: 2, postBaseMm: 0 },
    };
    const set = structural.steelRoof(ctx, { roof: gable, layout: gableLayout, design: design(12) });
    ctx.report("2. Gable roof, before its connections are stated", story(structural.steelRoofOf(ctx, set)));

    // 3. The hip roof.
    const h = at(480);
    const ring = walls(h, [[0, 2.75, 360, 2.75, WALL], [0, 285.25, 360, 285.25, WALL], [2.75, 0, 2.75, 288, WALL], [357.25, 0, 357.25, 288, WALL]]);
    const hip = building.roof(ctx, { level: l1, points: [h(-12, -12), h(372, -12), h(372, 300), h(-12, 300)], form: "hip", slopeRise: 0.5, thickness: inch(1), baseOffset });
    const hipSet = structural.steelRoof(ctx, {
      roof: hip, design: design(12, settled),
      layout: { rafter: "800S162-54", spacingMm: 24 * IN, supports: ring, bridging: { widthIn: 1.5, mils: 43, rowsMm: [56 * IN, 98 * IN] }, hip: { size: "800S250-97", plies: 2 }, ridge: { size: "1200S250-97", plies: 2, postsMm: [2 * IN, 70 * IN], post: "600S250-97", postPlies: 2, postBaseMm: 0 } },
    });
    ctx.report("3. Hip roof", story(structural.steelRoofOf(ctx, hipSet)));

    // 4. The shed roof, between a low and a high wall.
    const s = at(960);
    const plumb = 10 * Math.sqrt(1 + 0.25 ** 2);
    const base = WALL + plumb - 3;
    const lowHigh = walls(s, [[0, 2.75, 192, 2.75, WALL], [0, 141.25, 192, 141.25, base + 0.25 * 150.5 - plumb]]);
    const shed = building.roof(ctx, { level: l1, points: [s(0, -12), s(192, -12), s(192, 144), s(0, 144)], form: "shed", slopeRise: 0.25, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(base), holes: [[s(64, 48), s(96, 48), s(96, 96), s(64, 96)]] });
    const shedSet = structural.steelRoof(ctx, {
      roof: shed, design: design(12, settled),
      layout: { rafter: "1000S162-54", spacingMm: 16 * IN, supports: lowHigh, headerPlies: 2, trimmerPlies: 2, bridging: { widthIn: 1.5, mils: 43, rowsMm: [56 * IN, 102 * IN] } },
    });
    ctx.report("4. Shed roof with a skylight", story(structural.steelRoofOf(ctx, shedSet)));

    // 5. The gable's connections stated, then accepted for these loads only.
    structural.steelRoof(ctx, { roof: gable, layout: gableLayout, design: design(12, settled) });
    structural.acceptSteelRoof(ctx, set);
    const accepted = structural.steelRoofOf(ctx, set).acceptance;
    structural.steelRoof(ctx, { roof: gable, layout: gableLayout, design: design(20, settled) });
    const windier = structural.steelRoofOf(ctx, set).acceptance;
    structural.steelRoof(ctx, { roof: gable, layout: gableLayout, design: design(12, settled) });
    ctx.report("5. Acceptance", { accepted, windier, putBack: structural.steelRoofOf(ctx, set).acceptance, engineering: structural.steelRoofOf(ctx, set).engineering });

    // 6. Unbalanced snow by roof plane, and a drift that falls away from the west end, in that case only.
    const plan = (xIn: number, yIn: number) => ({ x: (X0 + xIn) * IN, y: (Y0 + yIn) * IN });
    const snow: Partial<Design> = {
      ...settled,
      cases: [{ id: "UNB", label: "Unbalanced snow", planes: { f0: { steadyPsf: 12, patternPsf: 32, service: { patternPsf: 32 } }, f1: { steadyPsf: 12, patternPsf: 6, service: { patternPsf: 6 } } }, source: SAMPLE }],
      placed: [{ id: "DRIFT", area: [plan(0, -12), plan(96, -12), plan(96, 300), plan(0, 300)], pattern: 25, taper: { from: plan(0, 0), to: plan(96, 0) }, cases: ["UNB"], source: SAMPLE }],
    };
    structural.steelRoof(ctx, { roof: gable, layout: gableLayout, design: design(12, snow) });
    const snowy = structural.steelRoofOf(ctx, set);
    ctx.report("6. Snow on one side, with a drift", { engineering: snowy.engineering, checks: snowy.design.map((d) => `${d.target}: ${d.status}${d.worst === null ? "" : ` at ${d.worst.toFixed(2)}`}, ${d.why}`), acceptance: snowy.acceptance });
    structural.steelRoof(ctx, { roof: gable, layout: gableLayout, design: design(12, settled) });

    // 7. Two gables that cross. The wing's roof is drawn up to the main ridge, and frames with the main one.
    const c = at(1260);
    const crossWalls = walls(c, [[0, 285.25, 480, 285.25, WALL], [0, 2.75, 125.5, 2.75, WALL], [402.5, 2.75, 480, 2.75, WALL], [122.75, -120, 122.75, 0, WALL], [405.25, -120, 405.25, 0, WALL]]);
    const over = { level: l1, form: "gable" as const, slopeRise: 0.5, thickness: inch(1), baseOffset };
    const main = building.roof(ctx, { ...over, points: [c(0, -12), c(480, -12), c(480, 300), c(0, 300)], slopeDirectionDeg: 90 });
    const wing = building.roof(ctx, { ...over, points: [c(108, -120), c(420, -120), c(420, 144), c(108, 144)], slopeDirectionDeg: 0 });
    const ridge = { size: "1200S250-118", plies: 2 as const, post: "600S250-97", postPlies: 2 as const, postBaseMm: 0 };
    const crossLayout: SteelRoofSpec["layout"] = { rafter: "800S162-54", spacingMm: 16 * IN, supports: crossWalls, joined: [wing], ridge: { ...ridge, postsMm: [2.75, 132, 264, 370, 477.25].map((v) => v * IN), postsBy: { RB2: [2.75 * IN] } } };
    const crossSet = structural.steelRoof(ctx, { roof: main, layout: crossLayout });
    let refused = "";
    try { structural.saveSteelRoof(ctx, crossSet); } catch (e) { refused = String(e).replace(/^\w*Error: /, ""); }
    structural.steelRoof(ctx, { roof: main, layout: { ...crossLayout, valley: { kind: "rafters", size: "800S250-97", plies: 2 } }, design: design(12, settled) });
    ctx.report("7. Two gables that cross", { withoutValley: refused, ...story(structural.steelRoofOf(ctx, crossSet)) });

    // 8. A gable over a door, built over the main roof.
    const o = at(1860);
    const doorWalls = walls(o, [[0, 2.75, 288, 2.75, WALL], [0, 285.25, 288, 285.25, WALL]]);
    const under = building.roof(ctx, { ...over, points: [o(0, -12), o(288, -12), o(288, 300), o(0, 300)], slopeDirectionDeg: 90 });
    const small = building.roof(ctx, { ...over, points: [o(84, -12), o(204, -12), o(204, 60), o(84, 60)], slopeDirectionDeg: 0 });
    const overbuilt = structural.steelRoof(ctx, {
      roof: under, design: design(12, settled),
      layout: { rafter: "800S162-54", spacingMm: 16 * IN, supports: doorWalls, joined: [small], valley: { kind: "overbuilt", size: "600T125-54" }, ridge: { ...ridge, postsMm: [2.75, 144, 285.25].map((v) => v * IN), postsBy: { RB2: [2.75 * IN] } } },
    });
    ctx.report("8. A gable built over another roof", story(structural.steelRoofOf(ctx, overbuilt)));
    // 9. A gable on ties. Nothing stands under its ridge.
    const t = at(2400);
    const garageWalls = walls(t, [[0, 2.75, 240, 2.75, WALL], [0, 237.25, 240, 237.25, WALL]]);
    const garage = building.roof(ctx, { ...over, points: [t(0, -12), t(240, -12), t(240, 252), t(0, 252)], slopeDirectionDeg: 90 });
    const tied = structural.steelRoof(ctx, {
      roof: garage, design: design(12, { ...settled, separately: { ...settled.separately, ties: "SAMPLE: calculation ties" } }),
      layout: { rafter: "800S162-54", spacingMm: 24 * IN, supports: garageWalls, ties: { size: "800S162-54", netAreaIn2: 0.5 }, ridge: { size: "1000S162-54", plies: 1 } },
    });
    ctx.report("9. A gable on rafter ties", story(structural.steelRoofOf(ctx, tied)));
    ctx.label(`Steel roofs: ${structural.steelRoofs(ctx).reduce((n, r) => n + r.members.length, 0)} pieces in six sets. SAMPLE values, not for construction.`);
  },
});
