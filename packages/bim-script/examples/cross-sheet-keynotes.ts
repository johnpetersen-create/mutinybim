/**
 * Two synthetic plan sheets print different descriptions for the same key.
 * Run on a scratch model: npm run example -- cross-sheet-keynotes.
 */
import { building, defineScript, documents, equipment, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
const paper = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Set up an intentionally conflicting keynote example on scratch sheets for drawing review." });
    const level = building.level(ctx, { name: "Synthetic Keynote Review", elevation: units.ft(220) });
    const part = equipment.place(ctx, { level, type: "builtin:rtu-5-ton@3", at: at(8, 8), mark: "KEYNOTE-DEMO" });
    const tableId = "synthetic-cross-sheet-keynotes";
    const key = "KS1";
    // Keep the example independent of the host's numbering, including Showcase G-940.
    const used = new Set(ctx.model.ofKind("sheet").map(sheet => typeof sheet.number === "string" ? sheet.number.trim().toLowerCase() : ""));
    let next = 940;
    const sheetIds = [0, 1].map(i => {
      while (used.has("g-" + next)) next++;
      const number = "G-" + next++;
      const plan = documents.planView(ctx, { level, name: number + " Keynote Review", scale: 48, discipline: "mechanical" });
      const sheet = documents.sheet(ctx, { number, name: "Synthetic Keynote Review " + (i + 1), discipline: "mechanical" });
      documents.keynoteTag(ctx, { view: plan, element: part.id, key, at: at(11, 10) });
      documents.place(ctx, sheet, plan, paper(190, 130));
      documents.keynoteList(ctx, sheet, paper(35, 205), {
        tableId,
        keynotes: [{ key, text: i === 0 ? "Keep the existing curb." : "Replace the existing curb." }],
      });
      return sheet;
    });
    ctx.report("Exact cross-sheet keynote disagreements", documents.checkKeynoteConsistency(ctx, { sheetIds, tableId }));
    ctx.label("Two synthetic plans carrying competing keynote instructions");
  },
});
