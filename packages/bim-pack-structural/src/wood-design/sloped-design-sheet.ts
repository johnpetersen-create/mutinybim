// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetInput, CalcSheetSpec } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "../aci-concrete";
import { inUnitSystem, printableCalcText } from "../calc-words";
import { runWoodSlopedMember, WOOD_SLOPED_MEMBER_NOT_CHECKED, WOOD_SLOPED_MEMBER_NOTICE } from "../wood-engineering/sloped-member";
import { slopedDesignRecordId, woodDesignRecords, woodDesignState } from "./design-record";

/** The stored design of a sloped member, or of a pair by its rafter tie (`struct.wood_sloped_member`), run again from its input. */
export function slopedDesignSheet(model: ModelState, framing: BimElement, key: string, template: string): CalcSheetSpec | { readonly refused: string } {
  const r = woodDesignRecords(model.elements, framing.id).find((x) => x.id === slopedDesignRecordId(framing.id, key));
  if (!r) return { refused: `There is no saved design for roof member ${key} on ${framing.id}. Save one with structural.saveWoodDesign.` };
  const units = unitSystemOf(model);
  const say = (s: string) => printableCalcText(inUnitSystem(s, units));
  const state = woodDesignState(model.elements, r, units);
  const stale = state.stale ? " (STALE design)" : "";
  const out = runWoodSlopedMember(r.input);
  if (!out.detail) return { refused: `The stored design no longer runs: ${out.issues.filter((x) => x.severity === "error").slice(0, 3).map((x) => x.message).join("; ")}` };
  const { open, checks } = out.detail;
  const worst = checks.reduce<(typeof checks)[number] | null>((a, b) => (a && a.utilisation >= b.utilisation ? a : b), null);
  const util = worst?.utilisation ?? 0;
  const status = r.status.toUpperCase();
  const typed = (k: string, label: string, unit: string, v: number, basis: string): CalcSheetInput => ({ key: k, label, unit, bind: { from: "typed", value: round(v, 3) }, basis: printableCalcText(basis) });
  const runs = Array.isArray(r.input.runs_ft) ? r.input.runs_ft.map(Number) : [];
  return {
    template,
    title: `${runs.length > 1 ? "Rafter pair at tie" : "Sloped member"} ${key}: ${say(r.selected ?? "")}, ${status}${stale}`,
    inputs: [
      ...runs.map((x, n) => typed(`run_${n + 1}`, `Run on plan${runs.length > 1 ? `, side ${n + 1}` : ""}`, "ft", x, "from the framing")),
      typed("rise", "Rise along the member", "in", Number(r.input.rise_in), "from the framing"),
      typed("loads", "Loads stated", "1", Array.isArray(r.input.loads) ? r.input.loads.length : 0, String(r.input.load_source ?? "stated")),
      typed("max_utilisation", open.length ? "Largest demand / limit of the checks that ran" : "Largest demand / limit", "1", util, `governs: ${worst?.label ?? "-"}`),
    ],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "NDS 3.3 to 3.9 and Chapter 15", edition: r.codeOfRecord.edition, note: `${String(r.input.method)}, the project's NDS Code of Record` },
      { section: "Not for construction", note: WOOD_SLOPED_MEMBER_NOTICE },
      { section: "Not checked", note: WOOD_SLOPED_MEMBER_NOT_CHECKED.replace(/^Not checked: /, "") },
    ],
    sections: [
      {
        title: `Design status: ${status}${stale}`, headers: ["Item", "Value"],
        rows: [["Status", `${status}${stale}`], ...open.map((x) => ["Open", say(x)]), ...state.reasons.map((x) => ["Stale", say(x)]), ["Code of Record", printableCalcText(`NDS ${r.codeOfRecord.edition} (${r.codeOfRecord.source})`)], ["Saved", `${r.savedAt}, revision ${r.revision}`]],
      },
      { title: `NDS ${r.codeOfRecord.edition} checks`, headers: ["Check", "Demand vs limit", "D/C", ""], rows: checks.map((c) => [c.label, say(c.words), c.utilisation.toFixed(3), c.utilisation <= 1 + 1e-9 ? "WITHIN" : "OVER"]) },
      { title: "Steps", headers: ["Step", "Working"], rows: out.steps.filter((x) => !checks.some((c) => c.label === x.label)).slice(0, 30).map((x) => [printableCalcText(x.label), say(x.detail)]) },
    ],
    result: { key: "max_utilisation", label: open.length ? "Largest demand / limit of the checks that ran (INCOMPLETE: see what is open)" : util <= 1 + 1e-9 ? "Largest demand / limit (within the limits listed)" : "Largest demand / limit (OVER: a listed check exceeds its limit)" },
  };
}
