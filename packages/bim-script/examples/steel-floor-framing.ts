// SPDX-License-Identifier: Apache-2.0
/**
 * Three floors framed in cold-formed steel from their outlines, holes, walls and
 * beams, checked from stated loads, then changed.
 *
 * 1. Records: AISI S100-16 and S240-15, SAMPLE ones where the model has none.
 *    Without them the floors are framed and nothing is checked.
 * 2. A 28 ft x 16 ft floor (structural.steelFloor): joists at 16 in over a
 *    girder on posts, rim and band track, a stair hole with its headers,
 *    trimmers and tails, blocking over the walls and strap bridging.
 * 3. An L-shaped floor turned 30 degrees, its joists hung on a flush steel beam
 *    that runs past the inside corner.
 * 4. What is open before the connections, the screws between pairs (pairTies)
 *    and a limit on vibration are stated, and an acceptance
 *    (structural.acceptSteelFloor) that a heavier load makes stale.
 * 5. A wood set on the same floor is refused, and a listed wall that carries
 *    nothing leaves the framing incomplete.
 * 6. A floor with an edge at an angle, and joists run past a
 *    wall to a free end (cantilevers).
 * 7. The first floor saved as parts (structural.saveSteelFloor), and read back.
 *
 * Every load, strength and product is a SAMPLE number.
 *
 * Run it: `npm run example -- steel-floor-framing`.
 */
import { building, defineScript, structural, units, type ScriptContext, type SteelDeckInfo, type SteelFloorSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const IN = 25.4;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const X0 = 1500 * 12;
const Y0 = -600 * 12;
const SAMPLE = "SAMPLE: stated by the engineer for this example";
/** Joist underside: a floor at 10 ft, less a 3/4 in deck and a 10 in joist. */
const UNDER = 120 - 10.75;

type Design = NonNullable<SteelFloorSpec["design"]>;
const design = (livePsf: number, more: Partial<Design> = {}): Design => ({
  method: "ASD", combination: "SAMPLE: D + L", loadSource: SAMPLE, fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 ST50H",
  // The steady load is on every span. The other may sit on any of them, so the worst arrangement is found.
  steadyPsf: 12, patternPsf: livePsf, service: { steadyPsf: 0, patternPsf: livePsf, spanOver: 360, source: "SAMPLE: live load, L/360" },
  bracing: { topIn: "held", bottomIn: 84, source: "SAMPLE: deck screwed to the top flanges, strap below at the middle of each span" },
  carrierBracing: { topIn: 16, bottomIn: 16, source: "SAMPLE: a joist and a clip to the bottom flange at 16 in" },
  ...more,
});
const strength = (availableLb: number, upliftLb: number) => ({ availableLb, upliftLb, source: "SAMPLE: connection calculation, by the project" });
const settled: Partial<Design> = {
  connections: { joist_beam: strength(1800, 600), tail_header: strength(1500, 500), header_trimmer: strength(2500, 800), girder_seat: strength(9000, 3000), post_ends: strength(12_000, 3000) },
  separately: Object.fromEntries((["edges", "supports", "diaphragm", "built_up", "other_loads"] as const).map((k) => [k, `SAMPLE: calculation ${k}`])),
  // Screws through the webs of each pair, and how far one joist may move under a step. The limit is the engineer's.
  pairTies: { spacingIn: 6, gaugeIn: 6, tensionLb: 450, source: "SAMPLE: screw calculation, by the project" },
  vibration: { deflection: { pointLb: 225, mostIn: 0.12 }, source: "SAMPLE: floor criterion, by the project" },
};

/** Screws to buy. How many go at each place is the engineer's; the places come from the framing. */
const at = (perPlace: number) => ({ size: "No. 10-16 x 3/4", perPlace, source: "SAMPLE: connection details, by the project" });
const fasteners: NonNullable<SteelFloorSpec["fasteners"]> = {
  joints: { joist_beam: at(8), tail_header: at(8), header_trimmer: at(12), girder_seat: at(12), post_ends: at(8) },
  pairs: { size: "No. 10-16 x 3/4", source: "SAMPLE: screw calculation, by the project" }, wastePercent: 5,
};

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
  framed: r.complete, engineering: r.engineering, members: r.members.length, punchouts: r.members.reduce((n, m) => n + m.punchoutsMm.length, 0),
  cutList: r.cutList.map((c) => `${c.count} x ${c.designation} ${c.role} at ${Math.round((c.lengthMm / IN) * 16) / 16} in`),
  takeoff: r.takeoff.map((t) => `${t.designation}: ${t.pieces} pieces, ${Math.round(t.lengthMm / 304.8)} ft, ${t.weightLb === null ? "-" : Math.round(t.weightLb)} lb`),
  screws: r.screws.map((x) => `${x.use}: ${x.places} places, ${x.net === null ? "no screw stated" : `${x.net} of ${x.screw}, order ${x.order}`}`),
  checks: r.design.map((d) => `${d.target}: ${d.status}${d.worst === null ? "" : ` at ${d.worst.toFixed(2)}`}, ${d.why}`),
  toSupports: r.supportLoads.map((s) => `${s.id}: ${Math.round(s.mostLb)} lb at most at one place`),
  open: r.unresolved, findings: r.findings.map((f) => `${f.severity}: ${f.message}`),
});

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "beam", "column", "component", "part", "determination"] },
  parameters: {},
  notes: { publicNote: "Frame a rectangular floor on a girder and an L-shaped floor on a flush beam in cold-formed steel, check them to AISI S100-16 from stated SAMPLE loads, and save the first as parts." },
  run(ctx) {
    records(ctx);
    const l1 = building.level(ctx, { name: "Steel Floor Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Steel Floor Level 2", elevation: ft(10) });

    // 2. The rectangular floor. Walls carry it at both ends; G1 carries it at the middle.
    const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
    const wall = (from: readonly [number, number], to: readonly [number, number], place = at) => building.wall(ctx, { level: l1, from: place(...from), to: place(...to), thickness: inch(5.5), height: inch(UNDER) });
    const [west, east] = [wall([2.75, 0], [2.75, 192]), wall([333.25, 0], [333.25, 192])];
    const hole = [at(200, 64), at(200, 104), at(284, 104), at(284, 64)];
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(336, 0), at(336, 192), at(0, 192)], holes: [hole] });
    const layout: SteelFloorSpec["layout"] = {
      joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 0, supports: [west, east], headerPlies: 2, trimmerPlies: 2,
      girders: [{ id: "G1", x: (X0 + 168) * IN, y: (Y0 + 96) * IN, size: "1000S250-97", plies: 2, postsMm: [2, 64, 128, 190].map((v) => v * IN), post: "600S200-68", postPlies: 2, postBaseMm: 0 }],
      blockingAtSupports: true, bridging: { widthIn: 1.5, mils: 43, rowsMm: [84 * IN, 252 * IN] }, coating: "G60 (SAMPLE)",
    };
    const set = structural.steelFloor(ctx, { floor: deck, layout, design: design(40) });
    ctx.report("2. Rectangular floor, before its connections are stated", story(structural.steelFloorOf(ctx, set)));

    // 3. The L-shaped floor, turned 30 degrees. W10 beam B1's top is at the joists' top, so they hang on it.
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    const turned = (xIn: number, yIn: number) => at(620 + xIn * c - yIn * s, xIn * s + yIn * c);
    const [lw, le] = [wall([2.75, 0], [2.75, 216], turned), wall([285.25, 0], [285.25, 120], turned)];
    const beam = building.beam(ctx, { level: l2, from: turned(146, 0), to: turned(146, 216), section: "W10X33", baseOffset: inch(-0.75), mark: "B1" });
    const ell = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [turned(0, 0), turned(288, 0), turned(288, 120), turned(150, 120), turned(150, 216), turned(0, 216)] });
    const second = structural.steelFloor(ctx, { floor: ell, layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 30, supports: [lw, le, beam], bridging: { widthIn: 1.5, mils: 43, rowsMm: [73 * IN, 218 * IN] },
      // The mill's holes, for pipes and wires. None within 24 in of a bearing: check the pattern with its maker.
      punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10, bearingClearIn: 24 } }, design: design(40, settled) });
    ctx.report("3. L-shaped floor on a flush beam", story(structural.steelFloorOf(ctx, second)));

    // 4. Connections and the rest stated, then accepted for these loads only.
    structural.steelFloor(ctx, { floor: deck, layout, design: design(40, settled), fasteners });
    structural.acceptSteelFloor(ctx, set);
    const accepted = structural.steelFloorOf(ctx, set).acceptance;
    structural.steelFloor(ctx, { floor: deck, layout, design: design(50, settled) });
    const heavier = structural.steelFloorOf(ctx, set).acceptance;
    structural.steelFloor(ctx, { floor: deck, layout, design: design(40, settled), fasteners });
    ctx.report("4. Acceptance, and the screws to buy", { screws: story(structural.steelFloorOf(ctx, set)).screws, accepted, heavier, putBack: structural.steelFloorOf(ctx, set).acceptance, engineering: structural.steelFloorOf(ctx, set).engineering });

    // 5. One floor is framed once, in one material; and nothing is guessed where a wall is missing.
    let refused = "";
    try { structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", rimSize: "2x10", spacing: inch(16), direction: 0, supports: [west, east] }); } catch (e) { refused = String(e).replace(/^\w*Error: /, ""); }
    structural.steelFloor(ctx, { floor: deck, layout: { ...layout, supports: [west] }, design: design(40, settled) });
    const missing = structural.steelFloorOf(ctx, set);
    structural.steelFloor(ctx, { floor: deck, layout, design: design(40, settled), fasteners });
    ctx.report("5. Refused, and reported", { woodOnTheSameFloor: refused, eastWallLeftOut: { framed: missing.complete, why: missing.findings.find((f) => f.severity === "error")?.message } });

    // 6. An edge that leans 4 in 12, on a wall that follows it, and joists 24 in past the west wall.
    const lean = (xIn: number, yIn: number) => at(1000 + xIn, yIn);
    const half = 2.75 * Math.hypot(1, 4 / 12);
    const [aw, ae] = [wall([26.75, 0], [26.75, 144], lean), wall([204 - half, 0], [156 - half, 144], lean)];
    const angled = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [lean(0, 0), lean(204, 0), lean(156, 144), lean(0, 144)] });
    const third = structural.steelFloor(ctx, { floor: angled, layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 0, supports: [aw, ae], cantilevers: { [aw]: 48 * IN } }, design: { ...design(40, settled), bracing: { topIn: "held", bottomIn: 84, freeEndHeld: true, source: "SAMPLE: deck on the top flanges, strap below, rim track across the free ends" } } });
    ctx.report("6. An angled edge and a cantilever", story(structural.steelFloorOf(ctx, third)));

    // 7. Saved as parts: each web, flange and lip where the framing was drawn.
    const parts = structural.saveSteelFloor(ctx, set).parts.length;
    const read = structural.steelFloorOf(ctx, set);
    ctx.report("7. Saved", { parts, saved: read.saved, stale: read.stale });
    ctx.label(`Steel floors: ${read.members.length} pieces in the first, engineering ${read.engineering}. SAMPLE values, not for construction.`);
  },
});
