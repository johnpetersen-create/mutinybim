// SPDX-License-Identifier: Apache-2.0
import { BRANCH_SEPARATOR, DEFAULT_SETTINGS, metricSetDigest, parseBranchModelId, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { RENDER_QUALITY_TIER, flythroughFrameCount, type PresentationRenderJob, type ScriptExportRequest } from "@permitzip/bim-script";
import { BRANCH_REBASED, sessionBranchStart } from "../branches";
import type { ModelAccess, ModelArgs, PinnedSheetAccess, ScriptExportedFile, ScriptToolHost } from "../host";
import { defaultExportProjectId, exportFileDigest, exportScriptRequests } from "./export-files";

type ExportTarget = { readonly project_id: string; readonly model_id?: string };
type ExportBasis = Pick<ModelState, "revision" | "modelId">;

/** Approved settings, not export bytes or a file location. */
export function scriptExportManifest(
  args: ExportTarget,
  outputKind: "edits" | "part_types",
  baseRevision: number,
  requests: readonly ScriptExportRequest[],
) {
  return {
    source: outputKind === "edits" ? "saved_model" : "saved_part_types",
    destination: { project_id: args.project_id, model_id: args.model_id ?? null },
    base_revision: args.model_id ? baseRevision : null,
    files: requests.map((r) => ({
      label: r.label,
      target: r.target,
      scope: r.scope,
      file_name: r.fileName ?? null,
      options: {
        // The approver sees which IFC schema is written: IFC4 is the bounded profile, not the default.
        ...(r.schema === undefined ? {} : { schema: r.schema }),
        ...(r.include4d === undefined ? {} : { include4d: r.include4d }),
        ...(r.detail === undefined ? {} : { detail: r.detail }),
        ...(r.centerAtOrigin === undefined ? {} : { center_at_origin: r.centerAtOrigin }),
        ...(r.unit === undefined ? {} : { unit: r.unit }),
        ...(r.upAxis === undefined ? {} : { up_axis: r.upAxis }),
        ...(r.zip ? { zip: true } : {}),
        ...(r.version === undefined ? {} : { version: r.version }),
        ...(r.mode === undefined ? {} : { mode: r.mode }),
        // A point file names how many points it writes, never the list itself.
        ...(r.points === undefined ? {} : { points: r.points.length }),
        ...(r.columns === undefined ? {} : { columns: r.columns }),
        // A zone file names how many zones it writes, never their outlines.
        ...(r.zones === undefined ? {} : { zones: r.zones.length }),
        // A BCF file names the questions it writes; none named is every question at the saved revision.
        // A BCF file of findings names how many and which rules, never their element lists.
        ...(r.target === "bcf" ? (r.findings ? { findings: { count: r.findings.length, rules: [...new Set(r.findings.map((f) => f.rule))].sort().slice(0, 12) } } : { questions: r.questions ?? "all" }) : {}),
        // A metrics package names its set and how many metrics; the values are computed from the saved revision.
        ...(r.metrics === undefined ? {} : { metrics: { set: r.metrics.id, count: r.metrics.metrics.length, set_digest: metricSetDigest(r.metrics) } }),
        ...(r.image === undefined ? {} : {
          ...(r.image.dpi === undefined ? {} : { dpi: r.image.dpi }),
          ...(r.image.maxPx === undefined ? {} : { max_px: r.image.maxPx }),
          ...(r.image.longEdgePx === undefined ? {} : { long_edge_px: r.image.longEdgePx }),
          ...(r.image.includeMarkups === undefined ? {} : { include_markups: r.image.includeMarkups }),
          ...(r.image.monochromeSheet === undefined ? {} : { monochrome_sheet: r.image.monochromeSheet }),
        }),
      },
      ...(r.render ? { render: renderSettings(r.render) } : {}),
    })),
  };
}

/** What an approval names of a render: its size and cost, never its camera path's keyframes. */
function renderSettings(job: PresentationRenderJob) {
  return {
    kind: job.kind,
    width: job.width,
    height: job.height,
    samples: job.samples,
    bounces: job.bounces,
    ...(job.kind === "flythrough" ? { fps: job.fps, frames: flythroughFrameCount(job.path, job.fps) } : {}),
    quality_tier: RENDER_QUALITY_TIER,
  };
}

/** Plain settings on the approval card. Do not copy a large list of element IDs into MCP elicitation. */
export function describeScriptExports(requests: readonly ScriptExportRequest[]): string[] {
  return requests.map((r) => {
    if (r.render) {
      const where = r.scope.kind === "view" ? `view ${r.scope.viewId}` : "whole model";
      const size = r.render.kind === "still"
        ? `${r.render.width} × ${r.render.height} PNG`
        : `${flythroughFrameCount(r.render.path, r.render.fps)} PNG frames of ${r.render.width} × ${r.render.height} in a ZIP, ${r.render.fps} fps`;
      return `Render ${JSON.stringify(r.label)} on the server, path traced (${where}, ${size}, ${r.render.samples} samples)${r.fileName ? ` to ${JSON.stringify(r.fileName)}` : ""}.`;
    }
    const scope = r.scope.kind === "model" ? "whole model"
      : r.scope.kind === "level" ? `level ${r.scope.levelId}`
      : r.scope.kind === "view" ? `view ${r.scope.viewId}`
      : r.scope.kind === "sheets" ? `sheets in order: ${r.scope.sheetIds.join(", ")}`
      : r.scope.kind === "sheet" ? `sheet ${r.scope.sheetId}`
      : `${r.scope.ids.length} named element(s)`;
    const settings = [r.schema === "IFC4" && "bounded IFC4 profile", r.include4d && "construction schedule with planned dates and element assignments", r.zip && "ZIP with embedded pictures and PDF pages, including content outside visual crops", r.version, r.mode, r.detail, r.unit, r.upAxis && `${r.upAxis}-up`, r.centerAtOrigin !== undefined && (r.centerAtOrigin ? "centred" : "not centred"), r.points && `${r.points.length} points`, r.columns?.replace("_", ", "), r.zones && `${r.zones.length} zones`,
      r.target === "bcf" && (r.findings ? `${r.findings.length} finding${r.findings.length === 1 ? "" : "s"}` : r.questions ? `questions ${r.questions.slice(0, 8).join(", ")}${r.questions.length > 8 ? ` and ${r.questions.length - 8} more` : ""}` : "every question"),
      r.metrics && `metric set ${r.metrics.id}, ${r.metrics.metrics.length} metrics`,
      r.image?.includeMarkups && "with markups",
      r.image?.monochromeSheet && "monochrome",
      r.image?.dpi && `${r.image.dpi} dpi`,
      r.image?.longEdgePx && `${r.image.longEdgePx} px long edge`].filter(Boolean);
    return `Export ${JSON.stringify(r.label)} as ${r.target} (${[scope, ...settings].join(", ")})${r.fileName ? ` to ${JSON.stringify(r.fileName)}` : ""}.`;
  });
}

export function exportedFileFields(files: readonly ScriptExportedFile[]): Record<string, unknown> {
  if (files.length === 0) return {};
  return {
    exported_files: files.map((f, index) => {
      const digest = exportFileDigest(f);
      return {
        index: index + 1,
        label: f.label,
        target: f.target,
        file_name: f.fileName,
        mime: f.mime,
        size_bytes: f.sizeBytes,
        ...(digest ? { digest } : {}),
        sha256: f.sha256,
        revision: f.revision,
        scope: f.scope,
        ...(f.downloadUrl ? { download_url: f.downloadUrl } : {}),
        ...(f.downloadAuth ? { download_auth: f.downloadAuth } : {}),
        ...(f.filePath ? { file_path: f.filePath } : {}),
        ...(f.metadata ? { metadata: f.metadata } : {}),
      };
    }),
  };
}

/**
 * The model a run read, as an export target: its branch copy `<base>~<branch>`
 * when the run read a branch, else Main. The caller may name the base model
 * with `branch: "<name>"` or rely on the thread's current branch; the run
 * already resolved that, so an export follows the run, never the thread's
 * branch at export time. Hosts authorize and store the file against this id.
 */
export function exportSourceArgs(args: ExportTarget & { readonly branch?: string }, sourceModelId: string): ExportTarget & { readonly branch?: string } {
  if (!args.model_id) {
    // Only a standalone part library can be exported without a model destination.
    if (sourceModelId !== "library") throw new Error("Give a saved model to receive these files.");
    return { project_id: args.project_id };
  }
  const selected = parseBranchModelId(args.model_id);
  const copy = parseBranchModelId(sourceModelId);
  const branch = args.branch?.trim();
  const main = branch?.toLowerCase() === "main";
  if (!sourceModelId || (!copy && sourceModelId.includes(BRANCH_SEPARATOR))
    || (selected ? sourceModelId !== args.model_id : (copy?.baseModelId ?? sourceModelId) !== args.model_id)
    || (branch && (main ? !!copy : !copy || (parseBranchModelId(branch) && branch !== sourceModelId)))) {
    throw new Error("The export source is not the selected model or copy. Preview the export again.");
  }
  return { project_id: args.project_id, model_id: sourceModelId, ...(!copy ? { branch: "main" } : {}) };
}

/**
 * Load the full authorized saved model, never a partial slice or a replay of proposed edits. `branchStart` is where the
 * branch's numbers started when `basis` was read: once a rebase moved it, the same revision number is other work.
 */
export async function confirmedExportModel(
  helpers: ScriptToolHost,
  extra: unknown,
  args: ModelArgs,
  basis: { readonly modelId: string; readonly revision: number; readonly branchStart?: string | null | undefined },
): Promise<ModelState> {
  const source = exportSourceArgs(args, basis.modelId);
  return helpers.withModel(extra, { project_id: args.project_id, model_id: source.model_id ?? args.model_id, ...(source.branch ? { branch: source.branch } : {}) }, async (session) => {
    const model = session.model();
    if (model.revision !== basis.revision || model.modelId !== basis.modelId) {
      throw new Error("The exact saved revision is no longer the current model. Preview the export again.");
    }
    if (basis.branchStart !== undefined && await sessionBranchStart(session) !== basis.branchStart) throw new Error(BRANCH_REBASED);
    return model;
  });
}

/**
 * Files take time to write, and a rebase can land meanwhile. They hold the revision that was read, so they are right, but
 * their revision number now means other work. This says so, or that it couldn't be checked. Null when nothing moved.
 */
export async function rebasedWhileWriting(
  helpers: Pick<ScriptToolHost, "withModel">,
  extra: unknown,
  args: ModelArgs,
  basis: { readonly modelId: string; readonly revision: number; readonly branchStart?: string | null | undefined },
): Promise<string | null> {
  if (!basis.branchStart) return null;
  const holds = `The files hold revision ${basis.revision} as it was read before they were written.`;
  try {
    const source = exportSourceArgs(args, basis.modelId);
    const now = await helpers.withModel(extra, { project_id: args.project_id, model_id: source.model_id ?? args.model_id, ...(source.branch ? { branch: source.branch } : {}) }, sessionBranchStart);
    return now === basis.branchStart ? null : `${holds} The branch was rebased meanwhile, so revision ${basis.revision} is other work now.`;
  } catch {
    return `${holds} The branch couldn't be read again to check that it wasn't rebased meanwhile.`;
  }
}

/**
 * The project ID these files will be written under: the host exporter's (`exportProjectId`), else the default
 * exporter's. The scope check before approval needs it, since generated IFC GlobalIds depend on it (#2786).
 */
export function exportProjectIdFor(helpers: Pick<ScriptToolHost, "exportFiles" | "exportProjectId">, args: ExportTarget & { readonly branch?: string }, model: ModelState): string {
  if (!helpers.exportFiles || !helpers.exportProjectId) return defaultExportProjectId(model);
  let target: ExportTarget = args;
  try {
    target = exportTargetOf(args, model);
  } catch {
    // The export itself refuses a source that isn't the selected model; the check goes on with the arguments as given.
  }
  return helpers.exportProjectId(target, model);
}

/** The destination a host's exporter is given: the exact model the files come from, a branch copy rather than its base. */
function exportTargetOf(args: ExportTarget & { readonly branch?: string }, model: ModelState): ExportTarget {
  const source = exportSourceArgs(args, model.modelId);
  return { project_id: args.project_id, ...(source.model_id ? { model_id: source.model_id } : {}) };
}

export async function writeScriptExports(
  helpers: ScriptToolHost,
  extra: unknown,
  args: ExportTarget,
  model: ModelState,
  requests: readonly ScriptExportRequest[],
  approvedWrite: boolean,
  { pinnedSheet, linkedSources, signal: callerSignal }: { readonly pinnedSheet?: PinnedSheetAccess; readonly linkedSources?: readonly LinkedSurfaceSource[]; readonly signal?: AbortSignal } = {},
): Promise<readonly ScriptExportedFile[]> {
  // Approval commits the export independently of the caller's connection.
  const signal = approvedWrite ? undefined : callerSignal;
  // Name the exact model the files come from: a branch copy, not the base id the caller passed.
  const target = exportTargetOf(args, model);
  const issue = helpers.exportDestinationIssue?.(target);
  if (issue) throw new Error(issue);
  return helpers.exportFiles
    ? helpers.exportFiles(extra, target, model, requests, { approvedWrite, ...(pinnedSheet ? { pinnedSheet } : {}), ...(linkedSources?.length ? { linkedSources } : {}), ...(signal ? { signal } : {}) })
    : exportScriptRequests(model, requests, { ...(linkedSources?.length ? { linked3d: linkedSources } : {}), ...(signal ? { signal } : {}) });
}

/** An optional effect of the existing apply. Never export a rebase, a predicted revision, or the newer head. */
export function exportsAfterSave(
  helpers: ScriptToolHost,
  extra: unknown,
  args: ModelArgs,
  basis: ExportBasis,
  branchStart: string | null,
  requests: readonly ScriptExportRequest[],
  drawingEngine: () => Promise<void>,
): Parameters<ModelAccess["edit"]>[5] {
  if (requests.length === 0) return undefined;
  return async (saved) => {
    if (saved.rebased || saved.revision !== basis.revision + 1) {
      return { export_note: "The edit was saved on a different revision. No export was saved. Preview a read-only export of the saved model again." };
    }
    try {
      await drawingEngine();
      const read = { modelId: basis.modelId, revision: saved.revision, branchStart };
      const files = await writeScriptExports(helpers, extra, args, await confirmedExportModel(helpers, extra, args, read), requests, true);
      const moved = await rebasedWhileWriting(helpers, extra, args, read);
      return { ...exportedFileFields(files), ...(moved ? { export_note: moved } : {}) };
    } catch (error) {
      return { export_note: `The edit was saved, but file export did not finish: ${error instanceof Error ? error.message : String(error)}` };
    }
  };
}

/** A library artifact contains only the approved part definitions, not geometry from the attachment model. */
export function partLibraryExportModel(basis?: ExportBasis): ModelState {
  return {
    modelId: basis?.modelId ?? "library",
    revision: basis?.revision ?? (0 as ModelState["revision"]),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}
