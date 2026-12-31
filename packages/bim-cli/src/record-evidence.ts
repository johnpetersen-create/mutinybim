// SPDX-License-Identifier: Apache-2.0
import { gunzipSync } from "node:zlib";
import { recordEvidenceRows, type RecordEvidenceList, type RecordEvidenceRow } from "@permitzip/bim-kernel";
import { openExactSourceEvidence, type OpenExactSourceResult } from "@permitzip/bim-sheets/exact-source";
import type { MutinyIo } from "./cli";
import { parseModelFile } from "./model-file";
import { PlainError, UsageError } from "./options";

const MAX_DECOMPRESSED_MODEL_BYTES = 64 * 1024 * 1024;

function decodeModelBytes(bytes: Uint8Array, modelPath: string): string {
  const isGzip = (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) || /\.gz$/i.test(modelPath);
  if (!isGzip) return new TextDecoder("utf-8").decode(bytes);
  try {
    const inflated = gunzipSync(bytes, { maxOutputLength: MAX_DECOMPRESSED_MODEL_BYTES });
    return new TextDecoder("utf-8").decode(inflated);
  } catch (err) {
    throw new PlainError(`Could not decompress ${modelPath} (${err instanceof Error ? err.message : String(err)}).`);
  }
}

export const EVIDENCE_USAGE = "evidence <model> <record> [--asset <ref>=<file> ...] [--json]";

type EvidenceIo = Pick<MutinyIo, "readFileIfExists" | "stdout" | "stderr">;

export type EvidenceRowSourceState = { readonly status: "not_opened" } | OpenExactSourceResult;

export interface EvidenceCommandRow extends RecordEvidenceRow {
  readonly source: EvidenceRowSourceState;
}

export interface EvidenceCommandReport extends Omit<RecordEvidenceList, "rows" | "sourceBytes"> {
  readonly sourceBytes: "not_opened" | "local_verified" | "local_unreadable";
  readonly openedCount: number;
  readonly unreadableOpenedCount: number;
  readonly rows: readonly EvidenceCommandRow[];
  readonly unusedAssets?: readonly string[];
}

interface ParsedEvidenceArgs {
  readonly modelPath: string;
  readonly recordId: string;
  readonly assets: ReadonlyMap<string, string>;
  readonly json: boolean;
}

function parseEvidenceArgs(args: readonly string[]): ParsedEvidenceArgs {
  const positional: string[] = [];
  const assets = new Map<string, string>();
  let json = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) throw new UsageError(`mutiny ${EVIDENCE_USAGE}`);
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--asset") {
      const spec = args[++i];
      if (!spec || spec.startsWith("--")) throw new UsageError("--asset needs <ref>=<file>.");
      const eq = spec.indexOf("=");
      const ref = eq > 0 ? spec.slice(0, eq).trim() : "";
      const filePath = eq > 0 ? spec.slice(eq + 1) : "";
      if (!ref || !filePath) throw new UsageError(`--asset must be <ref>=<file>, not "${spec}".`);
      if (assets.has(ref)) throw new UsageError(`Name --asset ${ref}=... only once.`);
      assets.set(ref, filePath);
      continue;
    }
    throw new UsageError(`Unknown evidence option ${arg}.`);
  }

  const [modelPath, recordId] = positional;
  if (positional.length !== 2 || !modelPath || !recordId) {
    throw new UsageError(`mutiny ${EVIDENCE_USAGE}`);
  }
  return { modelPath, recordId, assets, json };
}

const shortDigest = (digest: string) => {
  const sep = digest.indexOf(":");
  return sep === -1 ? digest.slice(0, 16) : `${digest.slice(0, sep + 13)}…`;
};

function formatHumanReport(report: EvidenceCommandReport): string {
  const lines: string[] = [];
  const statusPart = report.status ? `, status: ${report.status}` : "";
  lines.push(
    `Record ${report.recordId} (${report.kind}, v${report.version}${statusPart}) — ${report.rows.length} citation${report.rows.length === 1 ? "" : "s"}`,
  );
  if (report.unreadable > 0) {
    lines.push(`  Note: ${report.unreadable} stored anchor${report.unreadable === 1 ? "" : "s"} could not be parsed.`);
  }
  for (const row of report.rows) {
    const support = row.supports ? ` ${row.supports}` : "";
    lines.push(`  #${row.n} [${row.from}]${support}`);
    lines.push(`     Source: ${row.assetRef} · ${row.where} (${shortDigest(row.digest)})`);
    if (row.source.status === "not_opened") {
      lines.push("     Status: not opened");
    } else if (row.source.status === "unreadable") {
      lines.push(`     Status: ${row.source.label} — ${row.source.reason}`);
    } else {
      const ex = row.source.excerpt;
      if (ex.kind === "pdf_page") {
        const reg = ex.region
          ? `, region ${(ex.region.left * 100).toFixed(1)}%, ${(ex.region.top * 100).toFixed(1)}%–${(ex.region.right * 100).toFixed(1)}%, ${(ex.region.bottom * 100).toFixed(1)}%`
          : "";
        const rot = ex.rotationDeg ? `, rotated ${ex.rotationDeg}°` : "";
        lines.push(`     Status: verified (PDF page ${ex.page} of ${ex.pageCount}, ${ex.widthMm} × ${ex.heightMm} mm${rot}${reg})`);
        if (ex.pageText) lines.push(`     Text:   ${ex.pageText}`);
      } else if (ex.kind === "worksheet_cells") {
        lines.push(`     Status: verified (${ex.format.toUpperCase()} ${ex.sheet}!${ex.range})`);
        const summary = ex.cells.map((c) => `${c.cell} = ${c.display === "" ? "(blank)" : c.display}`).join(" | ");
        lines.push(`     Cells:  ${summary}`);
      } else {
        const dims = ex.widthPx && ex.heightPx ? `, ${ex.widthPx}×${ex.heightPx} px` : "";
        lines.push(
          `     Status: verified (${ex.mimeType}${dims}, region ${(ex.region.left * 100).toFixed(1)}%, ${(ex.region.top * 100).toFixed(1)}%–${(ex.region.right * 100).toFixed(1)}%, ${(ex.region.bottom * 100).toFixed(1)}%)`,
        );
      }
    }
  }
  if (report.unusedAssets && report.unusedAssets.length > 0) {
    lines.push(`  Unused --asset ref(s) not cited by ${report.recordId}: ${report.unusedAssets.join(", ")}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * List a saved record's cited evidence rows and, for any local `--asset <ref>=<file>` supplied,
 * verify its digest locally (never uploading) and open ONLY the cited page or cells.
 * Strictly read-only: never modifies the model or any local file.
 */
export async function runEvidenceCommand(args: readonly string[], io: EvidenceIo): Promise<number> {
  if (args[0] === "help" || args[0] === "--help" || args[0] === "-h") {
    io.stdout(`usage: mutiny ${EVIDENCE_USAGE}\n`);
    return 0;
  }
  const parsed = parseEvidenceArgs(args);
  const modelBytes = await io.readFileIfExists(parsed.modelPath);
  if (!modelBytes) throw new PlainError(`There is no file ${parsed.modelPath}.`);
  const model = parseModelFile(decodeModelBytes(modelBytes, parsed.modelPath), parsed.modelPath);

  let list: RecordEvidenceList;
  try {
    list = recordEvidenceRows(model, parsed.recordId);
  } catch (err) {
    throw new PlainError(err instanceof Error ? err.message : String(err));
  }

  const assetBytes = new Map<string, { readonly filePath: string; readonly bytes: Uint8Array | null }>();
  for (const [ref, filePath] of parsed.assets) {
    const bytes = await io.readFileIfExists(filePath);
    assetBytes.set(ref, { filePath, bytes });
  }

  const citedRefs = new Set(list.rows.map((r) => r.assetRef));
  const unusedAssets = [...parsed.assets.keys()].filter((ref) => !citedRefs.has(ref));

  const rows: EvidenceCommandRow[] = [];
  let openedCount = 0;
  let unreadableOpenedCount = 0;

  for (const row of list.rows) {
    const supplied = assetBytes.get(row.assetRef);
    if (!supplied) {
      rows.push({ ...row, source: { status: "not_opened" } });
      continue;
    }
    openedCount += 1;
    if (supplied.bytes === null) {
      unreadableOpenedCount += 1;
      rows.push({
        ...row,
        source: {
          status: "unreadable",
          label: "Unreadable",
          code: "missing_file",
          assetRef: row.assetRef,
          expectedDigest: row.digest,
          reason: `Unreadable: local file not found (${supplied.filePath}).`,
        },
      });
      continue;
    }
    const opened = await openExactSourceEvidence(row, supplied.bytes, { fileName: supplied.filePath });
    if (opened.status === "unreadable") unreadableOpenedCount += 1;
    rows.push({ ...row, source: opened });
  }

  const sourceBytes: EvidenceCommandReport["sourceBytes"] =
    openedCount === 0 ? "not_opened" : unreadableOpenedCount > 0 ? "local_unreadable" : "local_verified";

  const report: EvidenceCommandReport = {
    recordId: list.recordId,
    kind: list.kind,
    version: list.version,
    ...(list.status !== undefined ? { status: list.status } : {}),
    unreadable: list.unreadable,
    sourceBytes,
    openedCount,
    unreadableOpenedCount,
    rows,
    ...(unusedAssets.length > 0 ? { unusedAssets } : {}),
  };

  if (parsed.json) io.stdout(`${JSON.stringify(report, null, 2)}\n`);
  else io.stdout(formatHumanReport(report));

  return unreadableOpenedCount > 0 ? 1 : 0;
}
