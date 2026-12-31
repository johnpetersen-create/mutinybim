// SPDX-License-Identifier: Apache-2.0
import type { z } from "zod";
import { reconciliationSelection as reconcileRequest } from "@permitzip/bim-script";
import { agentOnBehalfOf } from "@permitzip/bim-sync";
import { planReconciliation, projectModelForAudience, reconciliationImpact, type Actor } from "@permitzip/bim-kernel";
import { stageReconciliation } from "@permitzip/bim-sync/import-land";
import type { WebModels } from "./web-storage";

export { reconcileRequest };

/** A grant to read or edit a model alone does not confer permission to retain its contents. */
export function reconciliationRole(source?: string | null, destination?: string | null) {
  if (destination !== "owner" && destination !== "edit") return null;
  if (source === "edit") return "preview";
  return source === "owner" ? destination : null;
}

type RecheckRole = () => Promise<ReturnType<typeof reconciliationRole>>;
export const previewOnly = "Shared edit access allows comparison only. Use a source you own to create a branch.";

export async function reconcileModels(models: WebModels, actor: Actor, destination: string, request: z.infer<typeof reconcileRequest>,
  permission: RecheckRole) {
  const prepared = await prepareReconciliation(models, actor, destination, request, permission);
  if (request.name) return { branch: (await prepared.stage()).branchId };
  return prepared.review;
}

export function hostedReconciliation(models: WebModels, allow: (user: string) => boolean) {
  return { prepare: prepareReconciliation.bind(undefined, models), allow };
}

/** Both the browser and hosted scripts stage only the plan computed under the live host grant. */
async function prepareReconciliation(models: WebModels, actor: Actor, destination: string, request: z.infer<typeof reconcileRequest>,
  permission: RecheckRole) {
  const reader = actor.kind === "agent" ? agentOnBehalfOf(actor.id) ?? actor.id : actor.id;
  const role = await permission();
  if (!role || !models.importLandDeps || destination === request.source) throw Error("Choose different models you can edit.");
  const main = await models.head(destination);
  if (request.destination !== undefined && request.destination !== main.revision) throw Error("Main changed. Compare again.");
  const result = models.readRevision ? await models.readRevision(request.source, null, request.revision, reader)
    : { model: await models.head(request.source) };
  if (typeof result === "string" || (request.revision !== null && result.model.revision !== request.revision))
    throw Error("That source revision is unavailable.");
  const source = projectModelForAudience(result.model);
  const recheck = async () => (await permission()) !== role || (await models.head(destination)).revision !== main.revision
    ? "Access or Main changed. Compare again." : null;
  if (await recheck()) throw Error("Access or Main changed. Compare again.");
  const plan = planReconciliation(projectModelForAudience(main), source, request.choices);
  const canStage = role === "owner" || role === "edit";
  const stage = async () => {
    if (!canStage) throw Error(previewOnly);
    if (!request.name || !models.importLandDeps || request.destination === undefined || request.revision === null)
      throw Error("Preview an exact revision first.");
    return stageReconciliation(models.importLandDeps(destination), {
      main, plan, actor, name: request.name, sourceRevision: source.revision, recheck, managerRequired: role !== "owner",
    });
  };

  const branches: string[] = [];
  if (plan.changes.length && !plan.missing.length && models.exportTargets) {
    const targets = await models.exportTargets(destination, reader);
    for (const branch of targets.branches.filter(b => b.state === "open").slice(0, 12)) {
      const admitted = () => models.copyAdmission(destination, branch.modelId, reader, true);
      if (!await admitted()) continue;
      const other = await models.headFor(destination, branch.modelId);
      if (!other) continue;
      const counts = new Map<string, number>();
      for (const hit of reconciliationImpact(projectModelForAudience(other), plan.changes)) {
        const kind = other.elements[hit.id]?.kind;
        if (kind) counts.set(kind, (counts.get(kind) ?? 0) + 1);
      }
      const impacts = counts.size ? "Check references and objects within 600 mm in plan · " +
        [...counts].map(([kind, n]) => n + " " + kind).join(", ") : "No references or nearby objects found. Check clearances.";
      if (await admitted()) branches.push(branch.name + " · r" + other.revision + " · " + impacts);
    }
    if (targets.branches.filter(b => b.state === "open").length > 12) branches.push("Additional branches have not been checked.");
  }
  if (await recheck()) throw Error("Access or Main changed. Compare again.");
  const review = { canStage, revision: source.revision, destination: main.revision, rows: plan.rows, problems: plan.problems,
    missing: plan.missing, removed: plan.removed, branches, records: plan.writes.map(w => w.record) };
  const creates = plan.writes.filter(w => !main.elements[w.elementId]).length;
  return { review, stage, role, connections: plan.add, changes: { creates, edits: plan.writes.length - creates, deletes: 0 } };
}
