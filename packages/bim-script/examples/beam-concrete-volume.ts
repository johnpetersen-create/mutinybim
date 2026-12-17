// SPDX-License-Identifier: Apache-2.0
/**
 * Concrete volume of beams drawn as plain beams, read from a schedule.
 *
 * A construction set often draws its concrete framing as plain beams: a
 * cast-in-place girder or beam with a width and depth, or a precast inverted
 * tee drawn as the box around it with a type that names its section. This
 * script draws four such beams and one sketched beam with no size yet, then
 * puts a beam concrete schedule (`qto.volume` on `struct.beam`, in cubic
 * yards, with a grand total) in the model and reads it back:
 *
 * - CIP-G1, CIP-G2: 18 x 30 in. cast-in-place girders, 30 ft. Width x depth
 *   x plan length: 18 x 30 x 360 / 46,656 = 4.17 yd3 each.
 * - CIP-B1: a 14 x 24 in. beam framing between them, 24 ft: 2.07 yd3.
 * - CIP-IT1: an IT42/24 inverted tee drawn as a plain 32 x 42 in. box that
 *   names its section. The takeoff uses the catalogue's section area, 1,152
 *   in2 (24 x 42 web + two 6 x 12 ledges), not the 1,344 in2 box: 10.67 yd3
 *   over 36 ft, where the box would say 12.44.
 * - CIP-X1: no size and no section. Its length is measured, its volume is
 *   left blank: an unsized beam is no quantity to price.
 *
 * The MEASURED FROM column says, per row, which basis gave the number.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- beam-concrete-volume`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
// Far outside the Showcase campus and the precast parking bay example.
const X0 = 820;
const Y0 = 700;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const M3_PER_YD3 = 0.764554857984;
const SCHEDULE = "Beam Concrete Takeoff";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "view", "element_type", "opening", "room"] },
  run(ctx) {
    const named = (name: string) => ctx.model.levels().find((l) => l.kind === "level" && l.name === name)?.id;
    const l2 = named("Level 2") ?? building.level(ctx, { name: "Level 2", elevation: ft(11) });

    // Cast-in-place girders and a beam: a stated width and depth, no catalogue section.
    building.beam(ctx, { level: l2, from: at(0, 0), to: at(30, 0), width: inch(18), depth: inch(30), material: "architecture.concrete_slab", mark: "CIP-G1" });
    building.beam(ctx, { level: l2, from: at(0, 24), to: at(30, 24), width: inch(18), depth: inch(30), material: "architecture.concrete_slab", mark: "CIP-G2" });
    building.beam(ctx, { level: l2, from: at(15, 0), to: at(15, 24), width: inch(14), depth: inch(24), material: "architecture.concrete_slab", mark: "CIP-B1" });
    // A precast inverted tee drawn as a plain beam: the 32 x 42 in. box around it, and the section it names.
    building.beam(ctx, { level: l2, from: at(0, 40), to: at(36, 40), width: inch(32), depth: inch(42), values: { "struct.section": "IT42/24" }, mark: "CIP-IT1" });
    // Sketched, not sized yet.
    building.beam(ctx, { level: l2, from: at(0, 50), to: at(20, 50), mark: "CIP-X1" });

    documents.schedule(ctx, {
      name: SCHEDULE,
      classes: ["struct.beam"],
      columns: [
        "mark",
        { id: "qto.length", kind: "field", path: "qto.length", heading: "LENGTH", unit: "ft" },
        { id: "qto.volume", kind: "field", path: "qto.volume", heading: "CONCRETE", unit: "yd3", total: true },
        { id: "qto.measured_from", kind: "field", path: "qto.measured_from", heading: "MEASURED FROM" },
      ],
      filters: [{ path: "mark", op: "contains", value: "CIP-" }],
      sort: ["mark"],
      totals: true,
    });

    const read = documents.scheduleRows(ctx, SCHEDULE);
    const yd3 = (m3: unknown) => (typeof m3 === "number" ? Math.round((m3 / M3_PER_YD3) * 100) / 100 : null);
    ctx.report("Beam concrete takeoff", {
      rows: read.rows.map((r) => ({ mark: r.cells["mark"], cubicYards: yd3(r.cells["qto.volume"]), measuredFrom: r.cells["qto.measured_from"] })),
      totalCubicYards: yd3(read.totals["qto.volume"]),
    });
    ctx.note({ publicNote: "Draw plain concrete beams and read their concrete volume from a beam schedule." });
    ctx.label("Beam concrete takeoff: cast-in-place beams, an inverted tee drawn as a plain beam, an unsized beam");
  },
});
