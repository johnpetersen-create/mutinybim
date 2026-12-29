/**
 * A pad footing drawn with the structural graphics profile: a new structural detail view takes `struct.usgs-1`, and each graphic
 * style says what its items are with `lineRole`, so the paper widths come from the profile.
 *
 * With the profile, bars print 0.50, cut concrete 0.35, finished grade 0.35, the dimension and leaders 0.13 and the
 * earth hatch 0.09 mm. Without it (`drafting.graphicsProfile(ctx, { view, profile: null })`) the same items print at
 * their styles' pens. The profile changes widths only. The sizes drawn are illustrations, not a design.
 * Run with `npm run example -- structural-graphics-profile`.
 */
import { defineScript, units, documents, drafting } from "@permitzip/bim-script";

const inch = units.in;
const pt = (x: number, y: number) => ({ x: inch(x), y: inch(y) });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const concrete = drafting.graphicStyle(ctx, { name: "Cut concrete", fill: "opaque", cutPen: "medium", lineRole: "cut_outline" });
    const earth = drafting.graphicStyle(ctx, { name: "Earth under footing", fill: "hatch", hatch: "earth", cutPen: "thin", tone: "halftone", lineRole: "secondary" });
    const bar = drafting.graphicStyle(ctx, { name: "Footing bar", projectionPen: "wide", lineRole: "reinforcement" });
    const grade = drafting.graphicStyle(ctx, { name: "Grade", projectionPen: "medium", lineRole: "finished_grade" });

    const view = drafting.view(ctx, { name: "PAD FOOTING ON PROFILE", scale: 24, discipline: "structure" });
    drafting.region(ctx, { view, rect: { at: pt(-48, -30), width: inch(96), height: inch(30) }, style: earth });
    drafting.region(ctx, { view, rect: { at: pt(-36, -18), width: inch(72), height: inch(18) }, style: concrete });
    drafting.region(ctx, { view, rect: { at: pt(-12, 0), width: inch(24), height: inch(30) }, style: concrete });
    drafting.line(ctx, { view, from: pt(-60, 0), to: pt(-12, 0), style: grade });
    drafting.line(ctx, { view, from: pt(12, 0), to: pt(60, 0), style: grade });
    drafting.path(ctx, { view, points: [pt(-33, -15), pt(33, -15)], style: bar });
    for (const x of [-9, 9]) drafting.path(ctx, { view, points: [pt(x, 27), pt(x, -13), pt(x < 0 ? -24 : 24, -13)], bendRadius: inch(3), style: bar });
    drafting.dimension(ctx, { view, from: pt(-36, -30), to: pt(36, -30), offset: inch(0.4), kind: "linear" });
    drafting.note(ctx, { view, at: pt(84, 24), width: inch(1.6), text: "CAST-IN-PLACE CONCRETE PEDESTAL", leaders: [{ to: pt(12, 21), arrow: "filled_arrow" }] });
    drafting.note(ctx, { view, at: pt(84, -6), width: inch(1.6), text: "BOTTOM BARS, SEE SCHEDULE", leaders: [{ to: pt(27, -15), arrow: "filled_arrow" }] });
    drafting.fitCrop(ctx, view, { margin: inch(0.35) });

    const sheet = documents.sheet(ctx, { number: "S-590", name: "STRUCTURAL GRAPHICS", discipline: "structure" });
    documents.place(ctx, sheet, view, { x: inch(12), y: inch(9) });
    ctx.note({ publicNote: "A detail on the structural graphics profile, to show its paper line widths." });
    ctx.label("Pad footing on the structural graphics profile");
  },
});
