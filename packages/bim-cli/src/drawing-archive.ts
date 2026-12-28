import { canonicalBytes, payloadDigest, type ModelState } from "@permitzip/bim-kernel";
import { parseModelFile } from "./model-file";
import { PlainError } from "./options";

export class DrawingArchiveError extends PlainError {}

interface ArchivedDrawingInput {
  readonly underlayId: string;
  readonly bytes: Uint8Array;
}

export interface ArchivedDrawingPairInput {
  readonly modelPath: string;
  readonly modelBytes: Uint8Array;
  readonly dxf: ArchivedDrawingInput;
  readonly pdf: ArchivedDrawingInput;
}

function reopenSnapshot(input: ArchivedDrawingPairInput) {
  const model = parseModelFile(new TextDecoder().decode(input.modelBytes), input.modelPath);
  return { model, snapshotDigest: payloadDigest(input.modelBytes) };
}

function checkPin(model: ModelState, input: ArchivedDrawingInput, format: "dxf" | "pdf", label: string) {
  const underlay = model.elements[input.underlayId];
  if (underlay?.kind !== "drawing_underlay" || underlay.source?.format !== format) {
    throw new DrawingArchiveError(`${label}: "${input.underlayId}" is not a saved ${format.toUpperCase()} underlay.`);
  }
  if (!Number.isSafeInteger(underlay.version) || underlay.version < 0) {
    throw new DrawingArchiveError(`${label}: "${input.underlayId}" has no valid saved underlay version.`);
  }
  const { name, sourceFileDigest, page } = underlay.source;
  if (typeof sourceFileDigest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(sourceFileDigest)) {
    throw new DrawingArchiveError(`${label}: "${name}" has no exact original-file receipt. Use a saved revision that pinned the original file.`);
  }
  if (input.bytes.byteLength === 0 || payloadDigest(input.bytes) !== sourceFileDigest) {
    throw new DrawingArchiveError(`${label}: the selected file differs from the original for "${name}". Choose an identical copy.`);
  }
  return { underlayId: underlay.id, underlayVersion: underlay.version, sourceName: name, sourceFileDigest, bytes: input.bytes.byteLength, page };
}

/** Reopen four explicitly named originals under two saved model heads. A matched hash is not an approval or a completeness claim. */
export async function reviewArchivedDrawingPairs(previous: ArchivedDrawingPairInput, current: ArchivedDrawingPairInput) {
  const old = reopenSnapshot(previous), next = reopenSnapshot(current);
  if (old.model.modelId !== next.model.modelId || !Number.isSafeInteger(old.model.revision)
    || !Number.isSafeInteger(next.model.revision) || old.model.revision >= next.model.revision) {
    throw new DrawingArchiveError("Choose retained and current snapshots of one model, with the retained revision first.");
  }
  const pins = [
    { saved: old, input: previous, label: "Retained revision", dxf: checkPin(old.model, previous.dxf, "dxf", "Retained revision"), pdf: checkPin(old.model, previous.pdf, "pdf", "Retained revision") },
    { saved: next, input: current, label: "Current revision", dxf: checkPin(next.model, current.dxf, "dxf", "Current revision"), pdf: checkPin(next.model, current.pdf, "pdf", "Current revision") },
  ] as const;
  const { parseCadFile, parseVectorPdf } = await import("@permitzip/bim-cad");
  async function reopenPair({ saved, input, label, dxf, pdf }: (typeof pins)[number]) {
    const page = pdf.page;
    if (typeof page !== "number" || !Number.isSafeInteger(page) || page <= 0) {
      throw new DrawingArchiveError(`${label}: "${pdf.sourceName}" has no pinned PDF page.`);
    }
    try {
      const drawing = parseCadFile(input.dxf.bytes);
      if (drawing.format !== "dxf") throw new Error("The selected DXF receipt is not a DXF file.");
      const sheet = await parseVectorPdf(input.pdf.bytes, { page });
      if (sheet.page !== page) throw new Error(`The pinned PDF page ${page} does not exist in this file.`);
      return {
        modelRevision: saved.model.revision, snapshotDigest: saved.snapshotDigest,
        dxf: {
          underlayId: dxf.underlayId, underlayVersion: dxf.underlayVersion, sourceName: dxf.sourceName,
          sourceFileDigest: dxf.sourceFileDigest, bytes: dxf.bytes, sourceVersion: drawing.sourceVersion,
        },
        pdf: { ...pdf, page, pageCount: sheet.pageCount },
      };
    } catch (error) {
      throw new DrawingArchiveError(`${label}: could not reopen both originals. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const [retained, latest] = await Promise.all([reopenPair(pins[0]), reopenPair(pins[1])]);
  const receipt = {
    format: "mutiny-drawing-archive-review/v1" as const,
    scope: "exact_original_bytes_and_selected_pdf_pages" as const,
    modelId: old.model.modelId,
    retained,
    current: latest,
  };
  return { ...receipt, digest: payloadDigest(canonicalBytes(receipt)) };
}
