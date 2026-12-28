/**
 * Conceptual steel on its analytical centerlines. A small bay: four steel
 * columns, two girders between their faces and a filler beam between the
 * girders, each stopping short for its connection. Nothing states a catalogue
 * section: `material.id: "steel"` is enough.
 *
 * The filler beam first stops 9 in. short of one girder. The structure check
 * reports it under `struct.steel_connectivity`, not as a short precast seat.
 * The script runs it to the girder and checks again.
 *
 * A second beam, SB-3, stops 4 in. short of both girders and is held by clips.
 * The check follows an end through parts classed `struct.framing_part`
 * (`equipment.setClass`) by contact: each clip must touch the beam and the
 * girder. The first clip stands 1/16 in. off the beam, so that end is still
 * reported until the clip is moved against it. Read `part` and `part_type`, or
 * the check can't see the clips.
 *
 * Statements a model can make when geometry isn't enough, as beam values:
 * - `struct.end_condition_start` / `_end`: "seated" (measure the seat with
 *   `struct.bearing_length`) or "free" (a cantilever or open end);
 * - `struct.start_support` / `struct.end_support`: the id of the support, when two are
 *   plausible. The configured tolerance still applies to named supports.
 * - `struct.separation_group`: members of different names never connect.
 *
 * A connected end says nothing about moment restraint, capacity or the
 * connection's design.
 *
 * Run locally with `npm run example -- steel-connectivity-check`.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "column", "wall", "slab", "element_type", "part", "part_type"] },
  parameters: {},
  notes: { publicNote: "Check a conceptual steel bay's connectivity, then run the short filler beam to its girder and move a clip against the beam it holds." },
  run(ctx) {
    // Far from anything else, so it also runs on a model that already has a building (the Showcase).
    const X = 700, Y = 0;
    const at = (x: number, y: number) => ({ x: ft(X + x), y: ft(Y + y) });
    const l1 = building.level(ctx, { name: "ST Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "ST Level 2", elevation: ft(12) });

    const column = (mark: string, x: number, y: number) =>
      building.column(ctx, { level: l1, topLevel: l2, at: at(x, y), width: inch(10), depth: inch(10), columnMaterial: "steel", mark });
    const steel = (mark: string, from: readonly [number, number], to: readonly [number, number], values: Record<string, string> = {}) =>
      building.beam(ctx, { level: l2, from: at(from[0], from[1]), to: at(to[0], to[1]), width: inch(6), depth: inch(16), values: { "material.id": "steel", ...values }, mark });

    const members = [
      column("SC-1", 0, 0), column("SC-2", 20, 0), column("SC-3", 0, 12), column("SC-4", 20, 12),
      steel("SG-1", [0.5, 0], [19.5, 0]),
      steel("SG-2", [0.5, 12], [19.5, 12]),
      // A cantilever past SC-4, said to be free at its tip.
      steel("SB-2", [20.5, 12], [24, 12], { "struct.end_condition_end": "free" }),
    ];
    // Held 4 in. clear of each girder by a clip: 6 in. long, from the girder's face and along the beam's side.
    const clipped = steel("SB-3", [14, 7 / 12], [14, 12 - 7 / 12]);
    const plate = parts.part("Beam clip", { type: "3/8 x 9 in. plate", category: "generic", hosting: "free" });
    plate.box({ length: inch(3 / 8), width: inch(6), height: inch(9) });
    const clipType = ctx.id("beam-clip");
    ctx.edit({ type: "save_part_types", label: "Beam clip", types: [{ typeId: clipType, definition: plate.build() }] });
    const clip = (mark: string, y: number, gapIn: number) =>
      equipment.place(ctx, { level: l2, type: clipType, at: at(14 + (3 + 3 / 16 + gapIn) / 12, y), height: inch(-12), mark });
    const loose = clip("CL-1", 6 / 12, 1 / 16), tight = clip("CL-2", 12 - 6 / 12, 0);
    equipment.setClass(ctx, { parts: [loose.id, tight.id], classId: "struct.framing_part" });
    members.push(clipped);
    let filler = steel("SB-1", [7, 4 / 12], [7, 11]);

    const structure = () => checks.clashReport(ctx, { ids: [...members, filler], types: ["structure"], detail: "full" });
    ctx.report("Before: structure against structure", structure());

    // A nominated part can touch the beam without proving a connection to the girder.
    const post = parts.part("Temporary post", { type: "6 x 6 in.", category: "generic", hosting: "free" });
    post.box({ length: inch(6), width: inch(6), height: inch(128) });
    const typeId = ctx.id("candidate-post");
    ctx.edit({ type: "save_part_types", label: "Review post", types: [{ typeId, definition: post.build() }] });
    const candidate = equipment.place(ctx, { level: l1, type: typeId, at: at(7, 11), mark: "P1" });
    const review = checks.clashes(ctx, { ids: [...members, filler, candidate.id], onlyRules: ["struct.steel_connectivity"],
      ruleParams: { "struct.beam_end_unsupported": { candidate_part_ids: [candidate.id] } } });
    ctx.report("Review the candidate separately", review.map((f) => [f.severity, f.message]));

    ctx.edit({ type: "delete_elements", ids: [filler, candidate.id, loose.id], policy: "disconnect" });
    filler = steel("SB-1A", [7, 4 / 12], [7, 12 - 4 / 12]);
    equipment.setClass(ctx, { parts: [clip("CL-1A", 6 / 12, 0).id], classId: "struct.framing_part" });
    ctx.report("After: structure against structure", structure());
    ctx.label("Check steel connectivity");
  },
});
