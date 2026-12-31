// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import { bomWorkbookOptionsProblem, exportTo, type BomWorkbookOptions, type ExportedArtifact } from "@permitzip/bim-kernel/formats";
import { PlainError } from "./options";

export class BomExportError extends PlainError {}

function csvWords(name: string, raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined) return undefined;
  const words = raw.split(",").map((w) => w.trim());
  if (words.some((w) => w === "")) throw new BomExportError(`--${name} takes words separated by commas, with none empty.`);
  return words;
}

/** Parse CLI options for `mutiny export bom` and validate them with the shared kernel check. */
export function bomExportOptions(named: ReadonlyMap<string, string>, on: ReadonlySet<string>): BomWorkbookOptions {
  const rawWeeks = named.get("long-lead-over");
  let longLeadOverWeeks: number | undefined;
  if (rawWeeks !== undefined) {
    const parsed = Number(rawWeeks);
    if (!rawWeeks.trim() || !Number.isFinite(parsed) || parsed < 0) {
      throw new BomExportError(`--long-lead-over must be a number of weeks, 0 or more (got ${rawWeeks}).`);
    }
    longLeadOverWeeks = parsed;
  }
  const families = csvWords("families", named.get("families"));
  const runSystemKinds = csvWords("run-system-kinds", named.get("run-system-kinds"));
  const includeRuns = on.has("runs") || runSystemKinds !== undefined ? true : undefined;
  const statusDate = named.get("on");
  const rawAtRisk = named.get("at-risk-days");
  let atRiskWindowDays: number | undefined;
  if (rawAtRisk !== undefined) {
    const parsed = Number(rawAtRisk);
    if (!rawAtRisk.trim() || !Number.isInteger(parsed) || parsed < 0) {
      throw new BomExportError(`--at-risk-days must be a whole number of days, 0 or more (got ${rawAtRisk}).`);
    }
    atRiskWindowDays = parsed;
  }
  const options: BomWorkbookOptions = {
    ...(longLeadOverWeeks !== undefined ? { longLeadOverWeeks } : {}),
    ...(families !== undefined ? { families } : {}),
    ...(includeRuns !== undefined ? { includeRuns } : {}),
    ...(runSystemKinds !== undefined ? { runSystemKinds } : {}),
    ...(statusDate !== undefined ? { statusDate } : {}),
    ...(atRiskWindowDays !== undefined ? { atRiskWindowDays } : {}),
  };
  const problem = bomWorkbookOptionsProblem(options);
  if (problem) throw new BomExportError(`${problem}.`);
  return options;
}

/** Export the saved model's Bill of Materials and Long-Lead Timeline `.xlsx` workbook via the shared kernel `bom-xlsx` target. */
export function bomWorkbookXlsx(model: ModelState, options: BomWorkbookOptions, fileName?: string): ExportedArtifact {
  return exportTo("bom-xlsx", {
    model,
    project: { id: model.modelId || "model", name: model.modelId || "Building Model" },
    timeStamp: "1970-01-01T00:00:00.000Z",
    scope: { kind: "model" },
    ...(fileName ? { fileName } : {}),
    options: options as Readonly<Record<string, unknown>>,
  });
}
