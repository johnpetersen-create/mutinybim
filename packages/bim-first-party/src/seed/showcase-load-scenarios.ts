// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { LOAD_SCENARIO_SHEET_ID, loadScenarioBlockOptions, type LoadScenario } from "@permitzip/bim-pack-electrical";

/**
 * Sheet E-170 (#2323): two declared simultaneous-load scenarios on panel
 * LP-1's saved circuits, as a live block. The scenarios (which circuits run
 * together, a coincidence, a starting allowance and where the assumptions
 * come from) are stored on the block; the totals are worked out from the
 * circuits each time the sheet draws, so a load edit reprints them and an
 * undo prints them as before. No rating is chosen and nothing on LP-1
 * changes.
 */

export const LOAD_SCENARIOS_SHEET = "sheet-e170-load-scenarios";
export const LOAD_SCENARIOS_BLOCK = "calc-e170-load-scenarios";
export const LOAD_SCENARIOS_PANEL = "lp-1";

const BASIS = "Illustrative Showcase assumption, not an engineer's review.";

/** The two scenarios the block holds. */
export const LOAD_SCENARIOS: readonly LoadScenario[] = [
  { name: "Receptacles with EF-1 starting", circuits: ["ckt-lp-gfci", "ckt-lp-rec", "ckt-lp-ef1"], coincidence: 0.75, inrush_va: 600, basis: `${BASIS} Three in four of the connected load at once, plus a starting allowance for EF-1.` },
  { name: "Reception receptacles only", circuits: ["LP-1-3"], coincidence: 1, basis: `${BASIS} One circuit, all on; no starting load declared.` },
];

export function showcaseLoadScenariosSheet(): readonly Command[] {
  const options = loadScenarioBlockOptions(LOAD_SCENARIOS);
  if ("refused" in options) throw new Error(`showcase: E-170 ${options.refused}`);
  const SHEET = LOAD_SCENARIOS_SHEET;
  return [
    { type: "create_sheet", sheetId: SHEET, number: "E-170", name: "DECLARED PANEL LOAD SCENARIOS", discipline: "electrical", group: "Electrical", sortOrder: 570, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-e170-load-scenarios", ownerId: SHEET, at: { x: 19, y: 21 }, width: 150, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: DECLARED LOAD SCENARIOS ON PANEL LP-1", bold: true }] },
        { runs: [{ text: "What if these circuits run together? Each scenario names LP-1 circuits, the share of their connected load that runs at once (coincidence) and any extra starting load, with where those assumptions come from." }] },
        { runs: [{ text: "The block totals each scenario from the saved circuits every time this sheet is drawn: connected VA x coincidence + starting VA, the equivalent line current at 208 V, and per-phase circuit totals (excluding unassigned starting VA). The larger is named. A missing circuit, or one with nothing to count, prints UNRESOLVED with the reason instead of a total." }] },
        { runs: [{ text: "READ IT IN A SCRIPT", bold: true }] },
        { runs: [{ text: "electrical.loadScenarios(ctx, \"LP-1\", scenarios) gives the same rows and per-phase totals; electrical.placeLoadScenarios puts them on a sheet; electrical.recordLoadScenarioDraft saves a scenario as a draft decision. The panel-load-scenarios example runs all three." }] },
        { runs: [{ text: "Totals of declared assumptions, not a code demand calculation. The amps are an equivalent line current, not a phase current or a rating. No rating is chosen and no on-site source is subtracted." }] },
      ],
    },
    {
      type: "add_field_block", itemId: LOAD_SCENARIOS_BLOCK, sheetId: SHEET, at: { x: 180, y: 18 }, textSize: 1.6,
      block: { template: "Declared panel load scenarios", title: "LP-1 DECLARED LOAD SCENARIOS (LIVE)", subjectId: LOAD_SCENARIOS_PANEL, calc: { template: LOAD_SCENARIO_SHEET_ID, options } },
    },
  ];
}
