import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const guid = z.string().regex(/^[0-3][0-9A-Za-z_$]{21}$/);
const value = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("length"), unit: z.literal("mm"), value: z.number().finite() }),
  z.strictObject({ kind: z.literal("angle"), unit: z.literal("deg"), value: z.number().min(0).lt(180) }),
  z.strictObject({ kind: z.literal("boolean"), value: z.boolean() }),
  z.strictObject({ kind: z.literal("global-id"), value: guid }),
]).nullable();
const outcome = z.enum(["preserved", "changed", "unread", "not-carried"]);
const section = z.enum(["fieldChecks", "openingGeometryChecks"]);
const compactCheck = z.object({ label: z.string().min(1), sourceField: z.string().min(1), outcome, sourceValue: value, branchValue: value });
const reportSchema = z.object({ objectEvidence: z.object({ total: z.number().int().nonnegative(),
  rows: z.array(z.object({ sourceId: z.string(), outcome: z.enum(["converted", "linked", "unreadable"]),
    fieldChecks: z.array(compactCheck).optional(), openingGeometryChecks: z.array(compactCheck).optional() })) }) });
const expectationsSchema = z.array(z.strictObject({
  sourceId: guid, section, label: z.string().min(1), expected: outcome, sourceValue: value, branchValue: value,
})).min(1);
type Value = z.infer<typeof value>;

function equal(a: Value, b: Value): boolean {
  return a === null || b === null ? a === b : a.kind === b.kind && a.value === b.value;
}

/** Check what a receipt attests. This is not a second IFC geometry reader. */
export function checkFidelity(reportInput: unknown, expectationsInput: unknown) {
  const { objectEvidence: { total, rows } } = reportSchema.parse(reportInput);
  const expectations = expectationsSchema.parse(expectationsInput);
  if (total < rows.length) throw new Error("Receipt row count exceeds the stated source total");
  const failures: string[] = [];
  for (const row of rows) {
    for (const part of ["fieldChecks", "openingGeometryChecks"] as const) {
      const checks = row[part];
      if (!checks) continue;
      if (row.outcome !== "converted") failures.push(`${row.sourceId}: non-converted row carries ${part}`);
      const labels = new Set<string>();
      for (const check of checks) {
        const { label, sourceValue, branchValue } = check;
        if (labels.has(label)) failures.push(`${row.sourceId}: duplicate ${part} claim for ${label}`);
        labels.add(label);
        const allowed = part === "fieldChecks" ? ["length", "boolean", "global-id"] : ["length", "angle"];
        if ((sourceValue && !allowed.includes(sourceValue.kind)) || (branchValue && !allowed.includes(branchValue.kind))) {
          failures.push(`${row.sourceId} ${label}: wrong value kind for ${part}`);
        }
        const calculated = sourceValue === null ? "unread" : branchValue === null ? "not-carried"
          : equal(sourceValue, branchValue) ? "preserved" : "changed";
        if (calculated !== check.outcome) failures.push(`${row.sourceId} ${label}: claimed ${check.outcome}, values say ${calculated}`);
      }
    }
  }

  const verified = expectations.map((expectation) => {
    const selection = rows.filter((row) => row.sourceId === expectation.sourceId);
    const candidate = selection.length === 1 && selection[0]?.outcome === "converted" ? selection[0][expectation.section] : undefined;
    const matches = candidate?.filter((check) => check.label === expectation.label);
    const actual = matches?.length === 1 ? matches[0]! : null;
    const pass = actual !== null && actual.outcome === expectation.expected
      && equal(actual.sourceValue, expectation.sourceValue) && equal(actual.branchValue, expectation.branchValue);
    if (!pass) failures.push(`${expectation.sourceId} ${expectation.label}: no unique matching claim with the expected values`);
    return { ...expectation, actual, pass };
  });

  return { format: "mutiny-formal-ifc-fidelity/1", scope: "listed receipt fields only", pass: failures.length === 0,
    sourceObjects: total, receiptRows: rows.length, truncated: rows.length < total, verified, failures };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , report, expected] = process.argv;
    if (process.argv.length !== 4 || !report || !expected || [report, expected].some((file) => statSync(file).size > 4 * 1024 * 1024)) {
      throw new Error("Specify a report JSON and an expectations JSON, at most 4 MiB each");
    }
    const reportBytes = readFileSync(report);
    const expectedBytes = readFileSync(expected);
    const result = checkFidelity(JSON.parse(reportBytes.toString("utf8")), JSON.parse(expectedBytes.toString("utf8")));
    console.log(JSON.stringify({ ...result, reportSha256: createHash("sha256").update(reportBytes).digest("hex"),
      expectationsSha256: createHash("sha256").update(expectedBytes).digest("hex") }, null, 2));
    process.exitCode = result.pass ? 0 : 1;
  } catch (error) {
    console.error(`Fidelity check could not run: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
