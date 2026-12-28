/**
 * Four bucket bites taken out of a proposed pad, with their truck loads.
 *
 * Each bite is 6 ft by 9 ft and tapers to 4.5 ft deep at its centre, so it
 * holds 3 cubic yards in place. The pad's contours show the cuts on sheet
 * C-112, and the report totals what was hauled. A bite over a pipe, or over
 * missing ground, stops the script.
 *
 * Run it: `npm run example -- civil-bucket-cut`.
 */
import { building, civil, defineScript, documents, units } from "@permitzip/bim-script";

const ft = units.ft;

export default defineScript({
  kind: "layout",
  // The cut stops at pipes, so the script has to read all of them.
  reads: { levels: true, kinds: ["civil.grading_surface", "run_segment", "run_fitting", "part"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Cut four bucket bites out of a pad and total the truck loads on C-112." });
    ctx.label("Cut four bucket bites out of a proposed pad and report the haul");
    const level = building.level(ctx, { id: "bucket-demo-site", name: "Bucket cut site", elevation: ft(0) });

    // A synthetic pad 400 ft east of the model origin, falling 1 ft to the south.
    const corner = (x: number, y: number, elevation: number) => ({ x: ft(x), y: ft(y), elevation: ft(elevation) });
    const pad = civil.buildGradingSurface(ctx, {
      id: "gs-bucket-demo", name: "Bucket demo pad", role: "proposed", level, featureLineIds: [],
      spotPoints: [corner(400, 0, 100), corner(440, 0, 100), corner(440, 30, 101), corner(400, 30, 101)],
    });

    // Made-up site figures. Use your own soil's and your own truck's.
    const haul = { swellLow: 1.2, swellHigh: 1.35, bankKgPerM3: 1780, payloadKg: 10000, bodyM3: 7.6 };
    for (const x of [411, 417, 423, 429]) {
      civil.bucketCut(ctx, { surfaceId: pad, at: { x: ft(x), y: ft(15) }, width: ft(6), length: ft(9), depth: ft(4.5), label: "Footing pad", haul });
    }
    ctx.report("Haul", ctx.read("civil.grading_surfaces"));

    const sheet = documents.sheet(ctx, { number: "C-112", name: "Bucket Cuts", discipline: "civil", group: "Civil" });
    const plan = documents.planView(ctx, {
      level, name: "Pad after four bucket bites", scale: 48, discipline: "civil",
      crop: { from: { x: ft(396), y: ft(-4) }, to: { x: ft(444), y: ft(34) } },
    });
    documents.place(ctx, sheet, plan, { x: units.mm(400), y: units.mm(285) });
  },
});
