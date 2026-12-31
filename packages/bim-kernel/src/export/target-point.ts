import { carryAnalysisStatusForProjection } from "../analysis/result-record";
import { sha384Digest } from "../authorship/sha384";
import { projectModelForAudience } from "../graph/audience-projection";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet, withModelStatePacks } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { shapeFileDigestsIn } from "../part-model/mesh-file";
import { isPlaced } from "../placement/types";
import { elementsOfKind, isLiveElement, snapshotElements } from "../store";
import type { ElementId, ModelState } from "../types";
import type { MeshArtifactManifest } from "./mesh-manifest";
import type { ExportRecordEvidence } from "./record-evidence";

/**
 * Where a model is written out (contract 1.9.0, `kernel.export_target` v1):
 * IFC for coordination, and through add-ons a point list for building
 * automation, a submittal package, fabrication files. A writer is given the
 * model, a scope and a time stamp it must not read from a clock, and returns
 * bytes that are the same for the same input (deterministic: the artifact
 * row's digest is how a host knows two exports are one). The host stores the
 * bytes and the row; the kernel stores nothing.
 *
 * IFC is the first writer (`@permitzip/bim-ifc` registers it as a built-in
 * row). An add-on registers its own as `<pack>.<name>` with no kernel edit.
 */

export type ExportScope =
  | { readonly kind: "model" }
  | { readonly kind: "level"; readonly levelId: ElementId }
  | { readonly kind: "elements"; readonly ids: readonly ElementId[] }
  | { readonly kind: "view"; readonly viewId: ElementId }
  | { readonly kind: "sheet"; readonly sheetId: ElementId };
export type ExportScopeKind = ExportScope["kind"];

export interface ExportTargetInput {
  readonly model: ModelState;
  readonly project: { readonly id: string; readonly name: string; readonly number?: string; readonly description?: string };
  /** ISO 8601. Writers never read a clock. */
  readonly timeStamp: string;
  readonly scope: ExportScope;
  readonly fileName?: string;
  readonly author?: string;
  readonly organization?: string;
  /** Optional format-specific settings (for example detail level, unit, or origin centering). */
  readonly options?: Readonly<Record<string, unknown>>;
}

/** Records a writer left out of its file, one row per kind: how many, and why in words. */
export interface ExportSkippedKind {
  readonly kind: string;
  /** The kind as a person reads it ("View"). */
  readonly label: string;
  readonly count: number;
  readonly reason: string;
}

export interface ExportTargetOutput {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  /** One sentence a person reads ("312 elements on 4 storeys, 3 written as proxies"). */
  readonly summary: string;
  readonly warnings: readonly string[];
  /** What it wrote, counted, for the artifact row. */
  readonly counts?: Readonly<Record<string, number>>;
  /** Optional: what it wrote by the file's own entity names ("IfcWall": 12), so a reader can check `counts` against the file. */
  readonly byEntity?: Readonly<Record<string, number>>;
  /** Present for built-in mesh targets, measured during that writer's own extraction. */
  readonly meshManifest?: MeshArtifactManifest;
  /** Optional: records of the model the writer did not put in the file, by kind, with the reason. */
  readonly skipped?: readonly ExportSkippedKind[];
  /** Optional, writer-derived evidence of named source records in these bytes. */
  readonly recordEvidence?: ExportRecordEvidence;
  /** Optional: the file's schema or version, when the format has one ("IFC4X3_ADD2"). */
  readonly schema?: string;
  /** Optional: plain words about what the writer leaves out by design, which isn't a warning. */
  readonly notes?: readonly string[];
  /** Optional: by the file's own class names, products written and how many carry their own property and quantity sets. */
  readonly coverage?: Readonly<Record<string, ExportClassCoverage>>;
  /** Optional: elements the file holds other than as the model has them, as the writer decided. */
  readonly approximated?: readonly ExportApproximation[];
}

/** One element a writer put in its file other than as the model has it, and why, in its own words. */
export interface ExportApproximation {
  readonly elementId: string;
  /** The file's own class name it is written as ("IfcBuildingElementProxy"). */
  readonly entity: string;
  /** What the writer did: "proxy", "predefined_type", "placeholder_body", "no_body", "mesh", "without_recesses" (open: a writer may add others). */
  readonly kind: string;
  readonly why: string;
}

/** How many products of one class the file holds, and how many of them carry a property set or a quantity set of their own. */
export interface ExportClassCoverage {
  readonly elements: number;
  readonly withPropertySet: number;
  readonly withQuantitySet: number;
}

/**
 * What a writer would put in its file, said without the file (`report` on a writer): the same summary, warnings,
 * counts and skipped kinds as `write` gives, plus what only the report carries.
 */
export interface ExportTargetReportOutput {
  /** Model record id to the identity actually assigned by the writer. Absent for skipped records. */
  readonly elementIdentities?: Readonly<Record<string, string>>;
  readonly summary: string;
  readonly warnings: readonly string[];
  readonly counts?: Readonly<Record<string, number>>;
  readonly byEntity?: Readonly<Record<string, number>>;
  readonly skipped?: readonly ExportSkippedKind[];
  /** The file's schema or version, when the format has one ("IFC4X3_ADD2"). */
  readonly schema?: string;
  /** Plain words about what the writer leaves out by design, which isn't a warning. */
  readonly notes?: readonly string[];
  /** By the file's own class names: products written, and how many carry their own property and quantity sets. */
  readonly coverage?: Readonly<Record<string, ExportClassCoverage>>;
  /** Elements the file would hold other than as the model has them, as the writer decides. */
  readonly approximated?: readonly ExportApproximation[];
}

export interface ExportTargetDef<Out extends ExportTargetOutput = ExportTargetOutput> {
  /** Bare for a built-in writer ("ifc"), `<pack>.<name>` for an add-on's. */
  readonly id: string;
  readonly label: string;
  /** File ending with the dot (".ifc"). */
  readonly extension: string;
  readonly mediaType: string;
  /** The scopes it can write; asked for another, `exportTo` refuses in words. */
  readonly scopes: readonly ExportScopeKind[];
  /** Optional cheap check of chosen elements on the proposed shared model. Throw ExportTargetError to refuse.
   * `project` is the ID of the one the host's writer will be given, when known: a writer whose IDs depend on it
   * (IFC's generated GlobalIds) can then refuse a clash before approval (#2786).
   * The writer must still validate the saved records when it builds the file. */
  checkSelection?(input: Pick<ExportTargetInput, "model" | "scope"> & { readonly project?: Pick<ExportTargetInput["project"], "id"> }): void;
  write(input: ExportTargetInput): Out;
  /**
   * Optional: what `write` would put in the file for the same input, without the bytes. It must agree with `write`
   * (same counts, warnings and skipped kinds). A script reads it through `exportReportOf`; nothing is stored.
   */
  report?(input: ExportTargetInput): ExportTargetReportOutput;
}

/** What a host stores beside the bytes: which writer, what was written, from which revision, and the digest. */
export interface ExportArtifactRow {
  readonly target: string;
  readonly targetLabel: string;
  readonly modelId: string;
  readonly revision: number;
  readonly scope: ExportScope;
  readonly fileName: string;
  readonly mediaType: string;
  readonly byteLength: number;
  /** Content digest of the exported bytes (`sha384:<hex>` for new exports). */
  readonly digest: string;
  readonly timeStamp: string;
  readonly summary: string;
  readonly warnings: readonly string[];
  readonly counts: Readonly<Record<string, number>>;
  /** What the writer wrote by the file's own entity names, when it says. */
  readonly byEntity?: Readonly<Record<string, number>>;
  readonly meshManifest?: MeshArtifactManifest;
  /** What the writer left out of the file and why, when it says. */
  readonly skipped?: readonly ExportSkippedKind[];
  readonly recordEvidence?: ExportRecordEvidence;
  /** The file's schema or version, when the writer says. */
  readonly schema?: string;
  /** What the writer leaves out by design, when it says. */
  readonly notes?: readonly string[];
  /** Products by the file's own class names, and how many carry their own sets, when the writer says. */
  readonly coverage?: Readonly<Record<string, ExportClassCoverage>>;
  /** Elements the file holds other than as the model has them, when the writer says: all of them. */
  readonly approximated?: readonly ExportApproximation[];
}

// PackSet caches combined rows by the builtin array identity. Lazy imports
// must publish a new snapshot without changing any previously returned list.
let builtins: readonly ExportTargetDef[] = [];

/** A writer the core packages ship (IFC), registered by its package when it loads. Same rules as the import formats. */
export function registerBuiltinExportTarget(def: ExportTargetDef): void {
  const had = builtins.find((d) => d.id === def.id);
  if (had === def) return;
  if (had) throw new Error(`Export format "${def.id}" is already registered by another writer`);
  if (def.id.includes(".")) throw new Error(`Export format "${def.id}": a built-in writer's id is bare; an add-on contributes "<pack>.<name>" through EXPORT_TARGET_POINT`);
  builtins = Object.freeze([...builtins, def]);
}

export const EXPORT_TARGET_POINT = defineExtensionPoint<ExportTargetDef>({
  id: "kernel.export_target",
  version: 1,
  label: "Export formats",
  idOf: (d) => d.id,
  builtins: () => builtins,
});

/** Problems with writer rows, in words (pack conformance). */
export function exportTargetRowProblems(items: readonly ExportTargetDef[]): string[] {
  const out: string[] = [];
  for (const d of items) {
    if (d.label.trim().length === 0) out.push(`export format ${d.id} has no label`);
    if (!/^\.[a-z0-9]{1,12}$/.test(d.extension)) out.push(`export format ${d.id}: "${d.extension}" isn't a lower-case file ending such as .ifc`);
    if (!/^[a-z]+\/[A-Za-z0-9.+-]+$/.test(d.mediaType)) out.push(`export format ${d.id}: "${d.mediaType}" isn't a media type`);
    if (d.scopes.length === 0) out.push(`export format ${d.id} writes no scope`);
    if (typeof d.write !== "function") out.push(`export format ${d.id} needs a write function`);
    if (d.report !== undefined && typeof d.report !== "function") out.push(`export format ${d.id}: its report must be a function`);
  }
  return out;
}

export function exportTargets(set: PackSet = activePackSet()): readonly ExportTargetDef[] {
  return set.items(EXPORT_TARGET_POINT);
}

export class ExportTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportTargetError";
  }
}

export interface ExportedArtifact {
  readonly bytes: Uint8Array;
  readonly row: ExportArtifactRow;
}

/** Preserve the owner's freshness decision before removing private export content. */
export function projectModelForExport(source: ModelState): ModelState {
  // Index a plain input once for the audience check, saved analyses and
  // every writer in a batch. Committed inputs already have this snapshot.
  const elements = snapshotElements(source.elements);
  const current = elements === source.elements ? source : { ...source, elements };
  const projected = projectModelForAudience(current);
  carryAnalysisStatusForProjection(current, projected);
  return projected;
}

/** Write `input.model` with the writer `target` names, inside the model's pack set, and describe it as an artifact row. */
export function exportTo(target: string, input: ExportTargetInput): ExportedArtifact {
  return withModelStatePacks(input.model, () => {
    const def = exportTargets().find((d) => d.id === target);
    if (!def) throw new ExportTargetError(`No writer for "${target}" on this model (it writes ${exportTargets().map((d) => d.label).join(", ") || "nothing yet"}). Nothing was written.`);
    if (!def.scopes.includes(input.scope.kind)) throw new ExportTargetError(`${def.label} writes ${def.scopes.join(" or ")}, not one ${input.scope.kind}. Nothing was written.`);
    // A file can leave the model's audience. Apply the projection before any
    // registered writer sees the model, including writers added by other packs.
    const model = projectModelForExport(input.model);
    const out = def.write(model === input.model ? input : { ...input, model });
    return describeExport(def, input, out);
  });
}

/** What a writer would write, as `exportReportOf` gives it: which writer, from which revision and scope, and its report. */
export interface ExportReportRow extends ExportTargetReportOutput {
  readonly target: string;
  readonly targetLabel: string;
  readonly modelId: string;
  readonly revision: number;
  readonly scope: ExportScope;
  readonly counts: Readonly<Record<string, number>>;
}

/**
 * What the writer `target` names would write for `input`, with no file: the same writer lookup, scope check and
 * outside-reader projection as `exportTo`. Refuses in words when there is no such writer, it can't write the scope,
 * or it offers no report.
 */
export function exportReportOf(target: string, input: ExportTargetInput, unavailableSurfaces?: readonly string[]): ExportReportRow {
  return withModelStatePacks(input.model, () => {
    const def = exportTargets().find((d) => d.id === target);
    if (!def) throw new ExportTargetError(`No writer for "${target}" on this model (it writes ${exportTargets().map((d) => d.label).join(", ") || "nothing yet"}), so there is nothing to report.`);
    if (!def.scopes.includes(input.scope.kind)) throw new ExportTargetError(`${def.label} writes ${def.scopes.join(" or ")}, not one ${input.scope.kind}, so there is nothing to report.`);
    if (typeof def.report !== "function") throw new ExportTargetError(`The ${def.label} writer here doesn't say what it would write without writing the file.`);
    // The report must describe the file a person would get, so it sees the same projection the writer does.
    const model = projectModelForExport(input.model);
    // A host may withhold surface files from an isolated reader. Work from the
    // current projected model: an unused type, planned part or removed instance
    // needs no body, and the reader may have placed a part since it got the slice.
    if (unavailableSurfaces?.length) {
      const missing = new Set(unavailableSurfaces);
      const checked = new Set<string>();
      for (const part of elementsOfKind(model.elements, "part")) {
        if (!isLiveElement(part) || !isPlaced(part) || checked.has(part.typeId)) continue;
        checked.add(part.typeId);
        const type = model.elements[part.typeId];
        if (type?.kind === "part_type" && shapeFileDigestsIn(type.definition).some((digest) => missing.has(digest)))
          throw new ExportTargetError(`Part "${part.id}" needs a surface file that the isolated runner cannot receive. Read the host's ${def.label} export report instead.`);
      }
    }
    const out = def.report(model === input.model ? input : { ...input, model });
    return {
      target: def.id,
      targetLabel: def.label,
      modelId: input.model.modelId,
      revision: input.model.revision,
      scope: input.scope,
      summary: out.summary,
      warnings: out.warnings,
      counts: out.counts ?? {},
      ...(out.elementIdentities ? { elementIdentities: out.elementIdentities } : {}),
      ...(out.byEntity ? { byEntity: out.byEntity } : {}),
      ...(out.skipped ? { skipped: out.skipped } : {}),
      ...(out.schema !== undefined ? { schema: out.schema } : {}),
      ...(out.notes ? { notes: out.notes } : {}),
      ...(out.coverage ? { coverage: out.coverage } : {}),
      ...(out.approximated ? { approximated: out.approximated } : {}),
    };
  });
}

/** Give a host-rendered file the same provenance and content digest as synchronous export targets. */
export function describeExport(
  def: Pick<ExportTargetDef, "id" | "label" | "mediaType">,
  input: ExportTargetInput,
  out: ExportTargetOutput,
): ExportedArtifact {
  return {
    bytes: out.bytes,
    row: {
      target: def.id,
      targetLabel: def.label,
      modelId: input.model.modelId,
      revision: input.model.revision,
      scope: input.scope,
      fileName: out.fileName,
      mediaType: def.mediaType,
      byteLength: out.bytes.byteLength,
      digest: sha384Digest(out.bytes),
      timeStamp: input.timeStamp,
      summary: out.summary,
      warnings: out.warnings,
      counts: out.counts ?? {},
      ...(out.byEntity ? { byEntity: out.byEntity } : {}),
      ...(out.meshManifest ? { meshManifest: out.meshManifest } : {}),
      ...(out.skipped ? { skipped: out.skipped } : {}),
      ...(out.recordEvidence ? { recordEvidence: out.recordEvidence } : {}),
      ...(out.schema !== undefined ? { schema: out.schema } : {}),
      ...(out.notes && out.notes.length > 0 ? { notes: out.notes } : {}),
      ...(out.coverage ? { coverage: out.coverage } : {}),
      ...(out.approximated ? { approximated: out.approximated } : {}),
    },
  };
}

/** Conformance: a writer gives the same bytes twice for one input. The problem in words, or null. */
export function exportTargetDeterminismProblem(target: string, input: ExportTargetInput): string | null {
  const a = exportTo(target, input).row.digest;
  const b = exportTo(target, input).row.digest;
  return a === b ? null : `export format ${target} wrote different bytes for the same model and time stamp (${a} vs ${b})`;
}
