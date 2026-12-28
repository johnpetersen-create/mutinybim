// SPDX-License-Identifier: Apache-2.0
/**
 * Precast connection detail: a typical double-tee (DT) stem bearing on an
 * inverted-tee (IT) beam ledge, as drawn for a parking-garage construction
 * set, built with the Structural add-on's parametric detail components and
 * placed on sheet S-505 at 1-1/2" = 1'-0".
 *
 * - `structural.bearing_pad` (random-oriented fiber) between the DT stem and
 *   the IT ledge.
 * - `structural.embed_plate` in the ledge top and, turned over, in the stem
 *   bottom, joined by a loose slug plate with a field fillet weld
 *   (`structural.weld_symbol`).
 * - Ledge reinforcing: a #4 bar with an ACI standard 180° hook
 *   (`structural.rebar_hook`), longitudinal bars (`structural.rebar_section`)
 *   and the IT's bottom strands (`structural.strand_pattern`).
 *
 * Options are listed by `drafting.catalog(ctx)`; a length option takes a
 * Measure. The script fits the crop, runs `drafting.check` and reports it.
 */
import { defineScript, units, documents, drafting } from "@permitzip/bim-script";

const inch = units.in;
const pt = (x: number, y: number) => ({ x: inch(x), y: inch(y) });

// Section geometry, inches: IT web face at x = 0, ledge top at y = 12, DT stem end 1" off the web.
const LEDGE_TOP = 12;
const LEDGE_END = 9;
const IT_TOP = 36;
const PAD_T = 0.5;
const STEM_BOTTOM = LEDGE_TOP + PAD_T;
const STEM_END = 1;
const STEM_CUT = 10.25;

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Draft the typical DT stem to IT ledge bearing connection detail and place it on a structural sheet." });
    const cat = drafting.catalog(ctx);
    const structural = cat.components.filter((c) => c.id.startsWith("structural."));

    const detail = drafting.view(ctx, {
      name: "TYP. DT STEM BEARING AT IT LEDGE",
      scale: 8, // 1-1/2" = 1'-0"
      discipline: "structure",
    });

    // ── Concrete: IT beam in section (web + ledge) and the DT stem end ──
    drafting.region(ctx, {
      view: detail,
      points: [pt(-12, 0), pt(LEDGE_END, 0), pt(LEDGE_END, LEDGE_TOP), pt(0, LEDGE_TOP), pt(0, IT_TOP), pt(-12, IT_TOP)],
      hatch: "concrete",
      tone: "halftone",
      lineStyle: "wide",
    });
    drafting.region(ctx, {
      view: detail,
      rect: { at: pt(STEM_END, STEM_BOTTOM), width: inch(STEM_CUT - STEM_END), height: inch(IT_TOP - STEM_BOTTOM) },
      hatch: "concrete",
      tone: "halftone",
      lineStyle: "wide",
    });
    drafting.breakLine(ctx, { view: detail, from: pt(-11, IT_TOP + 1.5), to: pt(-11, -1.5), maskSide: "right", maskDepth: inch(3) });
    drafting.breakLine(ctx, { view: detail, from: pt(STEM_CUT - 0.5, STEM_BOTTOM - 1), to: pt(STEM_CUT - 0.5, IT_TOP + 1.5), maskSide: "right", maskDepth: inch(3) });

    // ── Bearing: 3-1/2" x 1/2" random-oriented fiber pad on the ledge ──
    drafting.component(ctx, {
      view: detail,
      symbol: "structural.bearing_pad",
      at: pt(1.5, LEDGE_TOP),
      width: inch(3.5),
      height: inch(PAD_T),
      options: { pad: "random_fiber" },
    });

    // ── Weld plate connection: embeds in the ledge top and the stem bottom, slug plate between ──
    drafting.component(ctx, {
      view: detail,
      symbol: "structural.embed_plate",
      at: pt(5.25, LEDGE_TOP - 3.375),
      width: inch(3.25),
      options: { studs: 2, stud: "1/2", thickness: inch(0.375), studLength: inch(3) },
    });
    // Turned over (half turn + mirror): plate flush with the stem bottom, studs up into the stem.
    drafting.component(ctx, {
      view: detail,
      symbol: "structural.embed_plate",
      at: pt(8.5, STEM_BOTTOM + 3.375),
      width: inch(3.25),
      rotationDeg: 180,
      mirror: true,
      options: { studs: 2, stud: "1/2", thickness: inch(0.375), studLength: inch(3) },
    });
    drafting.region(ctx, {
      view: detail,
      rect: { at: pt(6, LEDGE_TOP), width: inch(2), height: inch(PAD_T) },
      hatch: "steel_section",
      lineStyle: "wide",
    });

    // ── Ledge reinforcing and IT strands ──
    // #4 ledge bar with a standard 180° hook at the ledge end (half turn + mirror: hook turns down).
    drafting.component(ctx, {
      view: detail,
      symbol: "structural.rebar_hook",
      at: pt(LEDGE_END - 0.75, 7.25),
      width: inch(16.25),
      rotationDeg: 180,
      mirror: true,
      options: { bar: "#4", hook: "180" },
    });
    for (const [x, y] of [[6.84, 4.94], [-4.3, 7.75], [-9.3, 7.75], [-4.3, 32.75], [-9.3, 32.75]] as const) {
      drafting.component(ctx, { view: detail, symbol: "structural.rebar_section", at: pt(x, y), options: { bar: "#5" } });
    }
    drafting.component(ctx, {
      view: detail,
      symbol: "structural.strand_pattern",
      at: pt(-8.25, 1.75),
      options: { strand: "1/2", rows: 2, columns: 4, spacing: inch(2) },
    });

    // ── Weld symbol: 1/4" fillet, 3" long, field weld, arrow at the slug's outer end ──
    drafting.component(ctx, {
      view: detail,
      symbol: "structural.weld_symbol",
      at: pt(8.05, LEDGE_TOP + 0.3),
      width: inch(12),
      height: inch(6),
      options: { side: "arrow", size: "1/4", length: "3", fieldWeld: true, tail: "TYP." },
    });

    // ── Dimensions (a positive offset sits on the right of from → to) ──
    drafting.dimension(ctx, { view: detail, from: pt(0, 0), to: pt(LEDGE_END, 0), offset: inch(0.45), suffix: " LEDGE" });
    drafting.dimension(ctx, { view: detail, from: pt(LEDGE_END, 0), to: pt(LEDGE_END, LEDGE_TOP), offset: inch(0.4) });
    drafting.dimension(ctx, { view: detail, from: pt(LEDGE_END, 0), to: pt(LEDGE_END, STEM_BOTTOM), offset: inch(0.85), suffix: " STEM BRG." });

    // ── Notes ──
    drafting.calloutStack(ctx, {
      view: detail,
      side: "left",
      x: inch(-17),
      topY: inch(IT_TOP + 2),
      width: inch(2.6),
      notes: [
        { text: "PRECAST INVERTED TEE (IT)\nSEE PLAN FOR MARK", to: pt(-6, 24) },
        { text: "#5 LONGIT. BARS", to: pt(-4, 33) },
        { text: "#4 LEDGE BAR W/ STD.\n180° HOOK @ 8\" O.C.", to: pt(4.5, 3.5) },
        { text: "(8) 1/2\" Ø 270K STRANDS", to: pt(-7.25, 2.5) },
      ],
    });
    drafting.calloutStack(ctx, {
      view: detail,
      side: "right",
      x: inch(24),
      topY: inch(IT_TOP + 2),
      width: inch(2.8),
      notes: [
        { text: "PRECAST DOUBLE TEE STEM\n1\" CLR. TO IT WEB", to: pt(5, 28) },
        { text: "PL 3/8\" EMBED W/ (2) 1/2\" Ø\nHEADED STUDS, STEM & LEDGE", to: pt(7.2, STEM_BOTTOM + 1.5) },
        { text: "1/2\" SLUG PL, FIELD WELD\nAFTER ERECTION", to: pt(7, LEDGE_TOP + 0.25) },
        { text: "3-1/2\" x 1/2\" RANDOM-ORIENTED\nFIBER BEARING PAD", to: pt(3, LEDGE_TOP + 0.25) },
      ],
    });

    drafting.fitCrop(ctx, detail, { margin: inch(0.35) });
    const qa = drafting.check(ctx, detail);

    // ── Place on S-505 ──
    const sheet = documents.sheet(ctx, { number: "S-505", name: "PRECAST CONNECTION DETAILS", discipline: "structure" });
    documents.place(ctx, sheet, detail, { x: inch(14), y: inch(11) });

    ctx.report("Precast connection detail", {
      structuralComponents: structural.length,
      parametric: structural.filter((c) => (c.options?.length ?? 0) > 0).map((c) => c.id),
      qa: { ok: qa.ok, items: qa.itemCount, notes: qa.noteCount, dims: qa.dimCount, issues: qa.issues },
    });
    ctx.label("Precast DT-to-IT ledge bearing detail on S-505");
  },
});
