// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "../aci-concrete";
import { inUnitSystem, printableCalcText } from "../calc-words";
import { runWoodBeamColumn, runWoodMember, WOOD_BEAM_COLUMN_NOT_CHECKED, WOOD_MEMBER_NOT_CHECKED, WOOD_MEMBER_NOTICE } from "../wood-member";
import { pathDesignRecordId, woodDesignRecords, woodDesignState } from "./design-record";

/**
 * The stored design of one member of a gravity path (struct.wood_member or
 * struct.wood_beam_column), run again from its input and printed by
 * `struct.wood_design` about the gravity transfer set. A design with something
 * open prints INCOMPLETE and what is open, never a passing ratio alone.
 */

const POINTS = 10;

export function pathDesignSheet(model: ModelState, transfer: BimElement, request: CalcSheetBuildRequest, template: string): CalcSheetSpec | { readonly refused: string } {
  const key = typeof request.options?.member === "string" ? request.options.member.trim() : "";
  if (!key) return { refused: "Name the member whose design to print: options.member, a key from structural.pathMembers." };
  const r = woodDesignRecords(model.elements, transfer.id).find((x) => x.id === pathDesignRecordId(transfer.id, key));
  if (!r) return { refused: `There is no saved design for ${key} on ${transfer.id}. Save one with structural.saveWoodDesign.` };
  const units = unitSystemOf(model);
  const say = (s: string) => printableCalcText(inUnitSystem(s, units));
  const state = woodDesignState(model.elements, r, units);
  const stale = state.stale ? " (STALE design)" : "";
  const beam = key.startsWith("beam:") ? runWoodMember(r.input) : null;
  const out = beam ?? runWoodBeamColumn(r.input);
  if (!out.detail) return { refused: `The stored design no longer runs: ${out.issues.filter((x) => x.severity === "error").slice(0, 3).map((x) => x.message).join("; ")}` };
  const value = (k: string) => out.values.find((x) => x.key === k)?.value;
  const typed = (k: string, label: string, unit: string, v: number, basis: string): CalcSheetInput => ({ key: k, label, unit, bind: { from: "typed", value: round(v, 3) }, basis: printableCalcText(basis) });
  const util = Number(value("max_utilisation"));
  const open = out.detail.open;
  // A previous calc version may have saved a pass for a now-open check.
  // Label the recalculated checks with their own result, leaving the record intact.
  const status = String(value("status") ?? "incomplete").toUpperCase();
  const input = r.input;
  const list = (k: string): readonly unknown[] => (Array.isArray(input[k]) ? input[k] : []);
  const envelope = beam?.detail?.envelope ?? [];
  const last = envelope[envelope.length - 1]?.xFt ?? 0;
  const at = (x: number) => envelope.reduce((a, p) => (Math.abs(p.xFt - x) < Math.abs(a.xFt - x) ? p : a));
  const result = open.length ? "Largest demand / limit of the checks that ran (INCOMPLETE: see what is open)" : util <= 1 + 1e-9 ? "Largest demand / limit (within the limits listed)" : "Largest demand / limit (OVER: a listed check exceeds its limit)";
  return {
    template,
    title: `${r.memberKey ?? key}: ${say(r.selected ?? "")}, ${status}${stale}`,
    inputs: [
      typeof input.length_ft === "number" ? typed("length", "Length, overhangs included", "ft", input.length_ft, "from the framing") : typed("length", "Length between supports", "in", Number(input.length_in), "from the framing"),
      typed("loads", "Loads from the path, by case", "1", list(beam ? "loads" : "axial").length, String(input.load_source ?? "stated")),
      typed("max_utilisation", "Largest demand / limit", "1", util, `governs: ${String(value("governing") ?? "-")}`),
    ],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: beam ? "NDS 3.2 to 3.5, 3.10 and the product's own chapter" : "NDS 3.6, 3.7, 3.9, 3.10 and Chapter 15", edition: r.codeOfRecord.edition, note: `${String(input.method)}, the project's NDS Code of Record` },
      { section: "Not for construction", note: WOOD_MEMBER_NOTICE },
      { section: "Not checked", note: (beam ? WOOD_MEMBER_NOT_CHECKED : WOOD_BEAM_COLUMN_NOT_CHECKED).replace(/^Not checked: /, "") },
    ],
    sections: [
      {
        title: `Design status: ${status}${stale}`, headers: ["Item", "Value"],
        rows: [
          ["Status", `${status}${stale}`], ...open.map((x) => ["Open", say(x)]), ...state.reasons.map((x) => ["Stale", say(x)]),
          ["Codes of Record", printableCalcText(`NDS ${r.codeOfRecord.edition} (${r.codeOfRecord.source}); ASCE 7-${String(value("asce7_edition")).slice(2)}`)], ["Saved", `${r.savedAt}, revision ${r.revision}`],
        ],
      },
      { title: `NDS ${r.codeOfRecord.edition} checks`, headers: ["Check", "Demand vs limit", "D/C", "", "NDS"], rows: out.detail.checks.map((c) => [c.label, say(c.words), c.utilisation.toFixed(3), c.utilisation <= 1 + 1e-9 ? "WITHIN" : "OVER", c.cite.map((x) => x.clause).join(", ")]) },
      ...(last > 0 ? [{
        title: "Moment and shear envelopes along the member", headers: ["At", "M+", "M-", "V+", "V-"],
        rows: Array.from({ length: POINTS + 1 }, (_, i) => at((last * i) / POINTS)).map((p) => [say(`${round(p.xFt, 2)} ft`), say(`${Math.round(p.mMax)} lb·ft`), say(`${Math.round(p.mMin)} lb·ft`), say(`${Math.round(p.vMax)} lb`), say(`${Math.round(p.vMin)} lb`)]),
      }] : []),
      { title: "Steps", headers: ["Step", "Working"], rows: out.steps.filter((x) => !out.detail?.checks.some((c) => c.label === x.label)).slice(0, 30).map((x) => [printableCalcText(x.label), say(x.detail)]) },
    ],
    result: { key: "max_utilisation", label: result },
  };
}
