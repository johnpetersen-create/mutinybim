import { building, defineScript, documents, units } from "@permitzip/bim-script";

/**
 * Structural keys on a framing plan: what each beam and column prints, read from values the engineer entered.
 *
 * `documents.structuralAnnotation` places a reference top of steel on a plan.
 * `building.annotateBeam` enters what the beam key prints: reactions in kips at the physical start and end, a stud
 * count, a typed grade note, and which ends are moment connections (a filled triangle at that end only).
 * `building.annotateColumn` enters the base plate and a typed grade note after it; the footing prints its own key.
 * `building.annotateDeck` names a steel deck and turns it: the symbol's lines run the way the deck spans. It refuses an
 * ordinary slab until `as` says what the slab is: `slab_on_deck` keeps a concrete slab and prints one note for both.
 *
 * Nothing here is calculated. A reaction, stud count or grade note that is not entered prints nothing. A camber of 0
 * stays in the model and prints nothing; a camber above zero prints `C=3/4"`. The top of steel prints as an offset
 * from the reference, `[-6"]`, and prints nothing when the beam is at the reference.
 */
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "column", "view", "organization"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Annotate two steel beams and a column: reactions, studs, grade note, moment ends, reference top of steel." });
    const p = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
    const level = building.level(ctx, { name: "Level 2", elevation: units.ft(12) });
    const b1 = building.beam(ctx, { level, from: p(0, 0), to: p(30, 0), section: "W18X35", camber: units.in(0.75), mark: "G-1" });
    const b2 = building.beam(ctx, { level, from: p(0, 20), to: p(30, 20), section: "W16X26", camber: units.in(0), baseOffset: units.in(-6), mark: "G-2" });
    const col = building.column(ctx, { level, at: p(0, 0), section: "W8X31", mark: "C-1", width: units.in(8), depth: units.in(8), height: units.ft(12) });
    const plan = documents.planView(ctx, { level, name: "Framing plan", scale: 96 });
    documents.structuralAnnotation(ctx, plan, {
      references: [{ id: "tos-typ", at: p(-6, 10), level, offset: units.in(0), label: "Typical TOS" }],
    });
    building.annotateBeam(ctx, b1, { reactionStart: 15, reactionEnd: 12.5, studs: 24, gradeNote: "65 KSI", startConnection: "moment", endConnection: "moment" });
    building.annotateBeam(ctx, b2, { reactionStart: 8, reactionEnd: 9, endConnection: "moment" });
    building.annotateColumn(ctx, col, { basePlate: "BP1", basePlateSize: 'PL 14"X14"X1"', gradeNote: "65 KSI" });
    const deck = building.floor(ctx, { level, points: [p(0, 0), p(30, 0), p(30, 20), p(0, 20)], thickness: units.in(1.5), classId: "struct.roof_deck", spanDirectionDeg: 0 });
    building.annotateDeck(ctx, deck, { profile: "1.5B", gauge: "22", reference: "S0.02" });
    const slab = building.floor(ctx, { level, points: [p(40, 0), p(70, 0), p(70, 20), p(40, 20)], thickness: units.in(5), material: "architecture.concrete_slab" });
    building.annotateSlab(ctx, slab, { barSize: "#4", barSpacing: units.in(12), barDirection: "EW", barLayer: "top" });
    building.annotateDeck(ctx, slab, { as: "slab_on_deck", spanDirectionDeg: 90, profile: "1.5VL", gauge: "20", reference: "S0.02" });
    ctx.report("Annotated", { beams: [b1, b2], column: col, deck, slab, view: plan });
    ctx.label("Annotate framing plan");
  },
});
