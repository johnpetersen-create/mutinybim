// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { distributionOf, hotConductors, PHASE_NAMES } from "./connections/systems";
import { LOAD_SCENARIO_LIMITS, loadScenarioSchema, loadScenarios, type LoadScenario } from "./load-scenarios";

/**
 * `electrical.load_scenarios` as a live block on a sheet (#2323): the panel
 * is the block's subject and the declared scenarios are stored as the block's
 * options. Each time the sheet draws, the scenarios are totalled on the model
 * as it stands, with the same function `electrical.loads` uses, so an edit to
 * a circuit reprints the totals and an undo prints them as before. Totals of
 * declared assumptions, not a code demand calculation.
 *
 * A saved block holds scalar options only (a string of at most 400
 * characters, a number or a boolean), so each scenario is stored as five
 * keys: `s<n>_name`, `s<n>_circuits` (circuit ids or names separated by
 * "; "), `s<n>_coincidence`, `s<n>_inrush_va` (optional) and `s<n>_basis`.
 */

export const LOAD_SCENARIO_SHEET_ID = "electrical.load_scenarios";

/** What a saved block option holds. */
export type BlockOptionValue = string | number | boolean;

const OPTION_TEXT_MAX = 400;
const FIELDS = ["name", "circuits", "coincidence", "inrush_va", "basis"] as const;
const CIRCUIT_SEPARATOR = "; ";

/** The block options for these scenarios, or the reason they can't be stored on a block. */
export function loadScenarioBlockOptions(scenarios: readonly LoadScenario[]): Readonly<Record<string, BlockOptionValue>> | { readonly refused: string } {
  if (scenarios.length === 0 || scenarios.length > LOAD_SCENARIO_LIMITS.scenarios) return { refused: `Give 1 to ${LOAD_SCENARIO_LIMITS.scenarios} scenarios.` };
  const out: Record<string, BlockOptionValue> = {};
  for (const [i, s] of scenarios.entries()) {
    const n = i + 1;
    if (s.circuits.some((c) => c.includes(";"))) return { refused: `Scenario ${n}: a circuit id or name with ";" can't be stored on a sheet block.` };
    const circuits = s.circuits.map((c) => c.trim()).join(CIRCUIT_SEPARATOR);
    for (const [field, text] of [["name", s.name], ["circuits", circuits], ["basis", s.basis]] as const) {
      if (text.length > OPTION_TEXT_MAX) return { refused: `Scenario ${n}'s ${field} is ${text.length} characters; a sheet block stores at most ${OPTION_TEXT_MAX}. Shorten it${field === "circuits" ? " or use fewer circuits" : ""}.` };
    }
    out[`s${n}_name`] = s.name;
    out[`s${n}_circuits`] = circuits;
    out[`s${n}_coincidence`] = s.coincidence;
    if (s.inrush_va !== undefined) out[`s${n}_inrush_va`] = s.inrush_va;
    out[`s${n}_basis`] = s.basis;
  }
  return out;
}

/** The scenarios stored on a block, checked as the read checks them; refused in words. */
export function scenariosFromBlockOptions(options: Readonly<Record<string, unknown>> | undefined): readonly LoadScenario[] | { readonly refused: string } {
  const o = options ?? {};
  const key = /^s([1-9]\d*)_(name|circuits|coincidence|inrush_va|basis)$/;
  const unknown = Object.keys(o).filter((k) => !key.test(k));
  if (unknown.length > 0) return { refused: `The load scenario block takes s<n>_${FIELDS.join(", s<n>_")} (n from 1 to ${LOAD_SCENARIO_LIMITS.scenarios}); ${unknown.join(", ")} is not one of them.` };
  const numbers = [...new Set(Object.keys(o).map((k) => Number(key.exec(k)?.[1])))].sort((a, b) => a - b);
  if (numbers.length === 0) return { refused: "Give at least one scenario: s1_name, s1_circuits, s1_coincidence and s1_basis." };
  if (numbers.some((n, i) => n !== i + 1) || numbers.length > LOAD_SCENARIO_LIMITS.scenarios) return { refused: `Number the scenarios 1 to ${LOAD_SCENARIO_LIMITS.scenarios} with no gaps; this block has ${numbers.join(", ")}.` };
  const out: LoadScenario[] = [];
  for (const n of numbers) {
    const circuits = o[`s${n}_circuits`];
    const parsed = loadScenarioSchema.safeParse({
      name: o[`s${n}_name`],
      circuits: typeof circuits === "string" ? circuits.split(";").map((c) => c.trim()).filter((c) => c.length > 0) : circuits,
      coincidence: o[`s${n}_coincidence`],
      ...(o[`s${n}_inrush_va`] !== undefined ? { inrush_va: o[`s${n}_inrush_va`] } : {}),
      basis: o[`s${n}_basis`],
    });
    if (!parsed.success) return { refused: `Scenario ${n}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ")}.` };
    out.push(parsed.data);
  }
  return out;
}

const va = (v: number | null) => (v === null ? "-" : Math.round(v).toLocaleString("en-US"));
const printable = (text: string) => text.replace(/…/g, "...").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

export function loadScenarioSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  if (request.subjectId === undefined) return { refused: "Place the load scenario block for a panel: its subject is the panel whose circuits the scenarios name." };
  const scenarios = scenariosFromBlockOptions(request.options);
  if ("refused" in scenarios) return scenarios;
  const answer = loadScenarios(model, request.subjectId, scenarios);
  if ("refused" in answer) return answer;
  const panelPart = model.elements[request.subjectId];
  const panelInfo = panelPart?.kind === "part" ? distributionOf(model.elements, panelPart) : null;
  const phaseLabels = answer.rows.find((r) => r.perPhase !== null)?.perPhase?.map((p) => p.phase)
    ?? PHASE_NAMES.slice(0, panelInfo ? hotConductors(panelInfo.system) : 3);
  const resolved = answer.rows.filter((r) => r.simultaneousVa !== null);
  const unresolved = answer.rows.length - resolved.length;
  const peak = answer.largestCandidates.length > 0 ? (resolved.find((r) => r.name === answer.largestCandidates[0])?.simultaneousVa ?? null) : null;
  const largest = answer.largest ?? (answer.largestCandidates.length > 1 ? `tie: ${answer.largestCandidates.join(", ")}` : "none (a scenario is unresolved)");
  return {
    template: LOAD_SCENARIO_SHEET_ID,
    title: `${answer.panel} declared load scenarios (${answer.system}): largest ${printable(largest)}`,
    inputs: [
      ...resolved.map((r, i) => ({ key: `scenario_${i + 1}`, label: printable(r.name), unit: "VA", bind: { from: "typed" as const, value: r.simultaneousVa as number }, basis: printable(r.basis) })),
      ...(peak !== null ? [{ key: "largest", label: "Largest declared simultaneous load", unit: "VA", bind: { from: "typed" as const, value: peak }, basis: "the larger of the totals above" }] : []),
      ...(unresolved > 0 ? [{ key: "unresolved", label: "Scenarios left unresolved", unit: "1", bind: { from: "typed" as const, value: unresolved }, basis: "no total is printed for them" }] : []),
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: answer.notes.map((note, i) => ({ section: i === 0 ? "Declared assumptions" : "Note", note })),
    sections: [
      {
        title: "Scenarios",
        headers: ["Scenario", "Circuits", "Connected VA", "Coincidence", "Starting VA", "Simultaneous VA", "Equivalent A"],
        rows: answer.rows.map((r) => [
          printable(r.name),
          r.circuits.map((c) => c.name).join(", ") || "-",
          r.connectedVa === null ? `${va(r.knownConnectedVa)} found` : va(r.connectedVa),
          String(r.coincidence),
          r.inrushVa === null ? "none declared" : va(r.inrushVa),
          r.simultaneousVa === null ? "UNRESOLVED" : va(r.simultaneousVa),
          r.simultaneousA === null ? "-" : r.simultaneousA.toFixed(1),
        ]),
      },
      {
        title: "Per-phase circuit totals (excludes unassigned starting VA)",
        headers: ["Scenario", ...phaseLabels.map((p) => `Phase ${p}`), "Unassigned starting VA"],
        rows: answer.rows.map((r) => [
          printable(r.name),
          ...phaseLabels.map((phase) => {
            if (r.perPhase === null) return "UNRESOLVED";
            const cell = r.perPhase.find((p) => p.phase === phase);
            return cell ? `${va(cell.simultaneousVa)} VA (${cell.simultaneousA.toFixed(1)} A)` : "-";
          }),
          r.inrushVa === null ? "none declared" : va(r.inrushVa),
        ]),
      },
      { title: "Basis", headers: ["Scenario", "Where the assumptions come from"], rows: answer.rows.map((r) => [printable(r.name), printable(r.basis)]) },
      {
        title: "Why a scenario has no total",
        headers: ["Scenario", "Reason"],
        rows: unresolved > 0 ? answer.rows.flatMap((r) => r.unresolved.map((why) => [printable(r.name), printable(why)])) : [["(none)", "every circuit named was found with a load to count"]],
      },
    ],
    // Every row resolved gives a largest total (tied or not); otherwise the count left unresolved is the answer.
    result: peak !== null ? { key: "largest", label: "Largest declared simultaneous load" } : { key: "unresolved", label: "Scenarios left unresolved" },
  };
}

export const LOAD_SCENARIO_SHEET: CalcSheetTemplateRow = {
  id: LOAD_SCENARIO_SHEET_ID,
  label: "Declared panel load scenarios",
  discipline: "electrical",
  subjectKinds: ["part"],
  // The circuits, their members and the members' types all feed a total: redraw on any change.
  readsWholeModel: true,
  build: (model, request) => loadScenarioSheetSpec(model, request),
};
