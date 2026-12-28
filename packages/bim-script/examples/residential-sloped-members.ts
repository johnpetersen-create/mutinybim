// SPDX-License-Identifier: Apache-2.0
/**
 * Rafters that push, checked with the axial force they carry:
 *
 * 1. A 24 ft wide gable on a ridge board. The board holds nothing up, so a rafter tie holds each pair together. One
 *    pair is checked with its tie: the pull in the tie, axial force with bending in the rafters, and the collar tie
 *    when wind lifts the roof.
 * 2. A 16 ft wide hip roof. A hip stands on the ridge beam's post and carries the jacks along it.
 *
 * Both designs are saved and read back; they go stale when the roof, the framing or a Code of Record changes. Every
 * load, design value and capacity is a synthetic number, not a real product, species or grade. Not for construction.
 *
 * Run it: `npm run example -- residential-sloped-members`.
 */
import { building, defineScript, structural, units, type ScriptContext } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const RECORDS = [["asce7", "ASCE 7", "2022", "ASCE 7-22"], ["nds", "NDS", "2024", "NDS 2024"]] as const;
const VALUES = {
  id: "SAMPLE rafter", family: "sawn_lumber", species: "SAMPLE species", grade: "SAMPLE grade", fb_psi: 1000, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 500, e_psi: 1_500_000, emin_psi: 550_000,
  size_factors: { "2x6": { fb: 1.3, fc: 1.1 }, "2x8": { fb: 1.2, fc: 1.05 }, "2x10": { fb: 1.1, fc: 1 } }, source: { document: "SAMPLE numbers, not a real species or grade", edition: "none", table: "none" },
};
/** Sheathed on top, and held against turning at 24 in. below when the wind lifts it. */
const HELD = { values: VALUES, ft_psi: 600, ft_source: "SAMPLE", weak_axis: "braced_by_sheathing", ke: 1, top_edge: "continuously_braced", bottom_edge: { unbraced_length_in: 24 } };

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "architecture.roof", "beam", "column", "component", "part", "determination", "struct.wood_design_record"] },
  parameters: {},
  notes: { publicNote: "Frame a gable with rafter ties and a hip roof, check one rafter pair and one hip with their axial force, and save both designs. SAMPLE values." },
  run(ctx: ScriptContext) {
    // Inches from a corner far from anything else, so it also runs on a model that already has a building.
    const at = (xIn: number, yIn: number) => ({ x: inch(16_800 + xIn), y: inch(-7_400 + yIn) });
    // The editions the checks combine loads and design to: recorded here only where the project has none.
    for (const [key, instrument, edition, name] of RECORDS) {
      if (ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === `code_of_record.structural.${key}`)) continue;
      ctx.edit({
        type: "record_determination", determinationId: `det-code-structural-${key}-sample`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record: ${name} (SAMPLE)`, value: name,
        inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low",
      });
    }
    const level = building.level(ctx, { name: "SM Level 1", elevation: ft(0) });
    const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(96) });
    // A 2 in. heel at the walls' outer faces for a 2x8 at 6 in 12.
    const base = 96 + 7.25 * Math.sqrt(1.25) - 2;
    const roof = (form: "gable" | "hip", x: number, w: number, d: number, eave: number) =>
      building.roof(ctx, { level, form, points: [at(x, -eave), at(x + w, -eave), at(x + w, d + eave), at(x, d + eave)], slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(0.5), baseOffset: inch(base - eave / 2) });

    // 1. A 20 ft x 24 ft gable on a ridge board, tied at every pair.
    const eaves = [wall([0, 2.75], [240, 2.75]), wall([0, 285.25], [240, 285.25])];
    const tied = structural.frameRoof(ctx, {
      roof: roof("gable", 0, 240, 288, 12), rafterSize: "2x8", spacing: inch(16), supports: eaves, ridge: { kind: "board", size: "2x10" },
      rafterTies: { size: "2x6", abovePlate: inch(0), every: 1 }, collarTies: { size: "2x4", belowRidge: inch(18), every: 3 },
    });
    const tie = structural.roofFraming(ctx, tied).members.filter((m) => m.role === "rafter_tie")[6];
    // 2. A 24 ft x 16 ft hip roof on a ridge beam with a post at each end.
    const walls = [wall([360, 2.75], [648, 2.75]), wall([360, 189.25], [648, 189.25]), wall([362.75, 5.5], [362.75, 186.5]), wall([645.25, 5.5], [645.25, 186.5])];
    const hipped = structural.frameRoof(ctx, {
      roof: roof("hip", 360, 288, 192, 0), rafterSize: "2x8", spacing: inch(16), supports: walls, hipSize: "2-2x10",
      ridge: { kind: "beam", size: "3-2x12", posts: [inch(0), inch(96)], postSize: "4x4", postBase: ft(0) },
    });
    const hip = structural.roofFraming(ctx, hipped).members.find((m) => m.role === "hip_rafter");
    if (!tie || !hip) throw new Error("The roofs have no tie or no hip.");

    const pair = structural.designSlopedMember(ctx, {
      framing: tied, member: tie.key, method: "ASD", rafter: { ...HELD, repetitive_member: true },
      tie: { ...HELD, weak_axis: { unbraced_length_in: 48, ke: 1 }, connection: { capacity_lb: 900, source: SAMPLE } }, collar: { connection: { capacity_lb: 700, source: SAMPLE } },
      loads: [{ on: "plan", case: "D", psf: 15 }, { on: "plan", case: "S", psf: 25 }, { on: "square", case: "W", psf: -20 }], load_source: "SAMPLE: 15 psf dead and 25 psf snow on plan, 20 psf of wind lifting",
    });
    // The jacks bring a hip at 45 degrees half of p times its distance from the corner, per foot of its plan length.
    const run = Math.SQRT2 * 8;
    const alone = structural.designSlopedMember(ctx, {
      framing: hipped, member: hip.key, method: "ASD", rafter: HELD, sideways_held_at: "peak",
      loads: [{ on: "line", case: "D", wall_plf: 0, peak_plf: (15 * run) / 2 }, { on: "line", case: "S", wall_plf: 0, peak_plf: (25 * run) / 2 }], load_source: "SAMPLE: 15 psf dead and 25 psf snow on plan, from the jacks",
    });
    for (const [name, d] of [["1. Rafter pair and its tie", pair], ["2. Hip rafter", alone]] as const) {
      structural.saveWoodDesign(ctx, d, { revision: "A" });
      ctx.report(name, { member: d.memberKey, size: d.size, status: d.status, governing: d.governing, maxUtilisation: d.maxUtilisation, checks: d.checks.map((c) => `${c.label}: ${c.words}`), problems: d.problems });
    }
    ctx.report("3. Saved", { designs: [tied, hipped].flatMap((f) => structural.woodDesigns(ctx, f)).map((d) => `${d.memberKey ?? ""}: ${d.status}, ${d.stale ? "stale" : "current"}, ${d.codeOfRecord}`) });
    ctx.label("A tied rafter pair and a hip, checked with their axial force. Sample values, not for construction.");
  },
});
