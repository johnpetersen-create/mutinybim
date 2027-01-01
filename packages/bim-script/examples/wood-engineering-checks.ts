// SPDX-License-Identifier: Apache-2.0
/**
 * Wood engineering checks that stay with the model (structural.woodEngineering).
 *
 * 1. The NDS and IRC Codes of Record. A model with none gets SAMPLE ones.
 * 2. A small floor of 2x10 joists on two walls, and a drain through it. The
 *    joist at the drain is checked on what is left of it, and saved. Then a
 *    second pipe goes through the joist: the saved check is out of date and
 *    says so, and its answer counts both holes.
 * 3. Four bolts loaded beside their centre: the force on the worst one. Then a
 *    lap of two ceiling joists that hold the rafters' push.
 * 4. A truss analysis. Without the plate maker's values it is incomplete,
 *    whatever the lumber does. Its reactions go to a truss in the model only
 *    because this script asks for that.
 * 5. A rafter pair at a ridge board, with its ties: the push along the rafter,
 *    the pull in the tie, and the collar tie when the roof lifts.
 *
 * Every load, size and design value is a SAMPLE number.
 *
 * Run it: `npm run example -- wood-engineering-checks`.
 */
import { building, defineScript, routes, structural, units, type ScriptContext } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const [X0, Y0] = [1700, -520];
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const SAMPLE = "SAMPLE value for this example";
const values = {
  id: "SAMPLE", family: "sawn_lumber", species: "SAMPLE species", grade: "SAMPLE grade",
  fb_psi: 1000, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 500, e_psi: 1_500_000, emin_psi: 550_000,
  size_factors: { "2x4": { fb: 1.5, fc: 1.15 }, "2x6": { fb: 1.3, fc: 1.1 }, "2x8": { fb: 1.2, fc: 1.05 }, "2x10": { fb: 1.1, fc: 1 } },
  source: { document: "SAMPLE numbers, not a real species or grade", edition: "none", table: "none" },
};
const lumber = (nominal: string, more: object = {}) => ({ values, nominal, ft_psi: 600, ft_source: SAMPLE, ke: 1, weak_axis: "braced_by_sheathing", top_edge: "continuously_braced", bottom_edge: { unbraced_length_in: 24 }, ...more });
const asce7 = { edition: "2016", source_reference: "SAMPLE Code of Record for this example" };

function record(ctx: ScriptContext, family: "nds" | "irc", instrument: string, edition: string): void {
  const key = `code_of_record.structural.${family}`;
  if (ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === key)) return;
  ctx.edit({
    type: "record_determination", determinationId: `det-code-structural-${family}-sample`, subject: { kind: "model" }, key, title: `Structural Code of Record: ${instrument} ${edition} (SAMPLE)`, value: `${instrument} ${edition}`,
    inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
    reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low",
  });
}

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "component", "part", "part_type", "determination", "run_segment", "run_fitting", "system"] },
  parameters: {},
  notes: { publicNote: "Check a joist at the pipes through it, a bolt group off its centre, a truss and a rafter pair with SAMPLE values, and keep the checks in the model." },
  run(ctx) {
    record(ctx, "nds", "NDS", "2018");
    record(ctx, "irc", "IRC", "2021");
    const l1 = building.level(ctx, { name: "WE Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "WE Level 2", elevation: ft(9) });
    const wall = (y: number) => building.wall(ctx, { level: l1, from: at(0, y), to: at(8, y), thickness: inch(5.5), height: inch(98) });
    const [south, north] = [wall(0), wall(12)];
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(8, 0), at(8, 12), at(0, 12)] });
    const floor = structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [south, north] });
    // The joists' middle is 102.625 in above Level 1.
    const pipe = (name: string, size: number, y: number, up: number) => routes.along(ctx, { level: l1, domain: "pipe", size: routes.pipe(inch(size), "copper"), system: { id: ctx.id(`system-${name}`), kind: "sanitary", name }, height: inch(up), points: [{ ...at(3, y), height: inch(up) }, { ...at(5, y), height: inch(up) }] });
    pipe("SAN-1", 2, 4, 102.625);
    const joist = structural.framingCuts(ctx, floor)[0]?.cuts[0]?.member;
    if (!joist) throw new Error("the pipe meets no joist");
    // The joist runs 141 in. between the rims, and the walls' middles are 1.25 in. in from its ends.
    const joistCheck = structural.woodEngineering(ctx, {
      kind: "cut_section", name: "Joist at the drain", member: { framing: floor, key: joist }, revision: "A",
      input: { method: "ASD", asce7, values, supports_in: [1.25, 139.75], loads: [{ kind: "uniform", case: "D", plf: 20 }, { kind: "uniform", case: "L", plf: 53.3 }], load_source: "SAMPLE: 15 psf dead and 40 psf live at 16 in.", compression_edge: "continuously_braced", repetitive_member: true },
    });
    const say = (id: string) => { const r = structural.woodEngineeringOf(ctx, id); return { status: r.status, governing: r.governing, demandOverLimit: r.maxUtilisation, outOfDate: r.stale, findings: r.findings.map((f) => f.message) }; };
    ctx.report("2. The joist at the drain, as saved", say(joistCheck));
    pipe("SAN-2", 1.5, 8, 102.625);
    ctx.report("2. After a second pipe", say(joistCheck));

    const bolts = structural.woodEngineering(ctx, {
      kind: "fastener_group", name: "Seat plate bolts", revision: "A", level: l1,
      input: {
        fastener: { type: "bolt", diameter_in: 0.5, length_in: 6, bending_yield_psi: 45_000, source: SAMPLE },
        main: { material: "sawn_or_glulam", thickness_in: 3.5, specific_gravity: 0.5, property_source: SAMPLE, e_psi: 1_500_000, gross_area_in2: 32.4, grain_deg: 0, outline: { start_in: -5, end_in: null, low_in: -4.625, high_in: 4.625 }, across_grain: "none", shear: { fv_adjusted_psi: 150, source: SAMPLE } },
        side: { material: "steel", thickness_in: 0.25, dowel_bearing_psi: 87_000, property_source: SAMPLE, e_psi: 29_000_000, gross_area_in2: 1.5 },
        shear: "single", installation: "face", softwood: true, service: "dry",
        fasteners: [{ x_in: 0, y_in: -2 }, { x_in: 0, y_in: 2 }, { x_in: 4, y_in: -2 }, { x_in: 4, y_in: 2 }],
        loads: [
          { name: "Seat, 3 in. off centre", kind: "down", y_lb: -600, at: { x_in: 5, y_in: 0 }, load_duration_factor: 1, source: SAMPLE },
          { name: "Wind along the beam", kind: "sideways", x_lb: 900, at: { x_in: 0, y_in: 0 }, load_duration_factor: 1.6, source: SAMPLE },
        ],
      },
    });
    ctx.report("3. Bolts loaded beside their centre", say(bolts));
    // Two ceiling joists lap over the middle wall and hold the rafters' push as one tie.
    const nailed = { material: "sawn_or_glulam", thickness_in: 1.5, specific_gravity: 0.5, property_source: SAMPLE };
    const lap = structural.woodEngineering(ctx, {
      kind: "member_splice", name: "Ceiling joist lap", revision: "A", level: l1,
      input: {
        kind: "lap_tension", fastener: { type: "nail", diameter_in: 0.148, length_in: 3, bending_yield_psi: 90_000, source: SAMPLE }, main: nailed, side: nailed,
        shear: "single", installation: "face", splitting_prevented: true, service: "dry",
        fasteners: [0, 3, 6].flatMap((x_in) => [{ x_in, y_in: -1.5 }, { x_in, y_in: 1.5 }]),
        load_duration_factor: 1.15, load_source: SAMPLE, lap_tension: { tension_lb: 600, piece: { capacity_lb: 3000, source: SAMPLE } },
      },
    });
    ctx.report("3. A lap in tension", say(lap));

    // 24 ft at 6/12, 10 psf dead on top and 5 below, 20 psf snow, trusses at 24 in.
    const truss = (plates: readonly object[]) => ({
      method: "ASD", asce7, revision: "Layout 1", lateral_brace: { percent: 2, source: SAMPLE }, deflection: [{ cases: ["S"], limit_over: 360, source: SAMPLE }],
      joints: [{ id: "A", x_in: 0, y_in: 0 }, { id: "B", x_in: 144, y_in: 0 }, { id: "C", x_in: 288, y_in: 0 }, { id: "D", x_in: 72, y_in: 36 }, { id: "E", x_in: 144, y_in: 72 }, { id: "F", x_in: 216, y_in: 36 }],
      lumber: { chord: lumber("2x6"), web: lumber("2x4", { weak_axis: { unbraced_length_in: 41, ke: 1 } }) },
      members: [
        { id: "TC1", role: "top_chord", joints: ["A", "D", "E"], lumber: "chord" }, { id: "TC2", role: "top_chord", joints: ["E", "F", "C"], lumber: "chord" }, { id: "BC", role: "bottom_chord", joints: ["A", "B", "C"], lumber: "chord" },
        { id: "W1", role: "web", joints: ["D", "B"], lumber: "web" }, { id: "W2", role: "web", joints: ["B", "E"], lumber: "web" }, { id: "W3", role: "web", joints: ["B", "F"], lumber: "web" },
      ],
      supports: [{ joint: "A", kind: "pin" }, { joint: "C", kind: "roller" }],
      load_sets: [{ name: "Balanced snow", loads: [{ case: "D", on: "top_chords", per: "plan", plf: 20 }, { case: "D", on: "bottom_chords", per: "plan", plf: 10 }, { case: "S", on: "top_chords", per: "plan", plf: 40 }] }],
      load_source: "SAMPLE: 10 psf dead on top, 5 psf below and 20 psf snow, at 24 in.", ...(plates.length ? { plates } : {}),
    });
    const spec = { kind: "truss_analysis", name: "Truss T1" } as const;
    const bare = structural.checkWoodEngineering(ctx, { ...spec, input: truss([]) });
    ctx.report("4. The truss with no plate values", { status: bare.status, problems: bare.problems });
    const meets = { A: ["TC1", "BC"], B: ["BC", "W1", "W2", "W3"], C: ["TC2", "BC"], D: ["TC1", "W1"], E: ["TC1", "TC2", "W2"], F: ["TC2", "W3"] };
    const plates = Object.entries(meets).flatMap(([joint, on]) => on.map((id) => ({ joint, member: id, capacity_lb: 2400, source: "SAMPLE plate value, not a maker's" })));
    const analysis = structural.woodEngineering(ctx, { ...spec, revision: "A", level: l2, input: truss(plates) });
    ctx.report("4. With stated plate values", { ...say(analysis), reactions: structural.woodEngineeringOf(ctx, analysis).reactions });
    // This is a layout example only. A real handoff needs the actual end cuts,
    // plate placement and matching external design records for this revision.
    // For the 6:12 sample, cut horizontal seats over the bottom chord and a plumb ridge.
    const halfChord = 5.5 / 2, heel = halfChord * Math.sqrt(5);
    const cut = (member: string, start: number, end: number, a: number, b: number) => ({
      member, start_inset_in: start, end_inset_in: end, start_angle_deg: Math.atan(a) * 180 / Math.PI, end_angle_deg: Math.atan(b) * 180 / Math.PI,
    });
    const fabrication = structural.woodEngineering(ctx, {
      kind: "truss_fabrication", name: "T1 fabrication layout", revision: "A", level: l2,
      input: {
        analysis: truss(plates), stock: { longest_in: 288, source: "SAMPLE: the yard's longest 2x6" },
        pieces: [
          cut("TC1", heel, 0, -2, 0.5), cut("TC2", 0, heel, -0.5, 2), cut("BC", 0, 0, 0, 0),
          cut("W1", halfChord / 0.8, 3 * Math.sqrt(5), 0.75, 2),
          cut("W2", halfChord, heel / 2 + 1.75 / 2, 0, 0),
          cut("W3", 3 * Math.sqrt(5), halfChord / 0.8, -2, -0.75),
        ],
        plates: Object.keys(meets).flatMap((joint) => (["near", "far"] as const).map((face) => ({
          joint, face, product: "SAMPLE plate", source: "SAMPLE layout", width_in: 16, height_in: 12, dx_in: 0, dy_in: 0, angle_deg: 0,
        }))),
      },
    });
    ctx.report("4. Fabrication without external design records", {
      status: structural.woodEngineeringOf(ctx, fabrication).status,
      schedule: structural.trussFabricationSchedule(ctx, fabrication),
    });
    const type = building.woodTruss(ctx, {
      mark: "T1", configuration: "king_post", span: ft(24), pitch: 6, heel: inch(6), spacing: inch(24),
      lumber: { topChord: { size: "2x6" }, bottomChord: { size: "2x6" }, webs: { size: "2x4" } }, plates: [],
      bearings: [{ id: "L", from: inch(0), width: inch(3.5) }, { id: "R", from: inch(284.5), width: inch(3.5) }], source: "SAMPLE geometry",
    }).type;
    ctx.report("4. Reactions handed to the truss, newtons", structural.trussReactions(ctx, { check: analysis, truss: type, set: "Balanced snow", bearings: { A: "L", C: "R" } }));

    const rafters = structural.checkWoodSlopedMember(ctx, {
      mark: "Rafter pair", method: "ASD", asce7, rafter: lumber("2x10", { repetitive_member: true }), runs_ft: [12, 12], rise_in: 96, overhangs_ft: [1, 1], spacing_in: 16,
      peak: {
        kind: "ridge_board",
        tie: { ...lumber("2x8"), weak_axis: { unbraced_length_in: 48, ke: 1 }, above_plate_in: 0, every: 1, connection: { capacity_lb: 1200, source: SAMPLE } },
        collar: { above_plate_in: 72, every: 2, connection: { capacity_lb: 700, source: SAMPLE } },
      },
      loads: [{ on: "slope", case: "D", psf: 12 }, { on: "plan", case: "S", psf: 25 }, { on: "square", case: "W", psf: -20 }], load_source: "SAMPLE: 12 psf dead, 25 psf roof snow and 20 psf of wind lifting",
    });
    ctx.report("5. A rafter pair and its ties", { status: rafters.status, governing: rafters.governing, checks: rafters.checks.map((c) => `${c.label}: ${c.words}`), problems: rafters.problems });
    ctx.label("Wood engineering checks kept in the model. SAMPLE values, not for construction.");
  },
});
