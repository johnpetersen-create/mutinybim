// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { reconciliationSelection } from "@permitzip/bim-script";
import { agentOnBehalfOf } from "@permitzip/bim-sync";
import { reconciliationBaselines, planReconciliationSelection, projectModelForAudience, reconciliationImpact, reconciliationImpactScope, type Actor } from "@permitzip/bim-kernel";
import { stageReconciliation } from "@permitzip/bim-sync/import-land";
import { forkOrigin, type ForkOrigin } from "./fork-permissions";
import type { Db } from "./db";
import type { WebModels } from "./web-storage";

export const unlinkRequest = z.strictObject({
  source: reconciliationSelection.shape.source, destination: z.int().nonnegative(), unlink: z.literal(true),
});

const expectedPin = z.strictObject({ modelId: z.string(), revision: z.int().nonnegative() }).nullable().optional();
export const reconcileRequest = reconciliationSelection.extend({
  markReviewed: z.boolean().optional(),
  expectedOrigin: expectedPin,
  expectedForkBase: expectedPin,
});

/** A grant to read or edit a model alone does not confer permission to retain its contents. */
export function reconciliationRole(source?: string | null, destination?: string | null) {
  if (destination !== "owner" && destination !== "edit") return null;
  if (source === "edit") return "preview";
  return source === "owner" ? destination : null;
}

type RecheckRole = (id: string) => Promise<ReturnType<typeof reconciliationRole>>;
export const previewOnly = "Shared edit access allows comparison only. Use a source you own to create a branch.";

export async function reconcileModels(models: WebModels, db: Db, actor: Actor, destination: string, request: z.infer<typeof reconcileRequest>,
  permission: RecheckRole) {
  const prepared = await prepareReconciliation(models, db, actor, destination, request, permission);
  if (request.markReviewed) {
    await prepared.markReviewed();
    return { reviewed: true };
  }
  if (request.name) return { branch: (await prepared.stage()).branchId };
  return prepared.review;
}

export function hostedReconciliation(models: WebModels, db: Db, allow: (user: string) => boolean) {
  return { prepare: prepareReconciliation.bind(undefined, models, db), allow,
    prepareUnlink: prepareUnlink.bind(undefined, models, db),
    updates: reconciliationSources.bind(undefined, models, db) };
}

type Access = (id: string) => Promise<string | null>;
/** Stopping personal updates is allowed even after the upstream is gone.
 * Never resolve the source or change any shared mapping or fork receipt. */
export async function prepareUnlink(models: WebModels, db: Db, reader: string, destination: string,
  request: z.infer<typeof unlinkRequest>, access: Access) {
  const check = async () => {
    if (request.source === destination || !["owner", "edit"].includes(await access(destination) ?? "") ||
        (await models.head(destination)).revision !== request.destination)
      throw Error("Destination access or Main changed. Compare again.");
  };
  await check();
  const unlinked = (await db.reconciliationReviews.unlinked(reader, destination)).has(request.source);
  return { unlinked, save: async () => {
    await check();
    if (!await db.reconciliationReviews.unlink(reader, destination, request.source))
      throw Error("Check destination access and try again.");
    return { unlinked: true };
  } };
}

type Marker = { revision: number; destinationRevision: number };
type Accepted = { earliest: number; latest: number; objects: number };

function syncStatus(head: number | null, main: number, reviewed?: Marker, accepted?: Accepted, unlinked = false, forkRevision?: number) {
  const since = Math.max(reviewed?.revision ?? -1, accepted?.latest ?? -1, forkRevision ?? -1);
  const lastLocal = reviewed?.destinationRevision ?? (forkRevision === undefined ? undefined : 0);
  return { head, ...(forkRevision !== undefined && { forkRevision }), tracking: unlinked ? "unlinked" : since >= 0 ? "tracking" : "untracked", reviewed: reviewed ?? null, accepted: accepted ?? null,
    upstreamRevisions: head === null || since < 0 || head < since ? null : head - since,
    localRevisions: lastLocal === undefined || main < lastLocal ? null : main - lastLocal };
}

async function readHead(models: WebModels, source: string) {
  try { return (models.summaryOf ? await models.summaryOf(source) : await models.head(source)).revision; }
  catch { return null; }
}

/** Resolve reviewed links, accepted matches and live fork receipts. A private marker never authorizes a read. */
export async function reconciliationSources(models: WebModels, db: Db, reader: string, destination: string, access: Access, updatesOnly = true) {
  const editable = async (id: string) => ["owner", "edit"].includes(await access(id) ?? "");
  if (!await editable(destination)) throw Error("Destination access changed.");
  const [own, shared, markers, main, unlinked, receipt] = await Promise.all([db.modelsOf(reader), db.sharedWith(reader),
    db.reconciliationReviews.list(reader, destination), models.head(destination), db.reconciliationReviews.unlinked(reader, destination),
    forkOrigin(db, reader, destination)]);
  const options = [...own.map(({ id, name }) => ({ id, name, canStage: true })),
    ...shared.filter(m => m.role === "edit").map(({ id, name }) => ({ id, name, canStage: false }))].filter(m => m.id !== destination);
  const pins = reconciliationBaselines(projectModelForAudience(main), options.map(m => m.id));
  const sources: (typeof options[number] & { sync?: ReturnType<typeof syncStatus> })[] = [];
  for (const option of options) {
    const pin = pins.get(option.id), marker = markers.get(option.id);
    const forkRevision = receipt?.modelId === option.id ? receipt.revision : undefined;
    if (unlinked.has(option.id) || (!pin && !marker && forkRevision === undefined)) {
      if (!updatesOnly) sources.push(option);
      continue;
    }
    if (!await editable(option.id)) continue;
    const head = await readHead(models, option.id);
    sources.push({ ...option, sync: syncStatus(head, main.revision, marker, pin, false, forkRevision) });
  }
  // Recheck untracked and personally hidden sources too. Batch the picker
  // refresh to avoid a separate storage round trip per unrelated model.
  const refreshed = !updatesOnly && sources.some(m => !m.sync) ? new Set([
    ...(await db.modelsOf(reader)).map(m => m.id),
    ...(await db.sharedWith(reader)).filter(m => m.role === "edit").map(m => m.id),
  ]) : null;
  const live = await Promise.all(sources.map(m => m.sync ? editable(m.id) : refreshed?.has(m.id)));
  if (receipt) {
    const current = await forkOrigin(db, reader, destination);
    if (receipt.modelId !== current?.modelId || receipt.revision !== current.revision)
      throw Error("The upstream relationship changed. Compare again.");
  }
  if (!await editable(destination)) throw Error("Destination access changed.");
  return { destination: main.revision, sources: sources.filter((_, i) => live[i]) };
}

/** A handoff is a hint only. The selected copy must independently pass every
 * access and origin check when it becomes the input to a new comparison. */
async function snapshotHandoff(db: Db, reader: string, destination: string, source: string, revision: number,
  head: number | null, permission: RecheckRole) {
  if (!db.forks) return { action: "unavailable" } as const;
  const origins = await db.forks.origins(reader);
  const snapshot = [...origins].find(([id, pin]) => id !== destination && pin.modelId === source && pin.revision === revision)?.[0];
  if (snapshot) {
    const role = await permission(snapshot);
    if (role === "owner" || role === "edit") return { action: "useSnapshot", snapshot } as const;
  }
  if (head === null) return { action: "unavailable" } as const;
  if (head !== revision) return { action: "compareLatest" } as const;
  const pins = await db.forks.list(reader);
  if (!pins) return { action: "unavailable" } as const;
  const allowed = pins.some(pin => pin.modelId === source && pin.recipientId === reader && pin.revision === revision);
  return { action: allowed ? "fork" : "requestPermission" } as const;
}

/** Both the browser and hosted scripts stage only the plan computed under the live host grant. */
async function prepareReconciliation(models: WebModels, db: Db, actor: Actor, destination: string, request: z.infer<typeof reconcileRequest>,
  permission: RecheckRole) {
  const reader = actor.kind === "agent" ? agentOnBehalfOf(actor.id) ?? actor.id : actor.id;
  const { snapshot } = request;
  const input = snapshot ?? request.source;
  const inputRevision = snapshot ? 0 : request.revision;
  const access = async () => {
    if (snapshot && await permission(request.source) !== "preview") return null;
    return permission(input);
  };
  const role = await access();
  if (snapshot && (role === "preview" || snapshot === destination || snapshot === request.source ||
      request.revision === null || request.destination === undefined || request.markReviewed))
    throw Error("Choose a retained snapshot and pin both revisions.");
  if (!role || !models.importLandDeps || destination === request.source) throw Error("Choose different models you can edit.");
  if (request.markReviewed && (request.includeDependencies || request.name || request.choices.length || request.revision === null || request.destination === undefined))
    throw Error("Mark a pinned comparison separately.");
  if (snapshot) {
    const pin = await forkOrigin(db, reader, snapshot);
    if (pin?.modelId !== request.source || pin.revision !== request.revision)
      throw Error("The retained snapshot does not match the shared revision. Compare again.");
  }
  const main = await models.head(destination);
  if (request.destination !== undefined && request.destination !== main.revision) throw Error("Main changed. Compare again.");
  const result = models.readRevision ? await models.readRevision(input, null, inputRevision, reader)
    : { model: await models.head(input) };
  if (typeof result === "string" || result.model.modelId !== input || (inputRevision !== null && result.model.revision !== inputRevision))
    throw Error("That source revision is unavailable.");
  const source = projectModelForAudience(result.model);
  // Only a recipient's own r0 can stand for another model. Subsequent edits
  // have a separate history even if the copy retains its original object IDs.
  const readOrigin = async () => {
    if (role === "preview" || source.revision !== 0) return null;
    const pin = await forkOrigin(db, reader, input);
    return pin?.modelId === destination ? null : pin;
  };
  const same = (a: ForkOrigin | null, b: ForkOrigin | null) => a?.modelId === b?.modelId && a?.revision === b?.revision;
  const origins = async () => {
    const [upstream, pin] = await Promise.all([readOrigin(), forkOrigin(db, reader, destination)]);
    // Never disclose an unrelated fork's provenance. An edited incoming copy
    // is its own source, even when both copies originally came from one model.
    return { upstream, forkBase: pin?.modelId === (upstream?.modelId ?? request.source) ? pin : null };
  };
  const { upstream, forkBase } = await origins();
  if (snapshot && (upstream?.modelId !== request.source || upstream.revision !== request.revision))
    throw Error("The retained snapshot does not match the shared revision. Compare again.");
  if ((request.expectedOrigin !== undefined && !same(request.expectedOrigin, upstream)) ||
      (request.expectedForkBase !== undefined && !same(request.expectedForkBase, forkBase)))
    throw Error("The upstream relationship changed. Compare again.");
  const recheck = async () => {
    if (await access() !== role || (await models.head(destination)).revision !== main.revision)
      return "Access or Main changed. Compare again.";
    const current = await origins();
    return !same(current.upstream, upstream) || !same(current.forkBase, forkBase)
      ? "The upstream relationship changed. Compare again." : null;
  };
  if (await recheck()) throw Error("Access or Main changed. Compare again.");
  const local = projectModelForAudience(main);
  const readBase = async () => {
    if (!forkBase) return undefined;
    const initial = main.revision === 0 ? { model: main } : await models.readRevision?.(destination, null, 0, reader);
    if (await recheck()) throw Error("Access or Main changed. Compare again.");
    if (!initial || typeof initial === "string" || initial.model.modelId !== destination || initial.model.revision !== 0)
      throw Error("The original destination fork revision is unavailable. Restore its history before comparing.");
    return { ...forkBase, snapshot: projectModelForAudience(initial.model) };
  };
  const base = await readBase();
  const plan = planReconciliationSelection(local, source, request, upstream ?? undefined, base);
  const tracked = upstream?.modelId ?? request.source;
  const revision = upstream?.revision ?? source.revision;
  const [markers, unlinked] = await Promise.all([
    db.reconciliationReviews.list(reader, destination), db.reconciliationReviews.unlinked(reader, destination),
  ]);
  const head = !upstream && request.revision === null ? source.revision : await readHead(models, tracked);
  const sync = syncStatus(head, main.revision, markers.get(tracked), reconciliationBaselines(local, [tracked]).get(tracked), unlinked.has(tracked), forkBase?.revision);
  const markReviewed = async () => {
    if (!request.markReviewed || await recheck() ||
        !await db.reconciliationReviews.save(reader, destination, tracked, revision, main.revision))
      throw Error("Access or review changed. Compare again.");
  };
  const canStage = role === "owner" || role === "edit";
  const stage = async () => {
    if (!canStage) throw Error(previewOnly);
    if (!request.name || !models.importLandDeps || request.destination === undefined || request.revision === null)
      throw Error("Preview an exact revision first.");
    return stageReconciliation(models.importLandDeps(destination), {
      main, plan, actor, name: request.name, sourceRevision: upstream?.revision ?? source.revision, recheck, managerRequired: role !== "owner",
    });
  };

  const branches: string[] = [];
  const branchImpacts = [];
  const scope = reconciliationImpactScope(local, source, plan, request.choices);
  const branchScope = { kind: scope.kind, objects: scope.objects, maxBranches: 12, sampleLimit: 20 };
  const checkBranches = scope.objects > 0 && !plan.missing.length;
  let branchCheck = checkBranches ? "unavailable" : plan.missing.length ? "missing dependencies"
    : scope.kind === "mapped" ? "no mapped changes" : "no adoption";
  if (checkBranches && models.exportTargets) {
    const targets = await models.exportTargets(destination, reader);
    const open = targets.branches.filter(b => b.state === "open");
    for (const branch of open.slice(0, branchScope.maxBranches)) {
      const admitted = () => models.copyAdmission(destination, branch.modelId, reader, true);
      if (!await admitted()) continue;
      const other = await models.headFor(destination, branch.modelId);
      if (!other) continue;
      const projected = projectModelForAudience(other);
      const counts = new Map<string, number>();
      const affected = reconciliationImpact(projected, scope.changes).flatMap(({ id, nearby }) => {
        const kind = projected.elements[id]?.kind;
        if (!kind) return [];
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
        return { id, kind, nearby };
      });
      const impacts = counts.size ? "Check references and objects within 600 mm in plan · " +
        [...counts].map(([kind, n]) => n + " " + kind).join(", ") : "No references or nearby objects found. Check clearances.";
      if (!await admitted()) continue;
      branches.push(branch.name + " · r" + other.revision + " · " + impacts);
      branchImpacts.push({ branchId: branch.branchId, name: branch.name, revision: other.revision,
        total: affected.length, nearby: affected.filter(hit => hit.nearby).length,
        byKind: Object.fromEntries(counts), sample: affected.slice(0, branchScope.sampleLimit), truncated: affected.length > branchScope.sampleLimit });
    }
    branchCheck = branchImpacts.length === open.length ? "checked" : "partial";
    if (open.length > branchScope.maxBranches) branches.push("Additional branches have not been checked.");
  }
  const handoff = !canStage ? await snapshotHandoff(db, reader, destination, input, source.revision, head, permission) : null;
  if (await recheck()) throw Error("Access or Main changed. Compare again.");
  const review = { sync, upstream, forkBase, canStage, ...(handoff && { handoff }), ...(snapshot && { snapshot }),
    revision: snapshot ? revision : source.revision, destination: main.revision, rows: plan.rows, problems: plan.problems,
    missing: plan.missing, removed: plan.removed, branches, branchScope, branchCheck, branchImpacts, records: plan.writes.map(w => w.record) };
  const creates = plan.writes.filter(w => !main.elements[w.elementId]).length;
  return { review, markReviewed, stage, role, connections: plan.add, changes: { creates, edits: plan.writes.length - creates, deletes: 0 } };
}
