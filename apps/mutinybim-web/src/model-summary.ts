// SPDX-License-Identifier: Apache-2.0
/** What lists and cards say about a model, and the small record of it kept beside the model's file. */
import { randomBytes } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ModelState } from "@permitzip/bim-kernel";

export interface ModelSummary {
  readonly revision: number;
  readonly elements: number;
  readonly byKind: Readonly<Record<string, number>>;
  readonly levels: readonly string[];
  readonly connections: number;
}

/** The parts of a model its summary is made from. */
export type Summarized = Pick<ModelState, "revision" | "elements" | "connections">;

export function summarize(model: Summarized): ModelSummary {
  const byKind: Record<string, number> = {};
  const levels: string[] = [];
  for (const element of Object.values(model.elements)) {
    byKind[element.kind] = (byKind[element.kind] ?? 0) + 1;
    if (element.kind === "level" && "name" in element && typeof element.name === "string") levels.push(element.name);
  }
  return { revision: model.revision, elements: Object.keys(model.elements).length, byKind, levels, connections: model.connections.length };
}

/**
 * Which file a record is about. A save always makes a new file, so one of these differs after it. The disk's own number is
 * left out: it can change when the server moves, and the file is still the same.
 */
export interface FileStamp {
  readonly ino: string;
  readonly size: string;
  readonly mtimeNs: string;
  readonly ctimeNs: string;
}

export function fileStamp({ ino, size, mtimeNs, ctimeNs }: Pick<BigIntStats, keyof FileStamp>): FileStamp {
  return { ino: String(ino), size: String(size), mtimeNs: String(mtimeNs), ctimeNs: String(ctimeNs) };
}

export function sameStamp(a: FileStamp, b: FileStamp): boolean {
  return a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

/** Another version is another shape: it is made again, never guessed at. */
const RECORD_VERSION = 1;
const count = z.int().nonnegative();
const summarySchema: z.ZodType<ModelSummary> = z.looseObject({
  revision: count, elements: count, byKind: z.record(z.string(), count), levels: z.array(z.string()), connections: count,
});
const stampSchema: z.ZodType<FileStamp> = z.looseObject({ ino: z.string(), size: z.string(), mtimeNs: z.string(), ctimeNs: z.string() });
/** A summary, and the file it was made from. */
export interface SummaryOfFile {
  readonly stamp: FileStamp;
  readonly summary: ModelSummary;
}
export const summaryOfFileSchema: z.ZodType<SummaryOfFile> = z.looseObject({ stamp: stampSchema, summary: summarySchema });
const recordSchema = z.looseObject({ version: z.literal(RECORD_VERSION), stamp: stampSchema, summary: summarySchema });

/** A record waits this long for the next save, so a run of edits writes one. */
const WRITE_AFTER_MS = 2_000;

/**
 * One small record per model, in a folder of its own beside the model files. It only saves reading them: a record that is
 * missing, damaged, of another version or about another file counts for nothing, and says so. It never reads as an empty model.
 */
export class ModelRecords {
  private readonly due = new Map<string, { readonly timer: NodeJS.Timeout; readonly stamp: FileStamp; readonly model: Summarized }>();
  private readonly writing = new Map<string, Promise<void>>();

  constructor(private readonly dir: string, private readonly writeAfterMs = WRITE_AFTER_MS) {}

  private file(modelId: string): string {
    return path.join(this.dir, `${modelId}.json`);
  }

  /** The summary made from exactly this file, or null. */
  async read(modelId: string, stamp: FileStamp): Promise<ModelSummary | null> {
    let text: string;
    try {
      text = await readFile(this.file(modelId), "utf8");
    } catch (err) {
      if (!(typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT")) console.warn("[mutinybim-web] a model's record couldn't be read; it is made again", { modelId, err });
      return null;
    }
    let value: unknown;
    try { value = JSON.parse(text); } catch { value = null; }
    const record = recordSchema.safeParse(value);
    if (!record.success) {
      console.warn("[mutinybim-web] a model's record is damaged or from another version; it is made again", { modelId });
      return null;
    }
    return sameStamp(record.data.stamp, stamp) ? record.data.summary : null;
  }

  /** Soon after a save. Only the newest one counts, and its summary is worked out only then. */
  later(modelId: string, stamp: FileStamp, model: Summarized): void {
    clearTimeout(this.due.get(modelId)?.timer);
    this.due.set(modelId, { stamp, model, timer: setTimeout(() => this.writeDue(modelId), this.writeAfterMs).unref() });
  }

  private writeDue(modelId: string): void {
    const due = this.due.get(modelId);
    if (due) void this.write(modelId, { stamp: due.stamp, summary: summarize(due.model) });
  }

  /** Forgets one that waits: it holds the whole model. */
  private drop(modelId: string): void {
    clearTimeout(this.due.get(modelId)?.timer);
    this.due.delete(modelId);
  }

  /** Never rejects: without its record a model is only read again. */
  write(modelId: string, { stamp, summary }: SummaryOfFile): Promise<void> {
    this.drop(modelId);
    const earlier = this.writing.get(modelId) ?? Promise.resolve();
    const writing = earlier.then(async () => {
      const target = this.file(modelId);
      const temp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      try {
        await mkdir(this.dir, { recursive: true });
        await writeFile(temp, JSON.stringify({ version: RECORD_VERSION, stamp, summary }));
        await rename(temp, target);
      } catch (err) {
        console.warn("[mutinybim-web] a model's record couldn't be written; the model is read again when a list needs it", { modelId, err });
        await rm(temp, { force: true }).catch(() => {});
      }
    }).finally(() => { if (this.writing.get(modelId) === writing) this.writing.delete(modelId); });
    this.writing.set(modelId, writing);
    return writing;
  }

  async remove(modelId: string): Promise<void> {
    this.drop(modelId);
    await this.writing.get(modelId);
    await rm(this.file(modelId), { force: true });
  }

  /** Writes what is waiting now. */
  async flush(): Promise<void> {
    for (const modelId of [...this.due.keys()]) this.writeDue(modelId);
    await Promise.all(this.writing.values());
  }
}
