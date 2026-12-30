// SPDX-License-Identifier: Apache-2.0
/**
 * Wood floor framing for a small upper floor with a stair hole: framed from
 * what an engineer states, checked, saved as parts and inspected, with one
 * joist designed under the project's NDS Code of Record.
 *
 * A 16 ft x 12 ft deck on Level 2 (12 ft up) bears on two 2x6 walls and a
 * 3-2x10 girder on two 4x4 posts and a lower end wall. A 4 ft x 3 ft hole is cut in the deck.
 *
 * 1. Frame the floor (structural.frameFloor). It stores only the joist stock,
 *    spacing and direction, the walls the joists bear on, the girder and its
 *    posts, the plies at holes and the blocking: nothing is inferred. Rims,
 *    bands, joists, the hole's headers and trimmers, the tail joists, the
 *    girder plies, the posts and the blocking are worked out from the floor.
 * 2. Inspect it (structural.floorFraming): members with stable ids, the
 *    schedule, the cut list and what could not be framed.
 * 3. Design J1 (structural.designFloorMember) with struct.wood_floor_member:
 *    the span and bearing come from the framing; the loads and the design
 *    values are the engineer's. It runs only under a confirmed NDS 2018 Code
 *    of Record. On a model with none, this example records a SAMPLE one; on a
 *    real project the engineer confirms the edition and its source.
 * 4. Save the design and the framing (structural.saveWoodDesign,
 *    structural.saveFloorFraming), then read both back.
 *
 * The design values are SAMPLE numbers, not a real species and grade, and the
 * loads are synthetic. Compare every result with the project's own calculations.
 *
 * Run it: `npm run example -- wood-floor-framing`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "slab", "beam", "component", "part", "struct.wood_design_record", "determination"] },
  parameters: {},
  notes: { publicNote: "Frame a 16 ft x 12 ft upper floor in wood round a stair hole, on two walls and a girder on posts and an end wall; design one joist under the NDS 2018 Code of Record and save the framing as parts. Sample values; not for construction." },
  run(ctx) {
    // Away from anything else, so it also runs on a model that already has a building (the Showcase).
    const at = (x: number, y: number) => ({ x: ft(1000 + x), y: ft(-380 + y) });
    const l1 = building.level(ctx, { name: "FF Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "FF Level 2", elevation: ft(12) });
    // The walls' tops are the joists' underside: 12 ft less the 3/4 in. deck and the 9-1/4 in. 2x10.
    const wall = (xIn: number) => building.wall(ctx, { level: l1, from: { x: inch(12_000 + xIn), y: ft(-380) }, to: { x: inch(12_000 + xIn), y: ft(-368) }, thickness: inch(5.5), height: inch(134) });
    const west = wall(2.75);
    const east = wall(192 - 2.75);
    // The north wall sits another 9-1/4 in. down, at the bottom of the dropped girder.
    const north = building.wall(ctx, { level: l1, from: at(6, 12 - 4 / 12), to: at(10, 12 - 4 / 12), thickness: inch(8), height: inch(124.75) });
    const floor = building.floor(ctx, {
      level: l2, thickness: inch(0.75),
      points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)],
      holes: [[at(10, 4), at(10, 7), at(14, 7), at(14, 4)]],
    });

    // 1. The engineer's framing.
    const framing = structural.frameFloor(ctx, {
      floor, joistSize: "2x10", spacing: inch(16), direction: 0, supports: [west, east, north],
      girders: [{ id: "G1", through: at(8, 6), size: "3-2x10", posts: [ft(0), ft(6)], postSize: "4x4", postBaseBelowJoists: inch(143.25) }],
      headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true,
    });

    // 2. What it framed.
    const info = structural.floorFraming(ctx, framing);
    ctx.report("2. Floor framing", {
      complete: info.complete,
      members: info.members.length,
      schedule: info.schedule.map((r) => `${r.count} x ${r.size} ${r.role.replace(/_/g, " ")}, ${Math.round(units.in_(r.totalLength, "ft") * 10) / 10} ft in all`),
      cutList: info.cutList.map((r) => `${r.count} x ${r.size} ${r.role.replace(/_/g, " ")} @ ${Math.round(units.in_(r.length, "in") * 8) / 8} in.`),
      findings: info.findings.map((f) => `${f.severity}: ${f.message}`),
    });
    if (!info.complete) {
      ctx.label("Floor framing incomplete: see the findings");
      return;
    }

    // 3. The NDS edition: only a model with no NDS record gets the SAMPLE one.
    const before = structural.ndsCodeOfRecord(ctx);
    if (!before.ok && before.state === "missing") {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-nds-sample", subject: { kind: "model" }, key: "code_of_record.structural.nds",
        title: "Structural Code of Record — NDS 2018 (SAMPLE)", value: "NDS 2018",
        inputs: [{ key: "instrument", value: "NDS" }, { key: "edition", value: "2018" }, { key: "source_reference", value: "SAMPLE record for the wood floor example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no NDS Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-23T00:00:00Z", edition: "2018", confidence: "low",
      });
    }
    const j1 = info.members.find((m) => m.role === "joist" && m.key.startsWith("J1:"));
    if (!j1) throw new Error("expected joist J1");
    // 10 psf dead and 40 psf live on 16 in. of floor. SAMPLE design values.
    const design = structural.designFloorMember(ctx, {
      framing, member: j1.key,
      load_source: "SAMPLE: 10 psf dead, 40 psf live, 16 in. tributary width",
      material: "sawn_lumber", dead_plf: 13.33, live_plf: 53.33,
      fb_psi: 900, fv_psi: 180, fc_perp_psi: 625, e_psi: 1_600_000, emin_psi: 580_000,
      design_value_source: "SAMPLE numbers for the worked example, not a real species or grade",
      size_factor: 1.1, repetitive_member: true, compression_edge: "continuously_braced",
      live_deflection_limit: 360, total_deflection_limit: 240,
    });
    ctx.report("3. J1 design", { member: design.memberKey, status: design.status, governing: design.governing, maxUtilisation: design.maxUtilisation, missing: design.missing, fromTheFraming: { spanFt: design.input.span_ft, bearingIn: design.input.bearing_length_in } });

    // 4. Save the design and the framing, then read them back.
    if (design.status !== "incomplete") structural.saveWoodDesign(ctx, design, { revision: "A", savedAt: "2026-12-23" });
    const saved = structural.saveFloorFraming(ctx, framing);
    const after = structural.floorFraming(ctx, framing);
    ctx.report("4. Saved", {
      parts: saved.parts.length, saved: after.saved, stale: after.stale,
      designs: structural.woodDesigns(ctx, framing).map((d) => ({ member: d.memberKey, status: d.status, codeOfRecord: d.codeOfRecord, stale: d.stale })),
    });
    ctx.label(`Floor framed: ${info.members.length} members saved as parts; J1 ${design.status}. Sample values, not for construction.`);
  },
});
