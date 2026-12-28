import type { ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { PHOTOMETRIC_SHEET_RULE_ID, lightingSheets, photometricSheetIssues, photometricSheetReport } from "../lint/photometric-sheet";

/**
 * `electrical.lighting_sheet_check` as a live, project-wide block: every
 * sheet that places a plan with normal photometrics, whether each plan's
 * overlay adds anything to the print, the photometric summary schedules on
 * the same sheet and their rows, and the `photometric-sheet-incomplete`
 * findings in the rule's own words. Worked out on every read; a sheet
 * holding it redraws on any model edit. A drawing check, not a lighting
 * level or code check.
 */

export const LIGHTING_SHEET_CHECK_ID = "electrical.lighting_sheet_check";

/** Plain characters a printed sheet's font has. */
const printable = (text: string) => text.replace(/…/g, "...").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

export function lightingSheetCheckSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const unknown = Object.keys(request.options ?? {});
  if (unknown.length > 0) return { refused: `The lighting sheet check takes no options; ${unknown.join(", ")} is not one of them.` };
  const sheets = lightingSheets(model);
  const plans: string[][] = [];
  const summaries: string[][] = [];
  const findings: string[][] = [];
  const notChecked: string[][] = [];
  for (const sheet of sheets) {
    const number = printable(sheet.number || sheet.id);
    let report;
    try {
      report = photometricSheetReport(model, sheet);
    } catch (err) {
      notChecked.push([number, printable(err instanceof Error ? err.message : String(err))]);
      continue;
    }
    if (!report) continue;
    for (const p of report.plans) plans.push([number, printable(p.name), p.overlayDrawn ? "drawn" : "nothing drawn"]);
    if (report.summaries.length === 0) summaries.push([number, "(none on this sheet)", "-"]);
    for (const s of report.summaries) summaries.push([number, printable(s.name), s.problem ? `0 (${printable(s.problem)})` : String(s.rows)]);
    for (const issue of photometricSheetIssues(report, sheet.number || sheet.title || sheet.id)) findings.push([number, printable(issue.message)]);
  }
  return {
    template: LIGHTING_SHEET_CHECK_ID,
    title: `Lighting sheets: ${sheets.length} checked, ${findings.length} finding${findings.length === 1 ? "" : "s"}`,
    inputs: [{ key: "findings", label: "Findings", unit: "1", bind: { from: "typed", value: findings.length }, basis: `${PHOTOMETRIC_SHEET_RULE_ID}, on every sheet that places a plan with normal photometrics` }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "What it checks", note: "A plan with normal photometrics must add its grid to the printed sheet, and the same sheet must place a photometric summary schedule that has rows." },
      { section: "Left to other checks", note: "Lighting levels: photometrics-normal-illuminance. Viewports off the paper or overlapping: viewport-off-sheet." },
    ],
    sections: [
      { title: "Plans with normal photometrics", headers: ["Sheet", "Plan", "Overlay on the print"], rows: plans.length > 0 ? plans : [["(none)", "no sheet places a plan with normal photometrics", "-"]] },
      { title: "Photometric summary schedules on those sheets", headers: ["Sheet", "Schedule", "Rows"], rows: summaries.length > 0 ? summaries : [["(none)", "-", "-"]] },
      { title: "Findings", headers: ["Sheet", "Finding"], rows: findings.length > 0 ? findings : [["(none)", "every lighting sheet draws its overlay and a summary with rows"]] },
      ...(notChecked.length > 0 ? [{ title: "Not checked", headers: ["Sheet", "Why"], rows: notChecked }] : []),
    ],
    result: { key: "findings", label: "Lighting sheet findings" },
  };
}

export const LIGHTING_SHEET_CHECK: CalcSheetTemplateRow = {
  id: LIGHTING_SHEET_CHECK_ID,
  label: "Lighting sheet check: overlay drawn and summary schedule with rows",
  discipline: "electrical",
  readsWholeModel: true,
  build: (model, request) => lightingSheetCheckSpec(model, request),
};
