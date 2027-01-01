// SPDX-License-Identifier: Apache-2.0
/**
 * Wood roof framing for a small gable: framed from what an engineer states,
 * checked, saved as parts and inspected, with one rafter designed under the
 * project's NDS Code of Record.
 *
 * A 30 ft x 24 ft gable at 6/12 with 12 in. eaves sits on a south eave beam
 * and north wall at 8 ft. 2x8 rafters at 16 in. bear with a 2 in. heel (a
 * 4 in. seat) and hang on a 3-2x12 ridge beam carried by three 6x6 posts.
 *
 * 1. Frame the roof (structural.frameRoof). It stores only the rafter stock
 *    and spacing, the supports they bear on, the ridge and its posts: nothing is
 *    inferred. Rafters, the ridge beam's pieces and the posts are worked out
 *    from the roof's two planes on every read.
 * 2. Inspect it (structural.roofFraming): planes, members with stable ids,
 *    seats and heels, the schedule, the cut list with pitch, and findings.
 * 3. Design R5-f0 (structural.designRoofMember) with struct.wood_roof_member:
 *    the horizontal span, slope and seat come from the framing; the loads,
 *    their basis (on plan here) and the design values are the engineer's. It
 *    runs only under a confirmed NDS 2018 Code of Record. On a model with
 *    none, this example records a SAMPLE one; on a real project the engineer
 *    confirms the edition and its source.
 * 4. Save the design and the framing (structural.saveWoodDesign,
 *    structural.saveRoofFraming), then read both back.
 *
 * The design values are SAMPLE numbers, not a real species and grade, and the
 * loads are synthetic. Compare every result with the project's own calculations.
 *
 * Run it: `npm run example -- wood-roof-framing`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const X0 = 1050 * 12;
const Y0 = -380 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
// 2x8 at 6/12: plumb depth 7.25 x sqrt(1.25). The roof's underside at the eave edge puts the rafter's bottom
// 2 in. below the supports' top at their outer face, 12 in. in from the edge (6 in. higher there).
const WALL_H = 96;
const BASE = WALL_H + 7.25 * Math.sqrt(1.25) - 2 - 6;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "architecture.roof", "beam", "column", "component", "opening", "slab", "element_type", "organization", "service_catalog", "part", "part_type", "struct.wood_design_record", "determination"] },
  parameters: {},
  notes: { publicNote: "Frame a 30 ft x 24 ft gable roof in 2x8 rafters at 16 in. on a south eave beam, a north wall and a ridge beam on posts; design one rafter under the NDS 2018 Code of Record and save the framing as parts. Sample values; not for construction." },
  run(ctx) {
    const level = building.level(ctx, { name: "RF Level 1", elevation: ft(0) });
    const wall = (yIn: number, height = WALL_H) => building.wall(ctx, { level, from: at(0, yIn), to: at(360, yIn), thickness: inch(5.5), height: inch(height) });
    const strip = (y: number, mark: string) => building.footing(ctx, { level, at: at(180, y), width: inch(384), depth: inch(24), thickness: inch(10), mark });
    const footing = strip(2.75, "South");
    strip(144, "Ridge");
    strip(285.25, "North");
    for (const x of [2.75, 357.25]) {
      building.column(ctx, { level, at: at(x, 2.75), width: inch(5.5), depth: inch(5.5), height: inch(WALL_H - 9.25), columnMaterial: "timber" });
    }
    const south = building.beam(ctx, {
      level, from: at(0, 2.75), to: at(360, 2.75), width: inch(5.5), depth: inch(9.25),
      material: "architecture.wood", baseOffset: inch(WALL_H),
    });
    const north = wall(288 - 2.75);
    const roof = building.roof(ctx, { level, points: [at(0, -12), at(360, -12), at(360, 300), at(0, 300)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(BASE) });

    // 1. The engineer's framing: posts at both gable walls and mid-length, standing on the level.
    const framing = structural.frameRoof(ctx, {
      roof, rafterSize: "2x8", spacing: inch(16), supports: [south, north],
      ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), ft(15), inch(360 - 2.75)], postSize: "6x6", postBase: ft(0) },
      blockingAtSupports: true,
    });

    // 2. What it framed.
    const info = structural.roofFraming(ctx, framing);
    const r5 = info.members.find((m) => m.key === "R5-f0");
    ctx.report("2. Roof framing", {
      complete: info.complete,
      planes: info.planes.map((p) => `${p.id}: ${Math.round(p.slope * 12 * 100) / 100}/12, uphill ${p.uphillDeg} deg`),
      members: info.members.length,
      schedule: info.schedule.map((r) => `${r.count} x ${r.size} ${r.role.replace(/_/g, " ")}, ${Math.round(units.in_(r.totalLength, "ft") * 10) / 10} ft in all`),
      cutList: info.cutList.map((r) => `${r.count} x ${r.size} ${r.role.replace(/_/g, " ")} @ ${Math.round(units.in_(r.length, "in") * 8) / 8} in., ${Math.round(r.slope * 12 * 100) / 100}/12`),
      r5: r5 && { bearsOn: r5.bearsOn, heelIn: r5.heel && units.in_(r5.heel, "in"), seatIn: r5.seats && units.in_(r5.seats[0], "in"), spanFt: r5.span && Math.round(units.in_(r5.span, "ft") * 1000) / 1000 },
      findings: info.findings.map((f) => `${f.severity}: ${f.message}`),
    });
    if (!info.complete) {
      ctx.label("Roof framing incomplete: see the findings");
      return;
    }

    // Follow the eave reactions through the two timber posts to their strip footing.
    const transfer = structural.gravityTransfer(ctx, {
      framing: [framing], roofLoads: { dead: { psf: 12, source: "Sample dead load" }, roofLive: { psf: 20, source: "Sample roof live load" } },
    });
    const path = structural.gravityTransferOf(ctx, transfer);
    const beam = path.members.find(m => m.id === south);
    const stripLoad = path.foundations.find(f => f.id === footing);
    ctx.report("Eave beam gravity path", {
      complete: path.complete, beam: south, posts: beam?.on, footing, from: stripLoad?.from,
      deadLb: stripLoad && Math.round(units.in_(stripLoad.reaction.dead, "lbf")),
      residualN: units.in_(path.equilibrium.residual.dead, "N"), missing: path.missing.length, handedOff: path.handedOff.length,
    });

    // 3. The NDS edition: only a model with no NDS record gets the SAMPLE one.
    const before = structural.ndsCodeOfRecord(ctx);
    if (!before.ok && before.state === "missing") {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-nds-sample-roof", subject: { kind: "model" }, key: "code_of_record.structural.nds",
        title: "Structural Code of Record — NDS 2018 (SAMPLE)", value: "NDS 2018",
        inputs: [{ key: "instrument", value: "NDS" }, { key: "edition", value: "2018" }, { key: "source_reference", value: "SAMPLE record for the wood roof example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no NDS Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-23T00:00:00Z", edition: "2018", confidence: "low",
      });
    }
    // 12 psf dead and 20 psf roof live on plan, 16 in. apart. SAMPLE design values.
    const design = structural.designRoofMember(ctx, {
      framing, member: "R5-f0",
      // R5 hangs on the ridge beam: the framing gives its plate seat, and this is a SAMPLE hanger's.
      bearing_seat_in: 2,
      load_basis: "horizontal", dead_plf: 16, live_plf: 26.67,
      load_source: "SAMPLE: 12 psf dead and 20 psf roof live on plan, 16 in. spacing",
      material: "sawn_lumber", fb_psi: 900, fv_psi: 180, fc_perp_psi: 625, e_psi: 1_600_000, emin_psi: 580_000,
      design_value_source: "SAMPLE numbers for the worked example, not a real species or grade",
      size_factor: 1.2, repetitive_member: true, compression_edge: "continuously_braced",
      live_deflection_limit: 240, total_deflection_limit: 180,
    });
    ctx.report("3. R5-f0 design", {
      member: design.memberKey, status: design.status, governing: design.governing, maxUtilisation: design.maxUtilisation, missing: design.missing,
      fromTheFraming: { horizontalSpanFt: design.input.horizontal_span_ft, slope: design.input.slope, seatIn: design.input.bearing_seat_in },
      alongTheSlope: { spanFt: design.values.sloped_span_ft, momentLbFt: design.values.max_moment, fbPsi: design.values.fb },
    });

    // 4. Save the design and the framing, then read them back.
    if (design.status !== "incomplete") structural.saveWoodDesign(ctx, design, { revision: "A", savedAt: "2026-12-23" });
    const saved = structural.saveRoofFraming(ctx, framing);
    const after = structural.roofFraming(ctx, framing);
    ctx.report("4. Saved", {
      parts: saved.parts.length, saved: after.saved, stale: after.stale,
      designs: structural.woodDesigns(ctx, framing).map((d) => ({ member: d.memberKey, status: d.status, codeOfRecord: d.codeOfRecord, stale: d.stale })),
    });
    ctx.label(`Roof framed: ${info.members.length} members saved as parts; R5-f0 ${design.status}. Sample values, not for construction.`);
  },
});
