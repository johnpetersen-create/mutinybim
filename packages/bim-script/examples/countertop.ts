/**
 * A countertop over three cabinets with a sink cutout, checked before and after the sink goes in, and a live block.
 *
 * The top takes its height, depth and line from the cabinets. What is under it and in its cutouts is read from where
 * things stand. The overhang, strip and thickness are yours: none is assumed. Nothing here checks its strength.
 *
 * Run it: `npm run example -- countertop`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "A-1144", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Draw a countertop over three sample cabinets and list it on a new sheet." });
    const level = building.level(ctx, { name: "Countertop sample level", elevation: units.ft(500) });
    const cabinets = [300, 900, 1500].map((x, i) => building.furniture(ctx, { id: `counter-base-${i + 1}`, category: "casework", level, at: at(x, 300), width: mm(600), depth: mm(600), height: mm(860), label: "Base cabinet" }));
    const top = building.countertop(ctx, {
      casework: cabinets, overhang: { start: mm(20), end: mm(20), right: mm(40) }, thickness: mm(30), material: "architecture.quartz_counter", mark: "CT-1",
      cutouts: [{ at: at(900, 300), width: mm(500), depth: mm(400) }],
    });
    const limits = { maxReach: mm(150), minStrip: mm(75) };
    const tell = (title: string) => ctx.report(title, building.countertopReport(ctx, { ids: [top], ...limits }).map((t) => ({ areaM2: Number(t.areaM2.toFixed(3)), outerEdgeMm: t.outerEdgeMm, furthestMm: t.furthestMm, cutouts: t.cutouts, problems: t.problems.map((p) => p.message) })));
    tell("Before the sink");
    building.furniture(ctx, { id: "counter-sink", level, at: at(900, 300), width: mm(480), depth: mm(380), height: mm(190), baseOffset: mm(700), label: "Sink" });
    tell("With the sink in");

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "COUNTERTOPS", discipline: "architecture" });
    documents.placeCalcBlock(ctx, sheet, "architecture.countertops", { x: mm(20), y: mm(20) }, { title: "SAMPLE COUNTERTOP", options: { ids: top, maxReachMm: 150, minStripMm: 75 } });
  },
});
