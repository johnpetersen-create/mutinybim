import { createHash } from "node:crypto";
import { asElementId, documentIndex, parseContentDigest, sheetExportFileStem, type ContentDigest, type LinkedSurfaceSource, type ModelState, type ViewBackgrounds, type ViewElement } from "@permitzip/bim-kernel";
import {
  describeExport,
  projectModelForExport,
  ExportTargetError,
  exportTargets,
  exportTo,
  type ExportScopeKind,
  type ExportTargetInput,
  type ExportArtifactRow,
  type ExportedArtifact,
  type ExportScope,
} from "@permitzip/bim-kernel/formats";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { storedZip, type ZipEntry } from "@permitzip/bim-kernel/stored-zip";
import { cadZipIssue, pdfExportIssue, printLimitIssue, type ScriptExportRequest, type ScriptRenderRequest } from "@permitzip/bim-script";
import type { ScriptExportedFile, ScriptRenderedImage } from "../host";
import { preflightRenders, renderPresentation, type PresentationRenderArtifact, type PresentationRenderOptions, type PresentationRenderer } from "../render/job";
import { readPngHeader } from "../render/encode";
import type { RenderViewsOptions } from "../render/views";
import { reportLongCallProgress } from "./apply-ledger";
import { printPdfsHere, requireActivePrint, type PdfPrintJob, type PdfPrinter } from "./print-pdf";
import { renderScriptRequests } from "./render-images";

export interface ExportArtifactToPersist {
  readonly request: ScriptExportRequest;
  readonly artifact: ExportedArtifact;
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mime: string;
  /** Content digest of `bytes` (`sha384:<hex>`). Preferred over legacy `sha256` (#3581). */
  readonly digest: ContentDigest;
  /** Legacy hex SHA-256 of `bytes`. Kept alongside `digest` for one transition release (#3581). */
  readonly sha256: string;
  readonly revision: number;
}

const BARE_SHA256_RE = /^[a-f0-9]{64}$/;

/**
 * Read an export record's content digest (`<alg>:<hex>`), preferring `digest`
 * (`sha384:<hex>` for new exports) and falling back to legacy `sha256`
 * (`sha256:<hex>`) for older saved records (#3581). Fails closed (returns
 * `null`) when `digest` is present but malformed rather than falling back.
 */
export function exportFileDigest(record: { readonly digest?: string | null; readonly sha256?: string | null }): ContentDigest | null {
  if (record.digest !== undefined && record.digest !== null) {
    return typeof record.digest === "string" && parseContentDigest(record.digest) ? (record.digest as ContentDigest) : null;
  }
  if (typeof record.sha256 === "string") {
    if (parseContentDigest(record.sha256)) return record.sha256 as ContentDigest;
    if (BARE_SHA256_RE.test(record.sha256)) return `sha256:${record.sha256}`;
  }
  return null;
}

export interface PersistedExportLocation {
  readonly downloadUrl?: string;
  /** How a client fetches `downloadUrl` without a browser, in words. */
  readonly downloadAuth?: string;
  readonly filePath?: string;
}

// Travels with the file through a pending render, never in its JSON receipt.
const stillPng = Symbol("inline still");
type WithStill = ScriptExportedFile & { readonly [stillPng]?: Uint8Array };

/** First small, saved server still. Never dereference a URL or a local file supplied by a host. */
export function stillPreviewOf(files: readonly WithStill[]): { readonly fileIndex: number; readonly png: Uint8Array } | undefined {
  for (const [i, file] of files.entries()) {
    const png = file[stillPng];
    if (png) return { fileIndex: i + 1, png };
  }
  return undefined;
}

export interface ExportScriptRequestsOptions {
  /** On read-only runs only, return one small still alongside the saved files. */
  readonly previewStill?: boolean;
  /** Called for each exported file so the host can save it and return a download URL or file path. */
  readonly persist?: (artifact: ExportArtifactToPersist) => Promise<PersistedExportLocation | void>;
  /**
   * Authorized plan cuts for the visible sheet viewports. Failure stops the entire batch before storage.
   * When printing apart, the signal stops further reads on timeout or cancellation.
   */
  readonly loadBackgrounds?: (views: readonly ViewElement[], signal?: AbortSignal) => Promise<ViewBackgrounds>;
  /**
   * Who draws PDFs: `printPdfsApart` (`../render/views`) for a server that has
   * other people to answer, or, by default, this process, on the calling thread.
   */
  readonly pdfPrinter?: PdfPrinter;
  /**
   * Who draws saved sheet/view PNGs (`target: "png"`): `renderViewsApart` (`../render/views`)
   * for a server that has other people to answer, or, by default, `renderScriptRequests` here.
   */
  readonly imageRenderer?: (model: ModelState, requests: readonly ScriptRenderRequest[], opts?: RenderViewsOptions) => Promise<readonly ScriptRenderedImage[]>;
  /** Linked 3D models drawn as halftone context in saved 3D view PNGs. */
  readonly linked3d?: readonly LinkedSurfaceSource[];
  /** Aborts when nobody waits for the files any more. A host leaves it out once a person approved the export. */
  readonly signal?: AbortSignal;
  /** Project metadata passed to `EXPORT_TARGET_POINT` writers. Omit the name when only an ID is known. */
  readonly project?: { readonly id: string; readonly name?: string; readonly number?: string };
  /** ISO 8601 timestamp passed to deterministic export writers (defaults to current time). */
  readonly timeStamp?: string;
  /** Threads and time limit for render requests (`rendering.renderStill` / `renderFlythrough`). */
  readonly render?: PresentationRenderOptions;
  /**
   * Who makes render requests: a render machine's client (`renderServiceRenderer`)
   * or, by default, a render job on this machine (`renderPresentation`).
   */
  readonly renderer?: PresentationRenderer;
}

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "model/gltf-binary": ".glb",
  "model/obj": ".obj",
  "model/stl": ".stl",
  "application/x-step": ".ifc",
  "model/ifc": ".ifc",
  "application/pdf": ".pdf",
  "image/vnd.dwg": ".dwg",
  "image/vnd.dxf": ".dxf",
  "image/png": ".png",
  "application/zip": ".zip",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
};

function sanitizeFileName(raw: string, fallbackStem: string, mime: string): string {
  const ext = MIME_EXTENSIONS[mime] ?? "";
  const source = typeof raw === "string" ? raw : "";
  const cleaned = source
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._ -]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/^[.-]+/, "")
    .slice(0, 100);
  const base = cleaned || fallbackStem;
  if (ext === ".pdf") return base.replace(/\.pdf$/i, "").slice(0, 96) + ext;
  if (ext && !base.toLowerCase().endsWith(ext)) return `${base}${ext}`;
  return base;
}

function defaultFileStem(model: ModelState, req: ScriptExportRequest): string {
  const modelPart = (typeof model.modelId === "string" && model.modelId ? model.modelId : "model").replace(/[^A-Za-z0-9._-]/g, "-");
  if (req.scope.kind === "elements") {
    const [id] = req.scope.ids;
    if (id !== undefined && req.scope.ids.length === 1) {
      const el = model.elements[id];
      if (el && el.kind === "part" && el.mark.trim()) return el.mark.trim();
      if (el && el.kind === "part_type" && el.definition.typeName.trim()) return el.definition.typeName.trim();
      return id;
    }
    return `${modelPart}-${req.scope.ids.length}-elements`;
  }
  if (req.scope.kind === "level") {
    const lv = model.elements[req.scope.levelId];
    const name = lv && lv.kind === "level" ? lv.name : req.scope.levelId;
    return `${modelPart}-${name}`;
  }
  if (req.scope.kind === "view") {
    const v = model.elements[req.scope.viewId];
    const name = v && v.kind === "view" ? v.name : req.scope.viewId;
    return `${modelPart}-${name}`;
  }
  if (req.render) return `${modelPart}-${req.render.kind}`;
  if (req.scope.kind === "sheet") {
    const s = model.elements[req.scope.sheetId];
    const name = s && s.kind === "sheet" ? sheetExportFileStem(s, model) : req.scope.sheetId;
    return `${modelPart}-${name}`;
  }
  return modelPart;
}

function toKernelScope(scope: ScriptExportRequest["scope"]): ExportScope {
  if (scope.kind === "model") return { kind: "model" };
  if (scope.kind === "level") return { kind: "level", levelId: asElementId(scope.levelId) };
  if (scope.kind === "view") return { kind: "view", viewId: asElementId(scope.viewId) };
  // A PDF set names an ordered selection of sheet elements. Only the script printer consumes it.
  if (scope.kind === "sheets") return { kind: "elements", ids: scope.sheetIds.map(id => asElementId(id)) };
  if (scope.kind === "sheet") return { kind: "sheet", sheetId: asElementId(scope.sheetId) };
  return { kind: "elements", ids: scope.ids.map((id) => asElementId(id)) };
}

async function ensureTargetLoaded(target: string): Promise<void> {
  // bim-ifc registers the IFC writer and the BCF writer that reads its GlobalIds.
  if (target === "ifc" || target.endsWith(".ifc") || target === "bcf") {
    try {
      // Optional built-in IFC target registration when @permitzip/bim-ifc is installed.
      const modName = "@permitzip/bim-ifc";
      await import(modName);
    } catch {
      // Non-fatal: exportTo will report a clear unknown-target error if IFC is unavailable.
    }
  }
  if (target === "dwg" || target === "dxf" || target.endsWith(".dwg") || target.endsWith(".dxf")) {
    try {
      // Built-in DWG/DXF target registration when @permitzip/bim-cad is installed.
      const modName = "@permitzip/bim-cad";
      await import(modName);
    } catch {
      // Non-fatal: exportTo will report a clear unknown-target error if CAD export is unavailable.
    }
  }
  if (target === "landxml" || target.endsWith(".landxml")) {
    try {
      const modName = "@permitzip/bim-pack-civil";
      await import(modName);
    } catch {
      // Non-fatal: exportTo will report a clear unknown-target error if Civil export is unavailable.
    }
  }
  if (target === "radiance" || target.endsWith(".radiance")) {
    try {
      const modName = "@permitzip/bim-pack-electrical";
      await import(modName);
    } catch {
      // Non-fatal: exportTo will report a clear unknown-target error if Electrical export is unavailable.
    }
  }
}

const isPdfRequest = (req: ScriptExportRequest) => !req.render && (req.scope.kind === "sheets" || req.target === "pdf");
const isPngRequest = (req: ScriptExportRequest) => !req.render && req.target === "png";

const SCOPE_WORDS: Readonly<Record<ExportScopeKind, { readonly writes: string; readonly asked: string }>> = {
  model: { writes: "the whole model", asked: "the whole model" },
  level: { writes: "one level", asked: "one level" },
  elements: { writes: "chosen elements", asked: "chosen elements" },
  view: { writes: "one view", asked: "one view" },
  sheet: { writes: "a sheet", asked: "one sheet" },
};

async function loadExportTargets(requests: readonly ScriptExportRequest[]): Promise<void> {
  for (const req of requests) if (!req.render && !isPdfRequest(req) && !isPngRequest(req)) await ensureTargetLoaded(req.target);
}

/** A selection check sees the same outside-reader projection as the file, at most once per batch. */
function sharedProjection(model: ModelState): () => ModelState {
  let projected: ModelState | undefined;
  return () => (projected ??= projectModelForExport(model));
}

/**
 * The first request its format can never write (IFC of one sheet), in words
 * that name it; null when every one can be tried. Reads each format's own
 * `scopes` and builds nothing, so a preview can refuse the request before
 * anyone approves an edit, and a batch before its first file (#1958).
 *
 * A format this server doesn't know is not judged here: the host that writes
 * the files may know it, and `exportTo` refuses it by name otherwise.
 */
export async function exportScopeIssue(model: ModelState, requests: readonly ScriptExportRequest[], projectId: string = defaultExportProjectId(model)): Promise<string | null> {
  await loadExportTargets(requests);
  return loadedScopeIssue(model, requests, sharedProjection(model), projectId);
}

/** The project ID `exportScriptRequests` gives writers when the host names none. Generated IFC GlobalIds depend on it. */
export function defaultExportProjectId(model: ModelState): string {
  return model.modelId || "model";
}

/**
 * `exportScopeIssue` once every format the requests name is loaded. `projectId` is the one the files will be
 * written under: a chosen-pieces IFC can then refuse a generated GlobalId an import already holds (#2786).
 */
function loadedScopeIssue(model: ModelState, requests: readonly ScriptExportRequest[], shared: () => ModelState, projectId: string): string | null {
  return withModelStatePacks(model, () => {
    const targets = exportTargets();
    const bySheet = new Map<string, number>();
    let companionPages = 0;
    for (const req of requests) {
      const zipIssue = cadZipIssue(req);
      if (zipIssue) return zipIssue.message;
      // Each live PDF figure on a sheet costs one page in each archive. Use
      // the checked drawing index without building a scene or opening files.
      if (req.zip && req.scope.kind === "sheet") {
        const { sheetId } = req.scope;
        let count = bySheet.get(sheetId);
        if (count === undefined) {
          count = 0;
          for (const item of documentIndex(model).itemsByOwner.get(sheetId) ?? []) {
            if (item.figure?.kind === "pdf") count++;
          }
          bySheet.set(sheetId, count);
        }
        companionPages += count;
      }
      if (req.render || req.scope.kind === "sheets") continue; // `pdfExportIssue` checks a sheet set.
      const def = req.target === "pdf"
        ? { label: "PDF", scopes: ["sheet", "view"] as const }
        : req.target === "png"
          ? { label: "PNG", scopes: ["sheet", "view"] as const }
          : targets.find((d) => d.id === req.target);
      const asked: ExportScopeKind = req.scope.kind;
      if (req.target === "ifc" && req.schema === "IFC4" && asked !== "model" && asked !== "level") {
        return `File request ${JSON.stringify(req.label)} can't be written: IFC4 requires the whole model or one level.`;
      }
      if (!def) continue;
      if (def.scopes.some((scope) => scope === asked)) {
        if (asked === "elements" && "checkSelection" in def && def.checkSelection) {
          try {
            def.checkSelection({ model: shared(), scope: toKernelScope(req.scope), project: { id: projectId } });
          } catch (err) {
            if (!(err instanceof ExportTargetError)) throw err;
            return `File request ${JSON.stringify(req.label)} can't be written: ${err.message.replace(/ Nothing was written\.$/, "")}`;
          }
        }
        continue;
      }
      const writes = req.target === "pdf" || req.target === "png" ? "requires a sheet or view scope" : `writes ${def.scopes.map((scope) => SCOPE_WORDS[scope].writes).join(" or ")}`;
      return `File request ${JSON.stringify(req.label)} can't be written: ${def.label} ${writes}, not ${SCOPE_WORDS[asked].asked}.`;
    }
    return pdfExportIssue(requests, companionPages);
  });
}

/**
 * Default host-side exporter for `bim_run_script` (`ctx.export` / `documents.exportModel`).
 * Runs each queued export through `EXPORT_TARGET_POINT` (`glb`, `obj`, `stl`, `ifc`,
 * or any registered add-on export target), hashes the output, and invokes `opts.persist`
 * when supplied so the host can return a download link or local file path.
 *
 * A scope a format can't write is refused before the first file is built. Every
 * request is built before any is persisted, so any other refusal (an unknown
 * target, a sheet that isn't there) also stops the batch with no file written,
 * and the refusal's "Nothing was written" stays true (#800).
 */
export async function exportScriptRequests(
  model: ModelState,
  requests: readonly ScriptExportRequest[],
  opts: ExportScriptRequestsOptions = {},
): Promise<readonly ScriptExportedFile[]> {
  if (requests.length === 0) return [];
  // A batch of PDFs/PNGs alone loads nothing, so it joins the print/render queue without waiting.
  const projectShared = sharedProjection(model);
  const pdfIssue = pdfExportIssue(requests);
  if (!pdfIssue && !requests.every((r) => isPdfRequest(r) || isPngRequest(r))) await loadExportTargets(requests);
  const project = opts.project ?? { id: defaultExportProjectId(model) };
  const issue = pdfIssue ?? loadedScopeIssue(model, requests, projectShared, project.id);
  if (issue) throw new Error(issue + " Nothing was written.");
  preflightRenders(requests);
  const timeStamp = opts.timeStamp ?? new Date().toISOString();
  const out: WithStill[] = [];
  let wantStill = opts.previewStill;
  // Exported files leave the model's audience: export the outside-reader projection (no private notes).
  const shared = projectShared();
  const jobs: PdfPrintJob[] = [];
  const pngJobs: ScriptRenderRequest[] = [];
  const built: {
    readonly req: ScriptExportRequest;
    readonly artifact: ExportedArtifact | AfterPrint | ((images: readonly ScriptRenderedImage[]) => ExportedArtifact);
    readonly fromPng?: true;
    readonly render?: PresentationRenderArtifact;
  }[] = [];
  const renders = requests.filter((r) => r.render).length;
  let rendered = 0;
  const inputOf = (req: ScriptExportRequest): ExportTargetInput => ({
    model: shared,
    // Interchange writers use the model ID as a default name. Never print that fallback on a sheet.
    project: { ...project, name: opts.project?.name ?? (isPdfRequest(req) ? "" : model.modelId || "Building Model") },
    timeStamp,
    scope: toKernelScope(req.scope),
    ...(req.fileName !== undefined ? { fileName: req.fileName } : {}),
    options: {
      ...(req.options ?? {}),
      ...(req.schema !== undefined ? { schema: req.schema } : {}),
      ...(req.include4d === true ? { include4d: true } : {}),
      ...(req.recordEvidenceIds !== undefined ? { recordEvidenceIds: req.recordEvidenceIds } : {}),
      ...(req.detail !== undefined ? { detail: req.detail } : {}),
      ...(req.centerAtOrigin !== undefined ? { centerAtOrigin: req.centerAtOrigin } : {}),
      ...(req.unit !== undefined ? { unit: req.unit } : {}),
      ...(req.upAxis !== undefined ? { upAxis: req.upAxis } : {}),
      ...(req.version !== undefined ? { version: req.version } : {}),
      ...(req.mode !== undefined ? { mode: req.mode } : {}),
      ...(req.indoorRelativeHumidity !== undefined ? { indoorRelativeHumidity: req.indoorRelativeHumidity } : {}),
      ...(req.points !== undefined ? { points: req.points } : {}),
      ...(req.columns !== undefined ? { columns: req.columns } : {}),
      ...(req.zones !== undefined ? { zones: req.zones } : {}),
      ...(req.questions !== undefined ? { questions: req.questions } : {}),
      ...(req.findings !== undefined ? { findings: req.findings } : {}),
      ...(req.metrics !== undefined ? { metrics: req.metrics } : {}),
      ...(req.metricsSeries !== undefined ? { series: req.metricsSeries } : {}),
      ...(req.metricSections !== undefined ? { sections: req.metricSections } : {}),
    },
  });
  for (const req of requests) {
    if (req.render) {
      // A presentation render: path traced in a render job from this saved revision, not written by an export target.
      // Its progress reaches a long tool call (pending answers, MCP progress notifications) and the host's own hook.
      const nth = rendered++;
      const what = `${req.render.kind} ${JSON.stringify(req.label)}${renders > 1 ? ` (${nth + 1} of ${renders})` : ""}`;
      const onProgress = (fraction: number) => {
        reportLongCallProgress({ done: (nth + fraction) / renders, message: `Rendering ${what} on the server: ${Math.floor(fraction * 100)}% traced.` });
        opts.render?.onProgress?.(fraction);
      };
      const render = await (opts.renderer ?? renderPresentation)(shared, req, { ...opts.render, onProgress });
      built.push({ req, artifact: renderArtifact(shared, req, render, timeStamp), render });
      continue;
    }
    const input = inputOf(req);
    if (isPdfRequest(req)) {
      const { model: _model, ...settings } = input;
      const index = jobs.length;
      jobs.push({ input: settings, ...(req.scope.kind === "sheets" ? { sheetIds: req.scope.sheetIds } : {}) });
      built.push({ req, artifact: (pages: readonly ExportedArtifact[]) => {
        const page = pages[index];
        if (!page) throw new Error("A PDF is missing from the print. Nothing was written.");
        return page;
      } });
      continue;
    }
    if (isPngRequest(req)) {
      if (req.scope.kind !== "sheet" && req.scope.kind !== "view") {
        throw new Error("PNG requires a sheet or view scope. Nothing was written.");
      }
      if (req.scope.kind === "sheet") {
        const sheet = shared.elements[req.scope.sheetId];
        if (!sheet || sheet.kind !== "sheet" || sheet.deleted) throw new Error("Choose an existing sheet. Nothing was written.");
      } else {
        const view = shared.elements[req.scope.viewId];
        if (!view || view.kind !== "view" || view.deleted) throw new Error("Choose an existing view. Nothing was written.");
      }
      const index = pngJobs.length;
      pngJobs.push({
        kind: req.scope.kind === "sheet" ? "sheet" : "view",
        targetId: req.scope.kind === "sheet" ? req.scope.sheetId : req.scope.viewId,
        label: req.label,
        ...(req.image ?? {}),
      });
      built.push({
        req,
        fromPng: true,
        artifact: (images: readonly ScriptRenderedImage[]) => {
          const im = images[index];
          if (!im) throw new Error("A PNG image is missing from the render. Nothing was written.");
          return pngArtifact(shared, req, im, timeStamp);
        },
      });
      continue;
    }
    await ensureTargetLoaded(req.target);
    if (req.zip) requireActivePrint(opts.signal);
    const artifact = req.zip ? await prepareCadZip(req.target, input, jobs) : exportTo(req.target, input);
    built.push({ req, artifact });
  }
  // One printer invocation shares the model, time limit and page budget across sheets and CAD companions.
  let printed: readonly ExportedArtifact[] = [];
  if (jobs.length) {
    const sheets = jobs.reduce((n, job) => n + (job.sheetIds?.length ?? 1), 0);
    const limit = printLimitIssue(sheets);
    if (limit) throw new Error(limit.message + " Nothing was written.");
    reportLongCallProgress({ done: rendered / Math.max(1, renders), message: `Printing ${sheets} sheet${sheets === 1 ? "" : "s"} to PDF on the server.` });
    printed = await (opts.pdfPrinter ?? printPdfsHere)(shared, jobs, {
      ...(opts.loadBackgrounds ? { loadBackgrounds: opts.loadBackgrounds } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  }
  let renderedPngs: readonly ScriptRenderedImage[] = [];
  if (pngJobs.length) {
    requireActivePrint(opts.signal);
    let pngFailure: string | undefined;
    const drawImages = opts.imageRenderer ?? renderScriptRequests;
    renderedPngs = await drawImages(shared, pngJobs, {
      ...(opts.loadBackgrounds ? { loadBackgrounds: opts.loadBackgrounds } : {}),
      ...(opts.linked3d ? { linked3d: opts.linked3d } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
      onNote: (words) => { pngFailure = [pngFailure, words].filter(Boolean).join(" "); },
    });
    if (pngFailure || renderedPngs.length !== pngJobs.length) {
      throw new Error(`${pngFailure ?? "A PNG image could not be rendered."} Nothing was written.`);
    }
  }
  // Finish every archive and check for cancellation before the first write, never between files.
  if (jobs.length || pngJobs.length || requests.some(r => r.zip)) requireActivePrint(opts.signal);
  const ready = built.map(({ req, artifact, fromPng, render }) => ({
    req,
    artifact: typeof artifact === "function"
      ? (fromPng ? (artifact as (images: readonly ScriptRenderedImage[]) => ExportedArtifact)(renderedPngs) : (artifact as AfterPrint)(printed))
      : artifact,
    render,
  }));
  const usedFileNames = new Set<string>();
  const uniqueBatchFileName = (candidate: string, req: ScriptExportRequest): string => {
    if (!usedFileNames.has(candidate.toLowerCase())) {
      usedFileNames.add(candidate.toLowerCase());
      return candidate;
    }
    const dot = candidate.lastIndexOf(".");
    const stem = dot > 0 ? candidate.slice(0, dot) : candidate;
    const ext = dot > 0 ? candidate.slice(dot) : "";
    const tag = req.scope.kind === "sheet" ? req.scope.sheetId.replace(/[^A-Za-z0-9._-]+/g, "_") : "";
    if (tag) {
      const tagged = `${stem}-${tag}${ext}`;
      if (!usedFileNames.has(tagged.toLowerCase())) {
        usedFileNames.add(tagged.toLowerCase());
        return tagged;
      }
    }
    for (let i = 2; ; i++) {
      const next = `${stem}-${i}${ext}`;
      if (!usedFileNames.has(next.toLowerCase())) {
        usedFileNames.add(next.toLowerCase());
        return next;
      }
    }
  };
  for (const { req, artifact, render } of ready) {
    const bytes = artifact.bytes;
    const mime = artifact.row.mediaType;
    const digest: ContentDigest = `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const fallbackStem = defaultFileStem(model, req);
    const fileName = uniqueBatchFileName(
      sanitizeFileName(req.zip ? artifact.row.fileName : req.fileName ?? artifact.row.fileName ?? fallbackStem, fallbackStem, mime),
      req,
    );
    const persisted = opts.persist
      ? await opts.persist({
          request: req,
          artifact,
          bytes,
          fileName,
          mime,
          digest,
          sha256,
          revision: model.revision,
        })
      : undefined;
    const downloadUrl = persisted && typeof persisted === "object" ? persisted.downloadUrl : undefined;
    const downloadAuth = downloadUrl && persisted && typeof persisted === "object" ? persisted.downloadAuth : undefined;
    const filePath = persisted && typeof persisted === "object" ? persisted.filePath : undefined;
    // Keep only one bounded buffer in the reconnect ledger. Its source is the
    // completed render itself, after persistence, never another export or a ZIP.
    const header = wantStill && (downloadUrl || filePath) && req.target === "still" && req.render?.kind === "still"
      && mime === "image/png" && bytes.byteLength <= 768 * 1024 ? readPngHeader(bytes) : null;
    const attach = header && req.render && header.width === req.render.width && header.height === req.render.height
      && Math.max(header.width, header.height) <= 1280 && header.bitDepth === 8 && header.colorType === 2;
    if (attach) wantStill = false;
    out.push({
      ...(attach ? { [stillPng]: Uint8Array.from(bytes) } : {}),
      label: req.label,
      target: req.target,
      fileName,
      mime,
      sizeBytes: bytes.byteLength,
      digest,
      sha256,
      revision: model.revision,
      scope: req.scope,
      ...(downloadUrl ? { downloadUrl } : {}),
      ...(downloadAuth ? { downloadAuth } : {}),
      ...(filePath ? { filePath } : {}),
      metadata: {
        summary: artifact.row.summary,
        counts: artifact.row.counts,
        // The same, by the file's own entity names (IFC: "IfcWall": 12), so a reader can check the counts against the file.
        ...(artifact.row.byEntity ? { by_entity: artifact.row.byEntity } : {}),
        ...(render ? render.metadata : {}),
        ...(artifact.row.meshManifest ? { mesh_manifest: artifact.row.meshManifest } : {}),
        ...(artifact.row.recordEvidence ? { record_evidence: artifact.row.recordEvidence } : {}),
        ...(artifact.row.warnings.length > 0 ? { warnings: artifact.row.warnings } : {}),
        // What the writer left out of the file, by kind, with why (IFC: views, sheets, types, decisions...).
        ...(artifact.row.skipped && artifact.row.skipped.length > 0 ? { skipped: artifact.row.skipped } : {}),
        ...reportMetadata(artifact.row),
      },
    });
  }
  return out;
}

/** The most approximated elements an answer lists one by one; past it, the first ones and how many in all. */
export const EXPORT_METADATA_APPROXIMATED_LIMIT = 100;

/**
 * The rest of the writer's report, kept small enough for an answer (#2155): the schema, its notes, coverage by class
 * (one row per class) and the approximated elements, all of them up to the limit, else the first ones and the total.
 */
export function reportMetadata(row: ExportArtifactRow): Record<string, unknown> {
  const approximated = row.approximated ?? [];
  return {
    ...(row.schema !== undefined ? { schema: row.schema } : {}),
    ...(row.notes && row.notes.length > 0 ? { notes: row.notes } : {}),
    ...(row.coverage && Object.keys(row.coverage).length > 0 ? { coverage: row.coverage } : {}),
    ...(approximated.length > 0 ? {
      approximated: approximated.slice(0, EXPORT_METADATA_APPROXIMATED_LIMIT),
      ...(approximated.length > EXPORT_METADATA_APPROXIMATED_LIMIT ? { approximated_total: approximated.length } : {}),
    } : {}),
  };
}

/** Build all companions before persistence so a failed page cannot leave a broken drawing. */
type AfterPrint = (pages: readonly ExportedArtifact[]) => ExportedArtifact;
async function prepareCadZip(format: string, input: ExportTargetInput, jobs: PdfPrintJob[]): Promise<AfterPrint> {
  const { scope } = input;
  if ((format !== "dwg" && format !== "dxf") || (scope.kind !== "sheet" && scope.kind !== "view")) {
    throw new Error("CAD ZIP preflight accepted an incompatible request.");
  }
  const { exportCadWithReferences } = await import("@permitzip/bim-cad");
  const drawing = exportCadWithReferences(format, { ...input, scope });
  const entries: ZipEntry[] = [{ name: drawing.fileName, data: drawing.bytes }];
  const first = jobs.length;
  const { model: _model, ...settings } = input;
  for (const ref of drawing.references) {
    if ("data" in ref) entries.push(ref);
    else jobs.push({ input: { ...settings, fileName: ref.name }, cadPage: ref.page });
  }
  const end = jobs.length;
  return pages => {
    for (let i = first; i < end; i++) {
      const page = pages[i];
      if (!page || page.row.fileName !== jobs[i]?.input.fileName) throw new Error("A CAD reference page is missing. Nothing was written.");
      entries.push({ name: page.row.fileName, data: page.bytes });
    }
    return describeExport({ id: format, label: format.toUpperCase() + " ZIP", mediaType: "application/zip" }, input, {
      fileName: drawing.fileName.replace(/\.(dwg|dxf)$/i, ".zip"), bytes: storedZip(entries),
      summary: drawing.summary + ". Extract all files together before opening the drawing.",
      warnings: drawing.warnings, counts: { ...drawing.counts, references: drawing.references.length },
    });
  };
}

/** A saved sheet or view PNG described as an export row, so it is hashed, named, persisted and listed like every other export. */
function pngArtifact(model: ModelState, req: ScriptExportRequest, image: ScriptRenderedImage, timeStamp: string): ExportedArtifact {
  const bytes = new Uint8Array(image.png);
  return {
    bytes,
    row: {
      target: "png",
      targetLabel: image.kind === "sheet" ? "Sheet PNG" : "View PNG",
      modelId: model.modelId,
      revision: model.revision,
      scope: toKernelScope(req.scope),
      fileName: req.fileName ?? `${defaultFileStem(model, req)}.png`,
      mediaType: "image/png",
      byteLength: bytes.byteLength,
      digest: `sha384:${createHash("sha384").update(bytes).digest("hex")}`,
      timeStamp,
      summary: `Saved ${image.kind} PNG (${image.targetName}, ${image.widthPx} × ${image.heightPx} px at ${image.dpi} dpi) at revision ${model.revision}.`,
      warnings: image.pdfPlaceholderCount
        ? ["Placed PDF pages appear as labeled frames in this PNG. Open the sheet in the editor or export a PDF to inspect their page content."]
        : [],
      counts: { widthPx: image.widthPx, heightPx: image.heightPx, dpi: image.dpi },
    },
  };
}

/** A render described as an export row, so it is hashed, named, persisted and listed like every other export. */
function renderArtifact(model: ModelState, req: ScriptExportRequest, render: PresentationRenderArtifact, timeStamp: string): ExportedArtifact {
  return {
    bytes: render.bytes,
    row: {
      target: req.target,
      targetLabel: req.render?.kind === "flythrough" ? "Flythrough frames (ZIP of PNG)" : "Still (PNG)",
      modelId: model.modelId,
      revision: model.revision,
      scope: toKernelScope(req.scope),
      fileName: `${defaultFileStem(model, req)}${render.extension}`,
      mediaType: render.mime,
      byteLength: render.bytes.byteLength,
      digest: `sha384:${createHash("sha384").update(render.bytes).digest("hex")}`,
      timeStamp,
      summary: render.summary,
      warnings: render.warnings,
      counts: render.counts,
    },
  };
}
