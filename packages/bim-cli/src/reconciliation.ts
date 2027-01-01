// SPDX-License-Identifier: Apache-2.0
import { parseBranchModelId, planReconciliationSelection, projectModelForAudience } from "@permitzip/bim-kernel";
import { reconciliationReport, reconciliationValuesSchema } from "@permitzip/bim-script";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { localImportBranches, stageReconciliation } from "@permitzip/bim-sync/import-land";
import type { MutinyIo, Out, Parsed } from "./cli";
import { parseModelFile } from "./model-file";
import { PlainError, UsageError } from "./options";

async function inputFile(io: MutinyIo, path: string) {
  const bytes = await io.readFileIfExists(path);
  if (!bytes) throw new PlainError("No model file at " + path);
  const model = parseModelFile(new TextDecoder().decode(bytes), path);
  if (parseBranchModelId(model.modelId)) throw new PlainError("Use a Main snapshot for each input.");
  return { model, unchanged: async () => {
    const current = await io.readFileIfExists(path);
    return current !== null && Buffer.from(bytes).equals(current);
  } };
}

/** Paths come only from the CLI. A script value cannot request a file read or a write. */
export async function runReconciliation(io: MutinyIo, p: Parsed, out: Out): Promise<number> {
  const to = p.named.get("model"), from = p.named.get("source-model"), target = p.named.get("out");
  const apply = p.on.has("apply");
  if (!to || !from || p.positional.length !== 1 || apply !== !!target ||
      [...p.named.keys()].some(k => !["model", "source-model", "values", "out"].includes(k)) ||
      [...p.on].some(k => !["apply", "json"].includes(k))) {
    throw new UsageError("Use run host.reconciliation --model <destination> --source-model <source> [--values <json>] [--apply --out <new.server.json>].");
  }
  const destination = await inputFile(io, to), source = await inputFile(io, from);
  const main = destination.model;
  let values: unknown;
  try { values = JSON.parse(p.named.get("values") ?? "{}"); }
  catch { throw new UsageError("Supply a JSON object for --values."); }
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new UsageError("Supply a JSON object for --values.");
  const input = reconciliationValuesSchema.safeParse({ source: source.model.modelId, ...values });
  if (!input.success) throw new UsageError(input.error.issues[0]?.message ?? "Check the selection.");
  const request = input.data;
  if (request.snapshot) throw new UsageError("Verifying a retained fork requires a connected account.");
  if (request.markReviewed || request.unlink) throw new UsageError("Personal review markers require a connected account.");
  if (request.source !== source.model.modelId || (request.revision !== null && request.revision !== source.model.revision) ||
      (request.destination !== undefined && request.destination !== main.revision)) {
    throw new PlainError("The source or destination changed. Compare the two files again.");
  }
  if (main.modelId === request.source) throw new PlainError("Choose two independently authored models.");
  if (apply && !request.name) throw new UsageError("Give a branch name and both revision numbers before applying.");
  const plan = planReconciliationSelection(projectModelForAudience(main), projectModelForAudience(source.model), request);
  const report = {
    source: request.source, revision: source.model.revision, destination: main.revision,
    ...reconciliationReport(plan.rows, request), writes: plan.writes.length,
    missing: plan.missing, problems: plan.problems, removed: plan.removed,
  };
  if (!request.name || !plan.writes.length || plan.missing.length || plan.problems.length) {
    out({ ...report, status: apply ? "refused" : "reported", nothing_changed: true });
    return apply ? 1 : 0;
  }
  const host = await InMemoryBranchHost.start(main);
  const recheck = async () => await source.unchanged() && await destination.unchanged() ? null : "An input changed. Compare again.";
  const branch = await stageReconciliation(localImportBranches(host, main.modelId), {
    main, plan, name: request.name, sourceRevision: source.model.revision, managerRequired: false,
    actor: { id: "local-cli", name: "Local CLI", kind: "human" }, recheck,
  });
  if (!target) {
    out({ ...report, status: "previewed", name: branch.name, nothing_changed: true });
    return 0;
  }
  const bytes = new TextEncoder().encode(JSON.stringify(await host.snapshot()));
  const stale = await recheck();
  if (stale) throw new PlainError(stale);
  if (!io.writeNewFile || !await io.writeNewFile(target, bytes)) throw new PlainError("Choose a new output file. Neither input can be replaced.");
  out({ ...report, status: "saved", branch: branch.branchId, name: branch.name, file: target });
  return 0;
}
