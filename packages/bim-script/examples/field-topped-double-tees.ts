// SPDX-License-Identifier: Apache-2.0
/**
 * Field-topped double tees at the widths an erection plan gives them.
 *
 * A parking deck's tees usually get a cast-in-place topping, so they are
 * field-topped: a thin 2 in. flange over the stems, and the topping, cast on
 * site, is the riding surface. The catalogue names them by the topping they
 * take: `12DT34+3` is a 12 ft, 34 in. deep tee with a 2 in. flange for a 3 in.
 * topping (`12DT34`, pretopped, has a 4 in. flange and no topping). The
 * topping is its own floor.
 *
 * The bays rarely divide into whole 12 ft tees, so the erection plan cuts
 * some down and casts some wider. A double tee's `width` is its flange width:
 * both edges move alike and the stems stay 6 ft apart. Hand checks, in.²:
 *
 * - FT-1, 12'-0" (nominal): flange 144 x 2 = 288; two stems 32 deep tapering
 *   from 5.75 at the bottom to 8.95 under the flange, 2 x 32 x 7.35 = 470.4;
 *   758.4 in all (a pretopped 12DT34 is 1,011).
 * - FT-2, cut down to 9'-6": 114 x 2 + 470.4 = 698.4.
 * - FT-3, cast 12'-7" wide: 151 x 2 + 470.4 = 772.4.
 *
 * A 6 ft flange would stop inside its stems' outer faces (80.95 in. apart),
 * so it is refused in words.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- field-topped-double-tees`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
// Far outside the Showcase campus and the other precast examples.
const X0 = 960;
const Y0 = 700;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const SPAN = 60;
const M3_PER_YD3 = 0.764554857984;
const IN2_PER_M2 = 1 / (0.0254 * 0.0254);
const SCHEDULE = "Field-Topped Tee Takeoff";

/** The tees side by side, west to east: mark and flange width, in. */
const TEES = [
  ["FT-1", 144],
  ["FT-2", 114],
  ["FT-3", 151],
] as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "slab", "view", "element_type", "opening", "room"] },
  run(ctx) {
    const named = (name: string) => ctx.model.levels().find((l) => l.kind === "level" && l.name === name)?.id;
    const l2 = named("Level 2") ?? building.level(ctx, { name: "Level 2", elevation: ft(11) });

    // Each tee's top is 3 in. below the level, under the topping; each one's centre is half its width past the last.
    let edgeFt = 0;
    for (const [mark, widthIn] of TEES) {
      const x = edgeFt + widthIn / 24;
      building.beam(ctx, { level: l2, from: at(x, 0), to: at(x, SPAN), section: "12DT34+3", width: inch(widthIn), baseOffset: inch(-3), mark });
      edgeFt += widthIn / 12;
    }
    // The 3 in. topping over all three, its top on the level.
    building.floor(ctx, { level: l2, thickness: inch(3), points: [at(0, 0), at(edgeFt, 0), at(edgeFt, SPAN), at(0, SPAN)], mark: "TOPPING" });

    // A flange narrower than its stems is no tee.
    let refused: string | null = null;
    try {
      building.beam(ctx, { level: l2, from: at(0, SPAN + 10), to: at(0, 2 * SPAN + 10), section: "12DT34+3", width: ft(6), mark: "FT-X" });
    } catch (err) {
      refused = err instanceof Error ? err.message : String(err);
    }

    documents.schedule(ctx, {
      name: SCHEDULE,
      classes: ["struct.beam_precast"],
      columns: [
        "mark",
        { id: "section", kind: "field", path: "section", heading: "SECTION" },
        { id: "qto.volume", kind: "field", path: "qto.volume", heading: "CONCRETE", unit: "yd3", total: true },
      ],
      filters: [{ path: "mark", op: "contains", value: "FT-" }],
      sort: ["mark"],
      totals: true,
    });
    const read = documents.scheduleRows(ctx, SCHEDULE);
    const spanM = units.in_(ft(SPAN), "m");
    ctx.report("Field-topped tees", {
      rows: read.rows.map((r) => {
        const m3 = typeof r.cells["qto.volume"] === "number" ? r.cells["qto.volume"] : null;
        return {
          mark: r.cells["mark"],
          section: r.cells["section"],
          // Volume over the plan length is the section's area.
          areaIn2: m3 === null ? null : Math.round((m3 / spanM) * IN2_PER_M2 * 10) / 10,
          cubicYards: m3 === null ? null : Math.round((m3 / M3_PER_YD3) * 100) / 100,
        };
      }),
      totalCubicYards: typeof read.totals["qto.volume"] === "number" ? Math.round((read.totals["qto.volume"] / M3_PER_YD3) * 100) / 100 : null,
      refused,
    });
    ctx.note({ publicNote: "Draw field-topped double tees at their erection-plan widths under a 3 in. topping and read their concrete." });
    ctx.label("Field-topped double tees: 12 ft, cut down to 9'-6\", cast 12'-7\" wide");
  },
});
