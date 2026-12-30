// SPDX-License-Identifier: Apache-2.0
import { solidEngineFor } from "../render/solid-engine";
import { createHash } from "node:crypto";
import { buildSheetSceneFor, buildViewScene, duplicatePrintedSheetNumberMessage, sheetExportFileStem, sheetNumberingScopeOf, sheetViewports, type ModelState, type Sheet, type SheetImage, type ViewBackgrounds, type ViewElement } from "@permitzip/bim-kernel";
import { describeExport, type ExportTargetInput, type ExportedArtifact } from "@permitzip/bim-kernel/formats";

/**
 * The PDFs a script exports: one saved sheet, an ordered set of sheets, or one
 * saved view. Reading what a PDF needs (`printBackgrounds`, the host's
 * authorized linked cuts) is apart from drawing it (`printPdf`), so a server
 * can read here, where the caller's access is checked, and draw in a process of
 * its own (`../render/views`).
 */

export const PDF_STOPPED = "The PDF was stopped: nobody was waiting for it any more. Nothing was written.";

export function requireActivePrint(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(PDF_STOPPED);
}

/** One PDF to print: an export's settings without its model, which travels once for the batch. */
export interface PdfPrintJob {
  readonly input: Omit<ExportTargetInput, "model">;
  /** An ordered set's sheets. Absent: the one sheet `input.scope` names. */
  readonly sheetIds?: readonly string[];
  /** Only the placed frame goes in the companion PDF, never a whole source document. */
  readonly cadPage?: SheetImage;
}

export interface PrintPdfsOptions {
  readonly loadBackgrounds?: (views: readonly ViewElement[], signal?: AbortSignal) => Promise<ViewBackgrounds>;
  readonly signal?: AbortSignal;
}

/** Prints every job, in order, or rejects with none. */
export type PdfPrinter = (model: ModelState, jobs: readonly PdfPrintJob[], opts?: PrintPdfsOptions) => Promise<readonly ExportedArtifact[]>;

function sheetsOf(model: ModelState, { input, sheetIds }: PdfPrintJob): readonly Sheet[] {
  if (!sheetIds && input.scope.kind !== "sheet") throw new Error("PDF requires a sheet or view scope. Nothing was written.");
  const ids = sheetIds ?? (input.scope.kind === "sheet" ? [input.scope.sheetId] : []);
  return ids.map((id) => {
    const sheet = model.elements[id];
    if (!sheet || sheet.kind !== "sheet" || sheet.deleted) throw new Error(sheetIds ? "Choose existing sheets. Nothing was written." : "Choose an existing sheet. Nothing was written.");
    return sheet;
  });
}

function viewOf(model: ModelState, { input }: PdfPrintJob): ViewElement {
  if (input.scope.kind !== "view") throw new Error("PDF requires a sheet or view scope. Nothing was written.");
  const view = model.elements[input.scope.viewId];
  if (!view || view.kind !== "view" || view.deleted) throw new Error("Choose an existing view. Nothing was written.");
  return view;
}

const viewsOn = (model: ModelState, sheets: readonly Sheet[]) => sheets.flatMap((sheet) => sheetViewports(model, sheet).map(({ view }) => view));

/** The linked plans one PDF shows, from the host's loader. Refuses a missing sheet or view before anything is read. */
export async function printBackgrounds(model: ModelState, job: PdfPrintJob, load: PrintPdfsOptions["loadBackgrounds"], signal?: AbortSignal): Promise<ViewBackgrounds | undefined> {
  requireActivePrint(signal);
  if (job.cadPage) return undefined;
  const views = !job.sheetIds && job.input.scope.kind === "view"
    ? [viewOf(model, job)]
    : viewsOn(model, sheetsOf(model, job));
  const backgrounds = await load?.(job.sheetIds ? [...new Map(views.map((view) => [view.id, view])).values()] : views, signal);
  // A loader can outlive a cancelled turn. Don't start the next read or draw.
  requireActivePrint(signal);
  return backgrounds;
}

/** Draws one PDF. The same model, job and backgrounds give the same bytes in any process. */
export async function printPdf(model: ModelState, job: PdfPrintJob, backgrounds: ViewBackgrounds | undefined): Promise<ExportedArtifact> {
  const input: ExportTargetInput = { ...job.input, model };
  if (job.cadPage) return printCadPage(input, job.cadPage);
  if (!job.sheetIds && input.scope.kind === "view") {
    const view = viewOf(model, job);
    await solidEngineFor(model);
    return printView(input, view, backgrounds);
  }
  const sheets = sheetsOf(model, job);
  // The CLI and the isolated print worker share this path. Load before drawing.
  // If loading fails the sheet may still be printable with simple extrusions.
  // The kernel records any missing plan bodies for the PDF writer to refuse.
  await solidEngineFor(model);
  const counts = { sheets: sheets.length, viewports: viewsOn(model, sheets).length, linkedPlans: Object.values(backgrounds ?? {}).filter((r) => r.length > 0).length };
  const [sheet] = sheets;
  if (job.sheetIds) return printSheetSet(input, job.sheetIds, backgrounds, counts);
  if (!sheet) throw new Error("Choose an existing sheet. Nothing was written.");
  return printSheet(input, sheet, backgrounds, counts);
}

async function printCadPage(input: ExportTargetInput, image: SheetImage): Promise<ExportedArtifact> {
  const { renderSheetPdfWith } = await import("@permitzip/bim-sheets/pdf-core");
  const revision = input.model.revision;
  const scene = {
    paper: image.size, revision, primitives: [], tags: [], dimensions: [], details: [], schedule: [],
    images: [{ ...image, at: { x: 0, y: 0 } }],
  };
  const snapshotSha256 = createHash("sha256").update(JSON.stringify(scene)).digest("hex");
  const pdf = await renderSheetPdfWith(scene, { title: "CAD reference", modelRevision: revision, snapshotSha256, renderer: "mutinybim-mcp" }, null);
  return describeExport({ id: "pdf", label: "CAD reference", mediaType: "application/pdf" }, input, {
    bytes: pdf.bytes, fileName: input.fileName ?? "reference.pdf", summary: "Placed PDF page", warnings: [],
  });
}

type Counts = Readonly<Record<string, number>>;

/** Reuse the drawing-set printer, with only the explicitly requested saved sheets and their authorized cuts. */
async function printSheetSet(input: ExportTargetInput, ids: readonly string[], backgrounds: ViewBackgrounds | undefined, counts: Counts): Promise<ExportedArtifact> {
  const { model, project } = input;
  const dup = duplicatePrintedSheetNumberMessage(
    ids.flatMap((id) => {
      const el = model.elements[id];
      return el?.kind === "sheet" && !el.deleted ? [el] : [];
    }),
  );
  if (dup) throw new Error(`${dup} Nothing was written.`);
  const { renderDrawingSet, nodeNoteFonts } = await import("@permitzip/bim-sheets");
  const set = await renderDrawingSet(model, {
    sheets: ids, projectName: project.name, projectNumber: project.number, backgrounds,
    title: input.fileName ?? "Sheet review", noteFonts: nodeNoteFonts(), renderer: "mutinybim-mcp",
    snapshotSha256: createHash("sha256").update(JSON.stringify(model)).digest("hex"),
  });
  if (set.sheetPdfs.length !== ids.length || set.sheetPdfs.some((page, i) => page.sheetId !== ids[i])) {
    throw new Error("Printed sheets differ from the requested order. Nothing was written.");
  }
  return describeExport({ id: "pdf", label: "Sheet set PDF", mediaType: "application/pdf" }, input, {
    bytes: set.pdf.bytes, fileName: input.fileName ?? "sheet-set.pdf",
    summary: `Review print of ${ids.length} sheets at revision ${model.revision}.`,
    warnings: set.printNotes,
    counts,
  });
}

/** The printer loads fonts asynchronously. Keep this I/O outside the kernel writers. */
async function printSheet(input: ExportTargetInput, sheet: Sheet, backgrounds: ViewBackgrounds | undefined, counts: Counts): Promise<ExportedArtifact> {
  const { model } = input;
  const scene = buildSheetSceneFor(model, sheet.id, {
    projectName: input.project.name, projectNumber: input.project.number, backgrounds,
  });
  const { renderSheetPdf, modelPrintOptions, sheetPrintNotes } = await import("@permitzip/bim-sheets");
  const snapshotSha256 = createHash("sha256").update(JSON.stringify(scene)).digest("hex");
  const scope = sheetNumberingScopeOf(sheet);
  const title = scope ? `${sheet.number} [${scope}] ${sheet.title}` : `${sheet.number} ${sheet.title}`;
  const defaultName = `${sheetExportFileStem(sheet, model)}.pdf`;
  const pdf = await renderSheetPdf(scene, {
    title, modelRevision: model.revision, snapshotSha256, renderer: "mutinybim-mcp",
  }, undefined, null, modelPrintOptions(model));
  return describeExport({ id: "pdf", label: "Sheet PDF", mediaType: "application/pdf" }, input, {
    bytes: pdf.bytes, fileName: input.fileName ?? defaultName,
    summary: `Review print of sheet ${sheet.number}${scope ? ` (${scope})` : ""} at revision ${model.revision}.`,
    warnings: sheetPrintNotes(model, sheet.id, sheet.number, pdf),
    counts,
  });
}

/** Draws one standalone view (plan, section, elevation, 3D, detail, drafting, schedule) to a review PDF sized to the view at its scale. */
async function printView(input: ExportTargetInput, view: ViewElement, backgrounds: ViewBackgrounds | undefined): Promise<ExportedArtifact> {
  const { model } = input;
  const viewBgs = backgrounds?.[view.id] ?? [];
  const { scene } = buildViewScene(model, view.id, viewBgs);
  const { renderSheetPdf, modelPrintOptions } = await import("@permitzip/bim-sheets");
  const snapshotSha256 = createHash("sha256").update(JSON.stringify(scene)).digest("hex");
  const pdf = await renderSheetPdf(scene, {
    title: view.name, modelRevision: model.revision, snapshotSha256, renderer: "mutinybim-mcp",
  }, undefined, null, modelPrintOptions(model));
  const counts = { views: 1, linkedPlans: viewBgs.length > 0 ? 1 : 0 };
  return describeExport({ id: "pdf", label: "View PDF", mediaType: "application/pdf" }, input, {
    bytes: pdf.bytes, fileName: input.fileName ?? `${view.name}.pdf`,
    summary: `Review print of view ${view.name} at revision ${model.revision}.`,
    warnings: [],
    counts,
  });
}

/** Prints in this process, on the calling thread: for a command line or a test, never a server with others to answer. */
export const printPdfsHere: PdfPrinter = async (model, jobs, opts = {}) => {
  const made: ExportedArtifact[] = [];
  for (const job of jobs) made.push(await printPdf(model, job, await printBackgrounds(model, job, opts.loadBackgrounds, opts.signal)));
  return made;
};
