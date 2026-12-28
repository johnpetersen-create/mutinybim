// SPDX-License-Identifier: Apache-2.0
/**
 * Residential header and stud design from wall framing (2018 NDS ASD).
 *
 * A 2x6 bearing wall, 9 ft tall, with a 5 ft window. The framing comes from
 * structural.frameWall. The window header is then designed from it: the
 * framing gives the clear span, the bearing on the jacks, the room under the
 * top plates and the wall depth. The engineer gives the rest: the floor load on
 * the header, the load duration factor, its own weight, the bracing, the
 * deflection limits, the ply count and the design values.
 *
 * 0. Read the project's NDS Code of Record (structural.ndsCodeOfRecord). The
 *    designs run under its confirmed edition and source, and only for NDS 2018:
 *    a 2024 project is refused, not run with 2018 provisions. On a model with
 *    no NDS record at all, this example records a SAMPLE NDS 2018 record so it
 *    can run; on a real project the engineer confirms the edition and its
 *    adoption source in Codes of Record instead.
 * 1. Design the header (structural.designWallHeader). Every size the values
 *    are given for is checked with struct.wood_beam, shallowest first, and the
 *    first one within every check is selected. The report shows why each
 *    shallower size was rejected.
 * 2. Save the design (structural.saveWoodDesign). The save command runs the
 *    calc again and keeps what it finds, beside the framing.
 * 3. Apply it (structural.applyHeaderDesign): the selected size becomes the
 *    window's header override. Nothing changes in the framing until this
 *    step, and the header keeps its member ids.
 * 4. Check the common studs in compression (structural.designWallStud) with
 *    the load per stud, and save that too. Bending in the studs (wind on the
 *    wall) is outside this check: struct.wood_stud refuses it.
 * 5. List the designs with whether each is stale (structural.woodDesigns).
 *
 * The design values below are SAMPLE numbers, not a real species and grade,
 * and the loads are the engineer's to state. Replace them with values from the
 * NDS Supplement (or a manufacturer's report for LVL or PSL), with their
 * source. Compare every result with the project's own calculations.
 *
 * Run it: `npm run example -- wood-header-stud-design`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;

/** SAMPLE design values, with their reference size factors. Not a real species or grade. */
const SAMPLE_VALUES = {
  id: "sample-sawn",
  family: "sawn_lumber",
  species: "SAMPLE species",
  grade: "SAMPLE grade",
  fb_psi: 900, fv_psi: 180, fc_psi: 1350, fc_perp_psi: 625, e_psi: 1_600_000, emin_psi: 580_000,
  size_factors: { "2x6": { fb: 1.3, fc: 1.1 }, "2x8": { fb: 1.2, fc: 1.05 }, "2x10": { fb: 1.1, fc: 1 }, "2x12": { fb: 1, fc: 1 } },
  source: { document: "SAMPLE numbers for the worked example", edition: "none", table: "none", note: "not a real species or grade" },
} as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "component", "part", "struct.wood_design_record", "determination"] },
  parameters: {},
  notes: { publicNote: "Design a residential window header and check the wall studs from a framed 2x6 wall, save both designs and apply the header size. Sample design values; not for construction." },
  run(ctx) {
    // 0. The NDS edition. Only a model with no NDS record gets the SAMPLE one; a draft, 2024 or doubled record is left as it is.
    const before = structural.ndsCodeOfRecord(ctx);
    if (!before.ok && before.state === "missing") {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-nds-sample", subject: { kind: "model" }, key: "code_of_record.structural.nds",
        title: "Structural Code of Record — NDS 2018 (SAMPLE)", value: "NDS 2018",
        inputs: [{ key: "instrument", value: "NDS" }, { key: "edition", value: "2018" }, { key: "source_reference", value: "SAMPLE record for the wood design example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no NDS Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-23T00:00:00Z", edition: "2018", confidence: "low",
      });
    }
    const code = structural.ndsCodeOfRecord(ctx);
    ctx.report("0. NDS Code of Record", code);
    if (!code.ok || !code.designed) {
      ctx.label(`Wood design not run: ${code.reason ?? "the NDS Code of Record does not allow it"}`);
      return;
    }

    // Away from anything else, so it also runs on a model that already has a building (the Showcase).
    const at = (x: number) => ({ x: ft(950 + x), y: ft(-340) });
    const level = building.level(ctx, { name: "WD Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: at(0), to: at(16), thickness: inch(5.5), height: ft(9) });
    const window = building.wallOpening(ctx, { wall, along: ft(8), sill: inch(36), width: ft(5), height: ft(4), mark: "W1" });
    const framing = structural.frameWall(ctx, { wall, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x12", jacksPerSide: 1 });

    // 1. The header: floor dead 15 psf and live 40 psf over a 12 ft tributary width, plus the wall above.
    const header = structural.designWallHeader(ctx, {
      framing, opening: window,
      plies: [2],
      value_sets: [SAMPLE_VALUES],
      support: "simply_supported",
      dead_plf: 15 * 12 + 60,
      live_plf: 40 * 12,
      load_duration_factor: 1.0,
      self_weight: { density_pcf: 35 },
      compression_edge: "continuously_braced",
      live_deflection_limit: 360,
      total_deflection_limit: 240,
    });
    ctx.report("1. Header design", {
      status: header.status,
      selected: header.selected,
      governing: header.governing,
      maxUtilisation: header.maxUtilisation,
      reactionOnJacksLbf: header.reactionLbf,
      framingUsesNow: header.currentSize,
      candidates: header.candidates.map((c) => `${c.size}: ${c.outcome} (${c.reason})`),
      fromTheFraming: { clearSpanIn: header.input.clear_span_in, bearingIn: header.input.bearing_length_in, roomIn: header.input.max_depth_in, wallDepthIn: header.input.max_breadth_in },
    });

    // 2 and 3. Save the design, then apply the selected size to the framing.
    const headerRecord = structural.saveWoodDesign(ctx, header, { revision: "A", savedAt: "2026-12-23" });
    const applied = structural.applyHeaderDesign(ctx, framing, window);
    ctx.report("2-3. Saved and applied", { record: headerRecord, ...applied });

    // 4. The common studs: the floor load on 16 in. of wall, dead 15 psf and live 40 psf over 12 ft, plus 60 plf of wall above.
    const tributaryFt = 16 / 12;
    const stud = structural.designWallStud(ctx, {
      framing,
      values: SAMPLE_VALUES,
      ke: 1,
      weak_axis: "braced_by_sheathing",
      dead_lbf: Math.round((15 * 12 + 60) * tributaryFt),
      live_lbf: Math.round(40 * 12 * tributaryFt),
      load_duration_factor: 1.0,
      bending: "none",
      plate_values: "same_as_stud",
      bearing_clear_of_plate_end: true,
    });
    ctx.report("4. Stud check", {
      status: stud.status,
      size: stud.size,
      governing: stud.governing,
      checks: stud.checks.map((c) => `${c.label}: ${c.utilisation} (${c.words})`),
      fromTheFraming: { nominal: stud.input.nominal, lengthIn: stud.input.length_in, spacingIn: stud.spacingIn },
    });
    structural.saveWoodDesign(ctx, stud, { revision: "A", savedAt: "2026-12-23" });

    // 5. The saved designs, and whether the framing still matches them.
    ctx.report("5. Saved designs", structural.woodDesigns(ctx, framing).map((d) => ({ id: d.id, member: d.member, status: d.status, selected: d.selected, codeOfRecord: d.codeOfRecord, stale: d.stale, applied: d.applied })));
    ctx.label(`Header ${header.selected ?? "none passes"} applied to W1; studs ${stud.status}. Sample values, not for construction.`);
  },
});
