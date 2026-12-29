import { building, defineScript, structural, units } from "@permitzip/bim-script";

/**
 * A bare steel deck canopy, loads to footings.
 *
 * The deck is its own element, not a slab. It spans between three beams, which bear on two girders, on four columns, on
 * four footings. Its weight, superimposed dead load and live load go down that path. The allowable load and span are
 * what the engineer reads from the deck maker's table, with the source; none is built in. Every value here is synthetic.
 * Wind uplift and diaphragm shear are not checked.
 */
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "A steel deck canopy on beams, girders, columns and footings, checked against stated deck values." });
    const p = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
    const ground = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const top = building.level(ctx, { name: "Canopy", elevation: units.ft(10) });
    for (const [x, y] of [[0, 0], [20, 0], [0, 20], [20, 20]] as const) {
      const column = building.column(ctx, { level: ground, at: p(x, y), section: "W8X31", height: units.ft(10) });
      const footing = building.footing(ctx, { level: ground, at: p(x, y), width: units.ft(4), depth: units.ft(4), thickness: units.in(12), classId: "struct.footing_pad" });
      building.annotateColumn(ctx, column, { footing });
    }
    const [south, north] = [0, 20].map((y) => building.beam(ctx, { level: top, from: p(0, y), to: p(20, y), section: "W12X26", mark: "G-1" }));
    if (!south || !north) return;
    for (const x of [0, 20]) building.beam(ctx, { level: top, from: p(x, 0), to: p(x, 20), section: "W10X33", mark: "B-1" });
    // The middle beam frames into the girders, not onto columns, so it names them: the load path never guesses a girder.
    building.beam(ctx, { level: top, from: p(10, 0), to: p(10, 20), section: "W10X33", mark: "B-2", values: { "struct.start_support": south, "struct.end_support": north } });
    const deck = building.metalDeck(ctx, {
      level: top, points: [p(0, 0), p(20, 0), p(20, 20), p(0, 20)], spanDirectionDeg: 0, occupancy: "struct.roof_ordinary",
      profile: "1.5B", gauge: "22", reference: "S0.02",
      selfWeightPsf: 2, superimposedDeadPsf: 5, allowableLoadPsf: 40, maxSpan: units.ft(10), capacitySource: "Synthetic table, not a maker's",
    });
    const [check] = structural.metalDeckChecks(ctx, [deck]);
    ctx.report("Deck check", check ?? null);
    ctx.label("Lay a steel deck canopy");
  },
});
