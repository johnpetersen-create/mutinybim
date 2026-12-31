import {
  IFC_IMPORT_RECORD_LABEL,
  IMPORT_CHUNK_SIZE,
  IMPORT_RETRIES,
  canStoreDiscipline,
  canonicalJson,
  checkImportFields,
  classificationWritable,
  constructionStagesWritable,
  importObjectCheckRows,
  isObjectCheckProbe,
  disciplineLabel,
  ifcImportRecord,
  ambiguousImportSourceIds,
  importChunks,
  importSummary,
  importRefusals,
  spareHosts,
  keptRefusing,
  linksLostWith,
  planIfcImport,
  recordImportObjectEvidence,
  settleDropped,
  WALLS_CUTS_FEATURE,
  withUpgradePolicy,
  type Actor,
  type BimElement,
  type BranchRef,
  type ElementId,
  type IfcImportPlan,
  type IfcImportReport,
  type ImportObjectEvidenceRow,
  type ImportSetAside,
  type ReadImportSource,
  type MeshFileStore,
  type ModelState,
  type PlanImportOptions,
} from "@permitzip/bim-kernel";
import { z } from "zod";
import { agentOnBehalfOf } from "../agent-principal";
import type { Sequencer } from "../sequencer";
import { InMemoryBranchHost } from "./in-memory";
import { StaleLeaseError } from "../store";
import { thisServerReads } from "../upgrade-policy";
import { landFloorPlans, withFloorPlans } from "./import-floor-plans";

/**
 * Land a linked model's import on a new branch of Main (round 9 I9). The
 * plan is decided here, on the server (the model server or the local dev
 * server), from Main's head and the
 * model's own pack set; a client never supplies records. The branch is made
 * from Main's head, then the records land in chunks through the branch's
 * sequencer as server-only `import_elements` revisions attributed to the
 * person. A chunk the model refuses for named records lands without every
 * record the branch would refuse, found in one pass (`importRefusals`), so
 * the rounds don't grow with how many are refused: each stays on the linked
 * model, with the reason in the report, as does what can't land without
 * one, and a join to one of them is taken off the record that stays. What
 * the branch still refuses after the last round is set aside too; Cancel
 * between chunks closes the half-made branch, and Main never changes. One more
 * revision adds the import's own record (`ifc_import`), and a last one the
 * floor plans, when they are asked for; failing at either doesn't fail the
 * import. All of them share one session, so the person can undo the whole
 * import in one step (`undo` with `wholeImport`).
 */

export interface ImportLandDeps {
  createBranch(input: { readonly name: string; readonly baseRevision: number; readonly createdBy: string }): Promise<BranchRef>;
  closeBranch(modelId: string): Promise<void>;
  openBranch(modelId: string): Promise<Pick<Sequencer, "head" | "submit"> & Partial<Pick<Sequencer, "upgradePolicy" | "durableRevision">>>;
  /**
   * Where this host keeps the model's mesh files (`MeshFileStore`). With one, a product whose shape is a free-form mesh
   * may convert: every file the plan names is stored before any record lands. Without one, it stays linked.
   *
   * Hosts with quota or atomic batch storage may supply `putAll`, which receives every planned mesh file together (along
   * with the importing actor) so quota is reserved across all files before any write and rolled back completely on failure.
   */
  readonly meshFiles?: Pick<MeshFileStore, "put"> & {
    putAll?(files: ReadonlyMap<string, Uint8Array>, modelId: string, actor: Actor): Promise<void>;
  };
  /** Nothing is kept (`previewImport`), so an import without a record isn't worth a line in the log. */
  readonly preview?: true;
}

export type ReviewedPipeGroups = Pick<PlanImportOptions, "reviewedPipeSlopeGroups" | "reviewedPipeSizeGroups" | "chosenPipeMaterialGroups">;

export interface ImportLandInput extends ReviewedPipeGroups {
  readonly main: ModelState;
  /** What the reader made of the file, and which file that was (`file`): without it, the import leaves no record. */
  readonly source: ReadImportSource;
  readonly referenceId: string;
  readonly sourceKey: string;
  readonly branchName: string;
  readonly actor: Actor;
  readonly chunkSize?: number;
  /** Make a floor plan for each floor something landed on, as the branch's last revision. */
  readonly floorPlans?: boolean;
  readonly isCancelled?: () => boolean | Promise<boolean>;
  readonly onProgress?: (p: { readonly landed: number; readonly total: number; readonly branch: BranchRef | null }) => void;
}

export type ImportLandResult =
  | { readonly status: "done"; readonly branch: BranchRef; readonly report: IfcImportReport; readonly revisions: number; readonly landed: number }
  | { readonly status: "cancelled"; readonly report: IfcImportReport; readonly landed: number }
  | { readonly status: "nothing"; readonly report: IfcImportReport };

/** A refusal the person reads ("the model server refused part of this"); anything else is a fault. */
export class ImportRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportRefusal";
  }
}

/** Parts of a linked file review that can change without a new file version.
 * The discipline selection is a set. An omitted placement is the identity.
 * Keep the transform exact in the reader's units (millimetres and degrees). */
export function importReviewScope(
  disciplines: readonly string[],
  placement?: { readonly dx: number; readonly dy: number; readonly dz: number; readonly rotationDeg: number },
): string {
  return JSON.stringify([[...new Set(disciplines)].sort(), placement?.dx ?? 0, placement?.dy ?? 0, placement?.dz ?? 0, placement?.rotationDeg ?? 0]);
}

const maxReviewGroups = 32;
/** One product for each material a report can offer. */
const maxMaterialChoices = 100;
const groupReview = (id: z.ZodString, max = maxReviewGroups) => z.object({
  runId: z.string().uuid(),
  groupIds: z.array(id).min(1).max(max),
}).optional();

export const pipeSlopeReviewSchema = groupReview(z.string().regex(/^[0-3][0-9A-Za-z_$]{21}$/));
export const pipeSizeReviewSchema = groupReview(z.string().min(1).max(512));
/** Products chosen for pipes of a material the model doesn't know, from a previous report's `pipeMaterialReview`. */
export const pipeMaterialChoiceSchema = groupReview(z.string().min(1).max(2048), maxMaterialChoices);

/**
 * Each host binds the prior run to the person, model and linked file before
 * passing it here. Only unreviewed groups visible in its report can be chosen.
 * A failed run may have a report when nothing converted without review.
 */
export function reviewedImportGroups(
  kind: "slope" | "pipe size" | "pipe material",
  prior: { readonly status: string; readonly report: IfcImportReport | null } | null,
  groupIds: readonly string[],
): readonly string[] {
  const mismatch = `The ${kind} review no longer matches this linked file or its report. Open a new report and review the source criteria again.`;
  if (!prior?.report || (prior.status !== "done" && prior.status !== "failed")) throw new ImportRefusal(mismatch);
  const candidates = new Set(kind === "slope"
    ? prior.report.pipeSlopeReview?.groups.filter((group) => group.status === "not_reviewed").map((group) => group.sourceGroupId)
    : kind === "pipe size"
      ? prior.report.pipeSizeReview?.groups.filter((group) => group.reviewed === false).map((group) => group.id)
      : prior.report.pipeMaterialReview?.materials.flatMap((material) => material.products.some((p) => p.chosen) ? [] : material.products.map((p) => p.id)));
  if (!groupIds.length || groupIds.length > (kind === "pipe material" ? maxMaterialChoices : maxReviewGroups)
    || new Set(groupIds).size !== groupIds.length || !groupIds.every((id) => candidates.has(id))) throw new ImportRefusal(mismatch);
  if (kind === "pipe material") {
    // One product a material, by the planner's own key for it, however the file writes its name.
    const chosen = new Set(groupIds);
    if (prior.report.pipeMaterialReview?.materials.some((material) => material.products.filter((p) => chosen.has(p.id)).length > 1)) throw new ImportRefusal("Choose one product for each pipe material. Nothing was started.");
  }
  return [...groupIds];
}

export async function landImportOnBranch(deps: ImportLandDeps, input: ImportLandInput): Promise<ImportLandResult> {
  const options = {
    trackClassConversions: true,
    model: input.main, referenceId: input.referenceId, sourceKey: input.sourceKey,
    ...(input.reviewedPipeSizeGroups ? { reviewedPipeSizeGroups: input.reviewedPipeSizeGroups } : {}),
    ...(input.reviewedPipeSlopeGroups ? { reviewedPipeSlopeGroups: input.reviewedPipeSlopeGroups } : {}),
    ...(input.chosenPipeMaterialGroups ? { chosenPipeMaterialGroups: input.chosenPipeMaterialGroups } : {}),
    ...(deps.meshFiles ? { meshFiles: true } : {}),
  };
  let plan = planIfcImport(input.source, options);
  if (plan.records.length === 0 || plan.report.converted === 0) return { status: "nothing", report: withObjectEvidence(plan, plan.report, [], false) };
  if (await input.isCancelled?.()) return { status: "cancelled", report: plan.report, landed: 0 };

  const branch = await deps.createBranch({ name: input.branchName, baseRevision: input.main.revision, createdBy: input.actor.id });
  const sequencer = await deps.openBranch(branch.modelId);
  // The new branch has its own peers. Only replan if their storage gate would reject parts,
  // before a chunk can commit a shared type on its own and leave the report claiming success.
  const reads = sequencer.upgradePolicy?.();
  const blockedPartDisciplines = new Map<string, string>();
  if (reads) {
    // Classification codes (#2145): a peer that doesn't store them yet would lose them, so the report says why they are left out.
    const codesBlocked = (plan.report.classification?.stored ?? 0) > 0 && !withUpgradePolicy(reads, classificationWritable, thisServerReads)
      ? `the server can't store classification codes yet. Try again once it is updated` : undefined;
    // Construction stages (#2306): a peer that doesn't store them yet would reject them, so the report says why they are left out.
    const stagesBlocked = (plan.report.workSchedule?.stages ?? 0) > 0 && !withUpgradePolicy(reads, constructionStagesWritable, thisServerReads)
      ? `the server can't store construction stages yet. Try again once it is updated` : undefined;
    const checked = new Set<string>();
    for (const record of plan.records) {
      if (record.kind !== "part") continue;
      const id = record.partition?.discipline;
      if (!id || checked.has(id)) continue;
      checked.add(id);
      if (!canStoreDiscipline(id, reads)) {
        blockedPartDisciplines.set(id, `the server cannot save parts under ${disciplineLabel(id)} yet. Try again once the server is updated`);
      }
    }
    // Recesses in walls: a wall landed without its own would be drawn whole, so it stays linked instead.
    const wallCutsBlocked = plan.records.some((r) => r.kind === "wall" && r.cuts && r.cuts.length > 0) && !reads(WALLS_CUTS_FEATURE)
      ? "the server can't store recesses in walls yet. Try again once it is updated" : undefined;
    if (blockedPartDisciplines.size || codesBlocked || stagesBlocked || wallCutsBlocked) {
      plan = planIfcImport(input.source, { ...options, ...(wallCutsBlocked ? { wallCutsBlocked } : {}), ...(blockedPartDisciplines.size ? { blockedPartDisciplines } : {}), ...(codesBlocked ? { classificationBlocked: codesBlocked } : {}), ...(stagesBlocked ? { stagesBlocked } : {}) });
      if (plan.report.converted === 0 || plan.records.length === 0) {
        await closeQuietly(deps, branch.modelId);
        return { status: "nothing", report: withObjectEvidence(plan, plan.report, [], false) };
      }
    }
  }
  // Every mesh file first: no part may land naming a file that isn't kept. A file that can't be stored stops the import.
  if (plan.meshFiles?.size && deps.meshFiles) {
    if (await input.isCancelled?.()) {
      await closeQuietly(deps, branch.modelId);
      return { status: "cancelled", report: plan.report, landed: 0 };
    }
    try {
      if (deps.meshFiles.putAll) {
        await deps.meshFiles.putAll(plan.meshFiles, input.main.modelId, input.actor);
      } else {
        for (const [digest, bytes] of plan.meshFiles) {
          await deps.meshFiles.put(digest, bytes, input.main.modelId);
        }
      }
    } catch (err) {
      await closeQuietly(deps, branch.modelId);
      if (err instanceof ImportRefusal) throw err;
      throw new ImportRefusal(`A mesh file couldn't be stored (${err instanceof Error ? err.message : String(err)}), so nothing was imported`);
    }
  }
  const session = `import-${globalThis.crypto.randomUUID()}`;
  const chunks = importChunks(plan.records, input.chunkSize ?? IMPORT_CHUNK_SIZE, input.main.elements);
  const dropped: ImportSetAside[] = [];
  const lostLinks: ImportSetAside[] = [];
  const needing: ImportSetAside[] = [];
  let landed = 0;
  let revisions = 0;
  let firstRevision: number | undefined;
  let landedRevision: number | undefined;
  input.onProgress?.({ landed, total: plan.records.length, branch });
  for (const [i, chunk] of chunks.entries()) {
    if (await input.isCancelled?.()) {
      await closeQuietly(deps, branch.modelId);
      return { status: "cancelled", report: withDropped(plan, dropped, lostLinks, needing), landed };
    }
    for (const lost of linksLostWith(chunk, goneIds(dropped, lostLinks, needing))) if (!lostLinks.some((l) => l.id === lost.id)) lostLinks.push(lost);
    const initial = settleDropped(chunk, goneIds(dropped, lostLinks, needing));
    for (const need of initial.needing) if (!needing.some((n) => n.id === need.id)) needing.push(need);
    let pending: BimElement[] = initial.kept;
    for (let attempt = 0; pending.length > 0; attempt++) {
      const head = await sequencer.head();
      const outcome = await sequencer.submit(
        {
          idempotencyKey: `${session}-${i}-${attempt}`.slice(0, 128),
          baseRevision: head.revision,
          actor: input.actor,
          clientSessionId: session,
          command: {
            type: "import_elements", sourceId: input.source.id.slice(0, 200), label: `Import ${input.source.label}`.slice(0, 160), chunk: i + 1, of: chunks.length,
            // An earlier planned chunk may have been set aside in full.
            ...(firstRevision === undefined ? { startsImport: true as const } : {}),
          },
        },
        { writerReads: thisServerReads, importLanding: { records: pending } },
      );
      if (outcome.status === "committed") {
        landed += pending.length;
        revisions += 1;
        firstRevision ??= outcome.revision;
        landedRevision = outcome.revision;
        break;
      }
      const named = new Set(spareHosts(pending, outcome.error.elementIds));
      const hit = pending.filter((r) => named.has(r.id));
      if (hit.length === 0) {
        console.error("[bim-sync/import-land] a chunk was refused; closing the branch", { branch: branch.modelId, chunk: i + 1, of: chunks.length, error: outcome.error });
        await closeQuietly(deps, branch.modelId);
        throw new ImportRefusal(`The model server refused part of this import: ${outcome.error.message} The branch was closed; Main didn't change.`);
      }
      // Every record the branch would refuse is set aside at once, not one a round; after the last round, what is left of the chunk is.
      const policy = sequencer.upgradePolicy?.();
      const probe = () => importRefusals(head, pending);
      const setAside =
        attempt < IMPORT_RETRIES
          ? [...hit.map((r) => ({ id: r.id, reason: outcome.error.message })), ...(policy ? withUpgradePolicy(policy, probe, thisServerReads) : probe())]
          : keptRefusing(pending, outcome.error.message);
      const inChunk = new Set(pending.map((r) => r.id));
      for (const r of setAside) if (inChunk.has(r.id) && !dropped.some((d) => d.id === r.id)) dropped.push(r);
      // A served-from link fed from a dropped part goes with it; the report says so in its own words.
      for (const lost of linksLostWith(pending, goneIds(dropped, lostLinks, needing))) if (!lostLinks.some((l) => l.id === lost.id)) lostLinks.push(lost);
      const settled = settleDropped(pending, goneIds(dropped, lostLinks, needing));
      for (const need of settled.needing) if (!needing.some((n) => n.id === need.id)) needing.push(need);
      pending = settled.kept;
    }
    input.onProgress?.({ landed, total: plan.records.length, branch });
  }
  if (landedRevision !== undefined) landedRevision = await recordImport(sequencer, input, { plan, session, landedRevision, blocked: blockedPartDisciplines.keys(), meshFiles: !!deps.meshFiles, preview: !!deps.preview });
  const report = withDropped(plan, dropped, lostLinks, needing);
  let branchHead: ModelState | undefined;
  if (landed > 0 && (plan.fieldProbes || input.source.duplicateSourceIds)) {
    try {
      const head = await sequencer.head();
      if (head.modelId === branch.modelId && head.revision === landedRevision) branchHead = head;
    } catch (error) {
      // The import succeeded. Only the optional field comparison can't be made.
      console.warn("[bim-sync/import-land] couldn't read the finished branch for field checks", { modelId: branch.modelId, error });
    }
  }
  // Last of all: the import's record and the field check need the branch as its records left it.
  let told = report;
  if (!deps.preview && input.floorPlans && landedRevision !== undefined) {
    const plans = await landFloorPlans(sequencer, { source: input.source, plan, gone: goneIds(dropped, lostLinks, needing), actor: input.actor, session, landedRevision });
    told = withFloorPlans(report, plans);
    revisions += plans.revisions;
    landedRevision = plans.landedRevision;
  }
  if (!deps.preview && firstRevision !== undefined) told = { ...told, firstSave: { modelId: branch.modelId, revision: firstRevision } };
  // A stop can arrive while the final submission or the field check is in flight.
  if (await input.isCancelled?.()) {
    await closeQuietly(deps, branch.modelId);
    return { status: "cancelled", report: told, landed };
  }
  const branchElements = branchHead?.elements;
  const ambiguous = branchElements ? ambiguousImportSourceIds(branchElements, input.source.id, input.source.duplicateSourceIds) : new Set<string>();
  const landing = branchElements && landedRevision !== undefined && input.source.duplicateSourceIds
    ? { modelId: branch.modelId, revision: landedRevision, ambiguous } : undefined;
  return { status: "done", branch, report: withObjectEvidence(plan, told, [dropped, lostLinks, needing], true, branchHead, landing), revisions, landed };
}

/**
 * Adds the import's record as the branch's next revision and answers the branch's revision: that one, or the one
 * before when it couldn't be written. The import has succeeded by now, so nothing here may fail it.
 */
async function recordImport(sequencer: Pick<Sequencer, "head" | "submit"> & Partial<Pick<Sequencer, "durableRevision">>, input: ImportLandInput,
  done: { readonly plan: IfcImportPlan; readonly session: string; readonly landedRevision: number; readonly blocked: Iterable<string>; readonly meshFiles: boolean; readonly preview: boolean }): Promise<number> {
  const { landedRevision, session } = done;
  let sent: BimElement | null = null;
  try {
    const landed = await sequencer.head();
    // Someone is at work on the branch already: what it holds is no longer what the import made.
    if (landed.revision !== landedRevision) return landedRevision;
    const record = ifcImportRecord({
      main: input.main, landed, source: input.source, referenceId: input.referenceId, sourceKey: input.sourceKey, planned: done.plan.records,
      meshFiles: done.meshFiles, blockedPartDisciplines: done.blocked,
      ...(input.reviewedPipeSlopeGroups ? { reviewedPipeSlopeGroups: input.reviewedPipeSlopeGroups } : {}),
      ...(input.reviewedPipeSizeGroups ? { reviewedPipeSizeGroups: input.reviewedPipeSizeGroups } : {}),
      ...(input.chosenPipeMaterialGroups ? { chosenPipeMaterialGroups: input.chosenPipeMaterialGroups } : {}),
    });
    if (!record && input.source.file && !done.preview) console.warn("[bim-sync/import-land] the import leaves no record: it would be too big, or its file can't be told; the import itself is done", { modelId: landed.modelId });
    // A record the model has already can't show below that this write went in.
    if (!record || landed.elements[record.id]) return landedRevision;
    sent = record;
    const outcome = await sequencer.submit(
      {
        idempotencyKey: `${session}-record`, baseRevision: landed.revision, actor: input.actor, clientSessionId: session,
        command: { type: "import_elements", sourceId: input.source.id.slice(0, 200), label: IFC_IMPORT_RECORD_LABEL, chunk: 1, of: 1 },
      },
      { writerReads: thisServerReads, importLanding: { records: [record] } },
    );
    if (outcome.status === "committed") return outcome.revision === landedRevision + 1 ? outcome.revision : landedRevision;
    console.warn("[bim-sync/import-land] the import's record was refused; the import itself is done", { modelId: landed.modelId, error: outcome.error });
  } catch (error) {
    // The answer can be lost after the write went in. A sequencer that must stop can't say so: it may still show the
    // record after saving it failed.
    if (sent && !(error instanceof StaleLeaseError) && (await wroteRecord(sequencer, sent, landedRevision))) return landedRevision + 1;
    console.warn("[bim-sync/import-land] couldn't write the import's record; the import itself is done", { error });
  }
  return landedRevision;
}

/** Whether the branch's next revision is saved, and is the one that added `record`, just as it was sent. */
async function wroteRecord(sequencer: Pick<Sequencer, "head"> & Partial<Pick<Sequencer, "durableRevision">>, record: BimElement, landedRevision: number): Promise<boolean> {
  try {
    const head = await sequencer.head();
    const stored = head.elements[record.id];
    const said = (el: BimElement) => canonicalJson({ ...el, version: 0, authoredRev: {} });
    // Edits show before they are saved. A host that can't say what is saved hasn't said this is.
    const saved = sequencer.durableRevision?.(head.revision) ?? landedRevision;
    return head.revision === landedRevision + 1 && saved >= head.revision && stored !== undefined && said(stored) === said(record);
  } catch {
    // The first error is the one to report.
    return false;
  }
}

/** Common branch hooks for a disposable preview or a local model-server snapshot. */
export function localImportBranches(host: InMemoryBranchHost, baseModelId: string): ImportLandDeps {
  return {
    createBranch: (branch) => host.registry.create({ baseModelId, ...branch }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`[bim-sync/import-land] the review branch ${id} didn't open`);
      return served.sequencer;
    },
  };
}

export type ImportPreview =
  | { readonly status: "done"; readonly report: IfcImportReport }
  | { readonly status: "cancelled" };

/**
 * What `landImportOnBranch` would report for the same input, without making a
 * branch: the same landing on a throwaway copy of `main` in this process, so
 * what the model's own rules refuse is counted too. Nothing is stored, and the
 * copy is dropped. The per-object receipt is left out: it names records on a
 * branch, and there is none. `meshFiles`: whether the host keeps mesh files
 * (`ImportLandDeps.meshFiles`).
 */
export async function previewImport(input: Omit<ImportLandInput, "branchName" | "onProgress" | "floorPlans"> & { readonly meshFiles: boolean }): Promise<ImportPreview> {
  const { meshFiles, ...landing } = input;
  const scratch = await InMemoryBranchHost.start(input.main);
  const result = await landImportOnBranch({
    ...localImportBranches(scratch, input.main.modelId),
    ...(meshFiles ? { meshFiles: { put: async () => undefined } } : {}),
    preview: true,
  }, { ...landing, branchName: "Preview" });
  if (result.status === "cancelled") return { status: "cancelled" };
  const { objectEvidence: _receipt, ...report } = result.report;
  return { status: "done", report };
}

/** Only finished runs have a receipt. A refused record no longer has a native element in the proposal. */
function withObjectEvidence(plan: IfcImportPlan, report: IfcImportReport, refused: readonly (readonly ImportSetAside[])[], landed: boolean,
  branchHead?: ModelState, landing?: { readonly modelId: string; readonly revision: number; readonly ambiguous: ReadonlySet<string> }): IfcImportReport {
  if (!plan.objectEvidence) return report;
  const candidates = new Set(plan.objectEvidence.rows.flatMap((row) => row.outcome === "converted" ? [row.elementId] : []));
  const reasonOf = new Map<ElementId, string>();
  for (const list of refused) for (const item of list) {
    if (candidates.has(item.id)) reasonOf.set(item.id, item.reason);
  }
  const rows: ImportObjectEvidenceRow[] = [];
  const linked: Extract<ImportObjectEvidenceRow, { outcome: "linked" }>[] = [];
  const checks = new Map(branchHead ? importObjectCheckRows(plan, branchHead, landing?.ambiguous).map((row) => [row.sourceId, row.objectChecks]) : []);
  for (const row of plan.objectEvidence.rows) {
    if (row.outcome === "linked") recordImportObjectEvidence(linked, row, { outcome: "linked", reason: row.reason });
    else if (row.outcome === "unreadable") rows.push(row);
    else {
      const reason = reasonOf.get(row.elementId);
      if (reason !== undefined) recordImportObjectEvidence(linked, row, { outcome: "linked", reason });
      else if (landed) {
        const all = plan.fieldProbes?.get(row.elementId);
        const branchElements = branchHead?.elements;
        const element = branchElements?.[row.elementId];
        const probes = all?.filter((p) => !isObjectCheckProbe(p));
        const openingGeometry = probes?.filter((p) => p.kind === "opening-bottom" || p.kind === "opening-width-axis");
        const fields = openingGeometry?.length ? probes?.filter((p) => p.kind !== "opening-bottom" && p.kind !== "opening-width-axis") : probes;
        const fieldChecks = fields?.length ? checkImportFields(fields, element, branchElements) : undefined;
        const openingGeometryChecks = openingGeometry?.length ? checkImportFields(openingGeometry, element, branchElements) : undefined;
        const objectChecks = checks.get(row.sourceId);
        rows.push({ ...row, ...(landing?.ambiguous.has(row.sourceId) ? { ambiguousSource: true as const } : {}),
          ...(fieldChecks ? { fieldChecks } : {}), ...(openingGeometryChecks ? { openingGeometryChecks } : {}), ...(objectChecks ? { objectChecks } : {}) });
      }
    }
  }
  return { ...report, objectEvidence: { total: plan.objectEvidence.total, rows: [...rows, ...linked],
    ...(landing ? { landing: { modelId: landing.modelId, revision: landing.revision } } : {}) } };
}

async function closeQuietly(deps: ImportLandDeps, modelId: string): Promise<void> {
  try {
    await deps.closeBranch(modelId);
  } catch (err) {
    console.error("[bim-sync/import-land] closing the half-made branch failed; it stays open and holds what landed", { modelId, err });
  }
}

/** The ids set aside so far: the records the model refused, their dependents, and the served-from links that went with what feeds them. */
function goneIds(dropped: readonly ImportSetAside[], lostLinks: readonly ImportSetAside[], needing: readonly ImportSetAside[] = []): Set<ElementId> {
  return new Set([...dropped.map((d) => d.id), ...lostLinks.map((l) => l.id), ...needing.map((n) => n.id)]);
}

/** The plan's report with what the model refused, and what can't land without it, moved to "stays linked". */
function withDropped(plan: IfcImportPlan, dropped: readonly ImportSetAside[], lostLinks: readonly ImportSetAside[] = [], needing: readonly ImportSetAside[] = []): IfcImportReport {
  const { report, convertedByClass } = plan;
  if (dropped.length === 0) return report;
  const ids = goneIds(dropped, lostLinks, needing);
  // Receipt rows are capped. Count the full conversion plan, including
  // multiple source objects represented by one destination.
  if (!convertedByClass) throw new Error("Branch import is missing its class counts");
  let lost = 0;
  const counts = report.classes.map((line, i) => {
    let refused = 0;
    for (const id of convertedByClass[i] ?? []) if (ids.has(id)) refused++;
    lost += refused;
    return { line, refused };
  });
  const surviving = counts.map(({ line, refused }) => refused ? { ...line, converted: line.converted - refused } : line);
  const classes = surviving.map((line, i) => {
    const count = counts[i]?.refused ?? 0;
    return count ? { ...line, linked: [...line.linked, { reason: "the model refused the conversion", count }] } : line;
  });
  const first = dropped[0]?.reason ?? "";
  const needs = needing.length === 0 ? [] : [`${needing.length} of them ${needing.length === 1 ? "needs" : "need"} something that didn't fit (${needing[0]?.reason ?? ""})`];
  return {
    ...report,
    classes,
    converted: report.converted - lost,
    stayLinked: report.stayLinked + lost,
    notes: [...report.notes, `${ids.size} converted ${ids.size === 1 ? "item" : "items"} didn't fit the model and stay on the linked model (${first})`, ...needs, ...lostLinks.map((l) => l.reason)],
    summary: importSummary(surviving, lost),
  };
}

/** Only destination Main supplies ancestry. Never transmit source records as client commands. */
export async function stageReconciliation(deps: ImportLandDeps, input: {
  readonly main: ModelState;
  readonly plan: ReturnType<typeof import("@permitzip/bim-kernel").planReconciliation>;
  readonly actor: Actor;
  readonly name: string;
  readonly sourceRevision: number;
  readonly recheck: () => Promise<string | null>;
  readonly managerRequired: boolean;
}): Promise<BranchRef> {
  const { main, actor, plan, recheck, managerRequired } = input;
  if (plan.missing.length || plan.problems.length || !plan.writes.length || plan.writes.length > IMPORT_CHUNK_SIZE)
    throw Error("Review the dependencies or choose a smaller set of changes.");
  const refused = await recheck();
  if (refused) throw Error(refused);
  const createdBy = actor.kind === "agent" ? agentOnBehalfOf(actor.id) ?? actor.id : actor.id;
  const branch = await deps.createBranch({ name: input.name, baseRevision: main.revision, createdBy });
  try {
    const seq = await deps.openBranch(branch.modelId);
    const session = "reconcile-" + globalThis.crypto.randomUUID();
    const outcome = await seq.submit({
      actor, baseRevision: main.revision, idempotencyKey: session, clientSessionId: session,
      command: { type: "import_elements", label: "Reconcile native revision " + input.sourceRevision,
        sourceId: session, chunk: 1, of: 1, startsImport: true },
    }, { managerRequired: managerRequired || undefined, privateNotesHidden: true, writerReads: thisServerReads, recheck,
      importLanding: { reconciliation: { writes: plan.writes, add: plan.add }, revision: main.revision } });
    if (outcome.status !== "committed") throw Error(outcome.error.message);
    return branch;
  } catch (error) {
    await closeQuietly(deps, branch.modelId);
    throw error;
  }
}
