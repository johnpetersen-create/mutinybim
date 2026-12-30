/**
 * Declared panel load scenarios: "what if these circuits run together?"
 *
 * Each scenario names a panel's circuits, the share of their connected load
 * that runs at once (its coincidence), an optional extra starting load and
 * where those assumptions come from. electrical.loadScenarios totals each one
 * from the circuits (connected VA x coincidence + starting VA, the equivalent
 * line current, and per-phase circuit totals excluding unassigned starting VA)
 * and names the largest; a missing circuit, or one with nothing to count,
 * leaves its scenario unresolved with the reason.
 * electrical.placeLoadScenarios puts the same scenarios on a sheet as a live
 * block that reprints when a circuit changes. Pass `recordDraft: true` to
 * save the largest scenario as a `status: "draft"` decision record on the
 * panel via `electrical.recordLoadScenarioDraft` so the assumption and basis
 * travel with the model (an edit to preview and approve).
 *
 * On the Showcase it reads panel LP-1's saved circuits (the ones sheet E-170
 * prints) and changes nothing unless `recordDraft` is enabled. On any other
 * model it builds a small sample panel with two receptacle circuits and places
 * the live block on sheet E-171.
 *
 * Totals of declared assumptions, not a code demand calculation: no rating
 * is chosen and no on-site source is subtracted.
 *
 * Run it: `npm run example -- panel-load-scenarios`.
 */
import { building, defineScript, documents, electrical, equipment, units, type LoadScenarioSpec } from "@permitzip/bim-script";

const BASIS = "Example assumption, not an engineer's review.";

export default defineScript({
  kind: "layout",
  // A total needs every part, part type, circuit and catalog record: a partial read is refused.
  reads: { levels: true, kinds: ["part", "part_type", "service_link", "service_catalog", "organization", "load_point", "sheet", "determination"] },
  parameters: {
    recordDraft: { type: "boolean", default: false, label: "Save the largest scenario as a draft decision record (an edit to preview and approve)" },
  },
  notes: { publicNote: "Declared load scenarios on a sample panel, placed as a live block on sheet E-171." },
  run(ctx, { recordDraft }) {
    const showcase = ctx.model.find("lp-1");
    if (showcase?.kind === "part") {
      // Showcase: LP-1's saved circuits, by id and by the name its schedule prints.
      const scenarios: LoadScenarioSpec[] = [
        { name: "Receptacles with EF-1 starting", circuits: ["ckt-lp-gfci", "ckt-lp-rec", "ckt-lp-ef1"], coincidence: 0.75, inrushVa: 600, basis: `${BASIS} Three in four at once, plus EF-1 starting.` },
        { name: "Reception receptacles only", circuits: ["LP-1-3"], coincidence: 1, basis: `${BASIS} One circuit, all on.` },
      ];
      const result = electrical.loadScenarios(ctx, "LP-1", scenarios);
      ctx.report("Declared load scenarios on LP-1", result.rows.map((r) => ({ name: r.name, simultaneousVa: r.simultaneousVa, simultaneousA: r.simultaneousA, perPhase: r.perPhase, unresolved: r.unresolved })));
      ctx.report("Largest", result.largest ?? "none named");
      if (recordDraft) {
        const picked = scenarios.find((s) => s.name === result.largest);
        if (!picked) throw new Error("No unique largest scenario. Resolve missing circuits or ties before saving a draft.");
        ctx.note({ publicNote: "Draft a declared load scenario on LP-1 for review. No equipment rating is chosen." });
        const determinationId = electrical.recordLoadScenarioDraft(ctx, "LP-1", picked, { decidedBy: "Example engineer" });
        ctx.report("Draft decision", { determinationId, status: "draft", panelId: result.panelId, scenario: picked.name });
        ctx.label(`Record draft load scenario "${picked.name}" on LP-1 (without choosing a rating)`);
        return;
      }
      ctx.label("Read declared load scenarios on LP-1, without choosing a rating");
      return;
    }

    // Any other model: a sample 120/208 V panel with two receptacle circuits.
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const panel = equipment.place(ctx, { level, type: "builtin:panelboard-125-208-1ph@3", at: { x: units.ft(0), y: units.ft(0) }, mark: "SC-1" });
    const circuits = ["sample-circuit-1", "sample-circuit-3"];
    for (const [i, linkId] of circuits.entries()) {
      const outlets = [0, 1].map((j) => equipment.place(ctx, { level, type: "builtin:duplex-receptacle@1", at: { x: units.ft(4 + i * 6 + j * 2), y: units.ft(0) }, mark: `SC-R${i * 2 + j + 1}` }));
      ctx.edit({ type: "create_service_link", linkId, sourceId: panel.id, positions: [i * 2 + 1], electrical: { ratingA: 20 }, description: `Sample receptacles ${i + 1}`, members: outlets.map((o) => ({ elementId: o.id })) });
    }
    const scenarios: LoadScenarioSpec[] = [
      { name: "Both circuits", circuits, coincidence: 0.75, inrushVa: 300, basis: `${BASIS} Overlap with a starting allowance.` },
      { name: "First circuit only", circuits: ["SC-1-1"], coincidence: 1, basis: `${BASIS} One circuit, all on.` },
    ];
    const result = electrical.loadScenarios(ctx, panel, scenarios);
    ctx.report("Declared load scenarios on SC-1", result.rows.map((r) => ({ name: r.name, simultaneousVa: r.simultaneousVa, simultaneousA: r.simultaneousA, perPhase: r.perPhase, unresolved: r.unresolved })));

    // The same scenarios as a live block: totals are worked out each time the sheet draws.
    const sheet = documents.sheet(ctx, { number: "E-171", name: "Declared load scenarios" });
    electrical.placeLoadScenarios(ctx, sheet, panel, scenarios, { x: units.mm(40), y: units.mm(30) });
    if (recordDraft) {
      const picked = scenarios.find((s) => s.name === result.largest);
      if (!picked) throw new Error("No unique largest scenario. Resolve missing circuits or ties before saving a draft.");
      const determinationId = electrical.recordLoadScenarioDraft(ctx, panel, picked, { decidedBy: "Example engineer" });
      ctx.report("Draft decision", { determinationId, status: "draft", panelId: result.panelId, scenario: picked.name });
    }
    ctx.label(`Declared load scenarios on SC-1: largest ${result.largest ?? "none named"}`);
  },
});
