// SPDX-License-Identifier: Apache-2.0
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { savedImageApart, type ModelPictureKind, type SavedModelFile } from "@permitzip/bim-mcp";

/**
 * One small picture of each model, for pages that show which building a model
 * is. It is made from Main and kept as one PNG per model, beside the models
 * and apart from their Files: nobody's storage is charged for it, and deleting
 * the folder only means the pictures are drawn again.
 *
 * Drawing never holds up a save or the server. A model is drawn once its edits
 * pause, one model at a time, by the process that draws an assistant's
 * pictures, which reads the saved model itself. A model without a picture, or
 * with an old one, is drawn when somebody asks for it.
 */

/** Which drawing stands for a model: the first of these with something in it, or a blank sheet. */
export const PICTURE_CHOICES: readonly ModelPictureKind[] = ["three_d", "floor_plan", "sheet"];
/** The longer side. A sheet on My models is about 300 px wide, twice that on a sharp screen. */
const PICTURE_PX = 640;

const TIMES = {
  /** Edits have paused when none was saved for this long. */
  quietMs: 60_000,
  /** Someone who never pauses still gets a new picture this often. */
  longestMs: 10 * 60_000,
  /** A model whose drawing failed or ran out of time is left alone this long. */
  restMs: 10 * 60_000,
};

export interface ModelPicture {
  readonly png: Buffer;
  readonly etag: string;
}

export type DrawModelPicture = (saved: SavedModelFile, signal: AbortSignal) => Promise<Uint8Array>;

const drawApart: DrawModelPicture = async (saved, signal) =>
  (await savedImageApart(saved, { kind: "model", choices: PICTURE_CHOICES, maxPx: PICTURE_PX }, { signal })).image.png;

export class ModelPictures {
  private readonly times: typeof TIMES;
  /** Models to draw: since when, and at what time. An edit moves the time on, up to `longestMs`. */
  private readonly due = new Map<string, { readonly since: number; readonly at: number }>();
  private readonly restUntil = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private current: { readonly modelId: string; readonly stop: AbortController; readonly ended: Promise<void> } | null = null;
  private closed = false;

  constructor(
    private readonly dir: string,
    private readonly saved: (modelId: string) => SavedModelFile,
    private readonly draw: DrawModelPicture = drawApart,
    times: Partial<typeof TIMES> = {},
  ) {
    this.times = { ...TIMES, ...times };
  }

  private file(modelId: string): string {
    return path.join(this.dir, `${modelId}.png`);
  }

  /** A model was made or saved. Returns at once. */
  changed(modelId: string): void {
    const now = Date.now();
    const since = this.due.get(modelId)?.since ?? now;
    this.due.set(modelId, { since, at: Math.min(now + this.times.quietMs, since + this.times.longestMs) });
    this.next();
  }

  /**
   * The picture kept for a model, or null when it has none yet. One that is
   * missing or no newer than the model's last save is drawn for the next time.
   * The caller has checked that the reader may open the model.
   */
  async read(modelId: string): Promise<ModelPicture | null> {
    const file = this.file(modelId);
    const [png, info, saved] = await Promise.all([
      readFile(file).catch(noneIfMissing), stat(file).catch(noneIfMissing), stat(this.saved(modelId).file).catch(noneIfMissing),
    ]);
    // A model being edited is drawn when its edits pause, unless it has nothing to show meanwhile.
    // `ctime`, not `mtime`: a save is written beside the old one and only then takes its place.
    const due = this.due.get(modelId);
    // At equal timestamps the drawing may have started just before the save.
    const wanted = !info || (!due && saved !== null && info.mtimeMs <= saved.ctimeMs);
    if (wanted && this.current?.modelId !== modelId) {
      const now = Date.now();
      // Asking again never costs a model its place among the others.
      this.due.set(modelId, { since: due?.since ?? now, at: Math.min(due?.at ?? now, now) });
      this.next();
    }
    return png && { png, etag: `"${createHash("sha384").update(png).digest("base64url").slice(0, 32)}"` };
  }

  /** The model was deleted: its picture goes too, and one being drawn is not kept. */
  async remove(modelId: string): Promise<void> {
    this.due.delete(modelId);
    if (this.current?.modelId === modelId) {
      this.current.stop.abort();
      await this.current.ended;
    }
    this.restUntil.delete(modelId);
    await rm(this.file(modelId), { force: true });
  }

  /** Stops drawing. What was left is drawn when somebody next asks for it. */
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    this.current?.stop.abort();
    await this.current?.ended;
  }

  /**
   * Draws the model that has been due longest, or waits until one is. One at a
   * time: an assistant's own pictures share the renderers, and people wait for those.
   */
  private next(): void {
    clearTimeout(this.timer);
    if (this.closed || this.current) return;
    let first: { readonly modelId: string; readonly at: number } | null = null;
    for (const [modelId, due] of this.due) {
      const at = Math.max(due.at, this.restUntil.get(modelId) ?? 0);
      if (!first || at < first.at) first = { modelId, at };
    }
    if (!first) return;
    const wait = first.at - Date.now();
    if (wait > 0) {
      this.timer = setTimeout(() => this.next(), wait).unref();
      return;
    }
    const { modelId } = first;
    this.due.delete(modelId);
    const stop = new AbortController();
    const ended = this.update(modelId, stop.signal)
      .then(() => { this.restUntil.delete(modelId); })
      .catch((err: unknown) => {
        if (stop.signal.aborted) return;
        this.restUntil.set(modelId, Date.now() + this.times.restMs);
        console.error("[mutinybim-web] a model's picture could not be drawn; the last one stays", { modelId, err });
      })
      .finally(() => {
        this.current = null;
        this.next();
      });
    this.current = { modelId, stop, ended };
  }

  private async update(modelId: string, signal: AbortSignal): Promise<void> {
    // The picture is dated from before its model was read, so an edit saved while it is drawn makes it old.
    const asOf = new Date();
    const png = await this.draw(this.saved(modelId), signal);
    const file = this.file(modelId);
    const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(temp, png);
      await utimes(temp, asOf, asOf);
      signal.throwIfAborted();
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }
}

function noneIfMissing(err: unknown): null {
  if (typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT") return null;
  throw err;
}
