// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- fixture-unit-sources
 * Shows where each fixture's water and drainage fixture units come from, in a schedule and a report.
 *
 * The lavatory's units and their source are made up. Take yours from the code edition your project has adopted.
 * The kit holds no code table, so it can't tell you whether a stated source is right.
 */
import { building, defineScript, documents, equipment, plumbing, units } from "@permitzip/bim-script";

const { ft, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "P-948", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Place sample fixtures, say where the lavatory's fixture units come from, and list every fixture's source." });
    const level = building.level(ctx, { name: "Fixture unit study", elevation: ft(400), buildingStory: false });
    const lavs = [0, 4, 8].map((x, i) => equipment.place(ctx, { level, type: "builtin:plumbing-lavatory@1", at: { x: ft(x), y: ft(0) }, mark: `L-S${i + 1}` }));
    const closet = equipment.place(ctx, { level, type: "builtin:plumbing-wc-flush-tank@1", at: { x: ft(12), y: ft(0) }, mark: "WC-S1" });

    const source = { document: "Example fixture list", edition: "Rev A", method: "public use" };
    plumbing.setFixtureUnits(ctx, {
      connectionType: "LAV",
      supply: { cold: 1.5, hot: 1.5, total: 2, source: { ...source, table: "Sheet 1, row LAV" } },
      drainage: { dfu: 1, source: { ...source, table: "Sheet 2, row LAV" } },
    });
    // One lavatory drains more than its type says, for a reason worth keeping.
    const third = lavs[2];
    if (third) ctx.edit({ type: "create_load", loads: [{ id: "lp-study-l3", anchor: { kind: "part", partId: third.id }, connectionType: "LAV", values: { dfu: 2 }, source: { kind: "engineer", ref: "Example: serves a hair wash" } }] });

    const answer = plumbing.fixtureUnitSources(ctx, [...lavs, closet]);
    ctx.report("How many values have a source", answer.counts);
    ctx.report("Drainage units and their sources", answer.rows.map((r) => ({ mark: r.mark, dfu: r.values.dfu?.value ?? null, status: r.values.dfu?.status ?? null, source: r.values.dfu?.text ?? "" })));

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "FIXTURE UNIT SOURCES" });
    const schedule = documents.schedule(ctx, { template: "plumbing:schedule_template:fixture_unit_source_schedule", name: "Sample fixture units and their sources", filters: [{ path: "mark", op: "contains", value: "-S" }] });
    documents.place(ctx, sheet, schedule, { x: mm(200), y: mm(120) });
    ctx.label("Fixture units listed with their sources");
  },
});
