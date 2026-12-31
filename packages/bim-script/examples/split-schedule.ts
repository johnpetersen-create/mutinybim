/** Split a fixture schedule that is too tall for its sheet, and watch the rows move along when fixtures are added. See Showcase A-601 and A-602. */
import { building, defineScript, documents, equipment, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    drains: { type: "number", label: "Floor drains", default: 170, min: 1, max: 400 },
    added: { type: "number", label: "Drains added afterwards", default: 12, min: 0, max: 100 },
  },
  run(ctx, { drains, added }) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const place = (from: number, count: number) => {
      for (let i = from; i < from + count; i++) {
        equipment.place(ctx, { level, type: "builtin:plumbing-floor-drain@1", at: { x: units.ft(-600 + 8 * (i % 20)), y: units.ft(-600 - 8 * Math.floor(i / 20)) }, mark: `FD-${String(i + 1).padStart(3, "0")}` });
      }
    };
    place(0, drains);

    const view = documents.schedule(ctx, { name: "Floor drain schedule", category: "plumbing_fixture", columns: ["mark", "type_name", "level"] });
    const first = documents.sheet(ctx, { number: "P-EX1", name: "Plumbing schedules" });
    const second = documents.sheet(ctx, { number: "P-EX2", name: "Plumbing schedules" });

    // The first section fills the sheet from its top margin to its bottom margin. The rows left go in a second column
    // beside it, then on the next sheet. (`maxHeight` makes a section shorter.)
    documents.continueSchedule(ctx, view, { sheet: first });
    documents.continueSchedule(ctx, view, { sheet: first });
    documents.continueSchedule(ctx, view, { sheet: second });
    const rows = () => documents.scheduleSections(ctx, view).sections.map((s) => `${s.sheetNumber}: ${s.rows} rows`);
    ctx.report("Rows in each section", rows());

    // One live schedule: no section is touched, and the rows move along by themselves.
    place(drains, added);
    ctx.report("After adding drains", rows());
    ctx.report("What doesn't fit", documents.scheduleSections(ctx, view).problems);
    ctx.note({ publicNote: "Split a long schedule across two columns and a second sheet." });
  },
});
