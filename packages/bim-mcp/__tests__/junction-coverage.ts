// SPDX-License-Identifier: Apache-2.0
import type { ClashReport } from "@permitzip/bim-script";

// A narrower read can still give exactly the same findings. Assert its own
// coverage before comparing every other field with the unrestricted read.
export function checkedJunctions(report: unknown, partial: boolean, level?: string) {
  const { coverage, ...result } = report as ClashReport;
  const touched = result.scope === "touched";
  const limits = [...(touched ? ["touched elements"] : []), ...(level ? ["level"] : []), ...(partial ? ["partial read"] : [])];
  if (limits.length === 0) expect(coverage).toEqual({ whole_model: true });
  else {
    expect(coverage).toMatchObject({ whole_model: false, limited_by: limits });
    if (level) expect(coverage.looked_at).toContain(JSON.stringify(level));
    if (partial) expect(coverage.looked_at).toContain("only the part of the model that was read");
    if (touched) expect(coverage.elements).toBeGreaterThanOrEqual(0);
    expect(coverage.whole_model_check).toContain('scope: "all"');
    expect(coverage.note).toBe(result.total === 0 ? "This 0 does not clear the model." : undefined);
  }
  return result;
}

export function checkedRows(rows: unknown, label: string, partial: boolean) {
  const report = rows as { label: string; value: unknown }[];
  expect(report.some(row => row.label === label)).toBe(true);
  return report.map(row => row.label === label ? { ...row, value: checkedJunctions(row.value, partial) } : row);
}
