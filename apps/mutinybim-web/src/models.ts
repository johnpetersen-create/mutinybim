/**
 * The models this app serves. Each model runs in this process behind the
 * same sync protocol the model server speaks (bim-sync's in-memory host:
 * sequencer, hub, branches and versions), opened on first use. After every
 * change the whole model is written to one file: Main and its history, every
 * branch with its own edits, and every saved version. It is read back when
 * the model is next opened, so all of it survives a restart. A model nobody
 * uses is let go once its file holds everything, and opened again when asked for
 * (open-models.ts has the limits). Lists read a small record kept beside the file
 * (model-summary.ts), never the model.
 *
 * "Saved" means "in that file". Other people see an edit at once; its author
 * is answered, and pages are told its revision is durable, only when the
 * write holding it has landed. Changes that arrive during a write share the
 * next one.
 *
 * This is the single-machine store. A deployment that outgrows it points the
 * editor at a model server with a Postgres commit store instead.
 */
import { randomBytes } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { mkdir, open, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Db } from "./db";
import { HostedMerges, type BranchChecks, type MergeRecords } from "./hosted-merges";
import { ModelFileBytes, writeParts } from "./model-file-bytes";
import { largeModelFile, type LargeModelFile } from "./model-file-size";
import { FILE_FORMAT, isModelFile, isModelState, readModelFile, type ModelFile } from "./model-file-read";
import { fileStamp, ModelRecords, sameStamp, summarize, type ModelSummary, type SummaryOfFile } from "./model-summary";
import { inMiB, ModelsBusy, OPEN_MODEL_LIMITS, type OpenModelLimits } from "./open-models";
import { adoptStarterTemplate } from "./starter-template";
import { findSavedVersion, readSavedVersionSummary, type SavedVersionSummary } from "./saved-version-summary";
import { SummaryReader } from "./summary-reader";
import { canonicalJson, DEFAULT_SETTINGS, executeCommand, ForkHistoryError, forkState, parseBranchModelId, type ModelState, type SavedVersion } from "@permitzip/bim-kernel";
import type { PortableExportBranchTarget, PortableExportTargets, PortableRevisionReadOutcome } from "./portable-package";
import { lineageChain, lineageModelId, lineageRole, mergeTarget, type Lineage } from "@permitzip/bim-kernel/lineages";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import { copyOfShowcase, prepareShowcaseCopies, SHOWCASE_OUTLINE, starterOutlineOf, type StarterOutline } from "@permitzip/bim-first-party/seed";
import type { SavedModelFile } from "@permitzip/bim-mcp";
import { InMemoryBranchHost, type FileBringer, type InMemoryHostSnapshot, type PrincipalLineage, type SyncHub } from "@permitzip/bim-sync";
import type { ImportLandDeps } from "@permitzip/bim-sync/import-land";
import { lineageRights, rightsOn, type LineageGrantRecord } from "@permitzip/bim-sync/lineages";

/** A model with one level, the same start the tool server gives a new model. */
export function blankModel(modelId: string): ModelState {
  const empty: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = executeCommand(empty, { type: "create_level", levelId: "level-1", name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(`[mutinybim-web] the blank model couldn't be made: ${made.error.message}`);
  return { ...made.model, revision: 0 as ModelState["revision"] };
}

// The installed sample is the same for every new model: a detached copy of
// the Showcase, built once per process (copyOfShowcase), so a customer's live
// model can neither change the template nor share records with the next one.
const sampleModel = (modelId: string): ModelState => copyOfShowcase(modelId);

/**
 * The hosted app's two registered starters, used for both creation and discovery.
 * `outline` is what the "Start from" card shows. The sample's is the outline the
 * Showcase seed declares (checked against its real build in bim-first-party), so
 * drawing My models never builds the campus inside a request.
 */
const STARTERS = {
  blank: { label: "Blank", build: blankModel, outline: () => starterOutlineOf(blankModel("starter-preview-blank")) },
  sample: { label: "Sample building", build: sampleModel, outline: () => SHOWCASE_OUTLINE },
} as const;

export type StarterKind = keyof typeof STARTERS;
export const DEFAULT_STARTER: StarterKind = "blank";

export function isStarterKind(value: string): value is StarterKind {
  return Object.hasOwn(STARTERS, value);
}

/** A "Start from" choice naming one of the person's own templates: this, then its model id. */
export const TEMPLATE_START = "template:";

export function starterModel(modelId: string, kind: StarterKind): ModelState {
  if (!isStarterKind(kind)) throw new Error("[mutinybim-web] that model starter is not registered");
  return STARTERS[kind].build(modelId);
}

/**
 * Get the sample template ready, so the first model made from it is a copy
 * of a cached template rather than a full Showcase build that holds up every
 * other request: from `file`, where the image keeps one built ahead of time,
 * else by building it now. The server calls this before it listens. Returns
 * the time it took; a failure is logged and left to the first creation to report.
 */
export function prepareStarterTemplates(file?: string): number {
  const started = performance.now();
  try {
    if (!file || !adoptStarterTemplate(file)) prepareShowcaseCopies();
  } catch (error) {
    console.error("[mutinybim-web] the sample starter could not be prepared; the first model made from it will try again", { error });
  }
  return Math.round(performance.now() - started);
}

export interface StarterPreview extends StarterOutline {
  readonly kind: StarterKind;
  readonly label: string;
}

const starterPreviews = new Map<StarterKind, StarterPreview | null>();

/** Each starter's card, read once per process. No account, reservation or model volume is touched, and no starter is built. */
export function previewOfStarter(kind: StarterKind): StarterPreview | null {
  const cached = starterPreviews.get(kind);
  if (cached !== undefined) return cached;
  try {
    const { levels, sheets, pins } = STARTERS[kind].outline();
    const preview: StarterPreview = { kind, label: STARTERS[kind].label, levels, sheets, pins };
    starterPreviews.set(kind, preview);
    return preview;
  } catch (error) {
    console.error("[mutinybim-web] starter preview could not read its outline", { kind, error });
    starterPreviews.set(kind, null);
    return null;
  }
}

export function previewsOfStarters(): readonly StarterPreview[] {
  return (Object.keys(STARTERS) as StarterKind[]).map(previewOfStarter).filter((preview) => preview !== null);
}

/** Available in every model on this host. These are not starter-specific model pins. */
export const HOST_STARTER_ADDONS = FIRST_PARTY_ADDONS.map(({ manifest: { id, name, version } }) => ({ id, name, version }));

export type CopyShareCapability = "read" | "edit";

interface CopyShare extends LineageGrantRecord {
  readonly lineageId: string;
  readonly userId: string;
  readonly grantedBy: string;
  readonly capability: CopyShareCapability;
}

export interface PrivateCopySharing {
  readonly id: string;
  readonly name: string;
  readonly open: boolean;
  readonly shares: readonly Pick<CopyShare, "userId" | "capability">[];
}

function readCopyShares(raw: unknown): readonly CopyShare[] {
  return Array.isArray(raw) ? raw.flatMap((row: unknown) => {
    if (typeof row !== "object" || row === null || !("lineageId" in row) || !("userId" in row) || !("grantedBy" in row) || !("capability" in row)
      || typeof row.lineageId !== "string" || typeof row.userId !== "string" || typeof row.grantedBy !== "string"
      || (row.capability !== "read" && row.capability !== "edit")) return [];
    return [{ lineageId: row.lineageId, userId: row.userId, grantedBy: row.grantedBy, capability: row.capability }];
  }) : [];
}

/** Writes a model's file so that a reader has the old file or the new one, never part of one. */
export type ModelFileWriter = (target: string, data: readonly Buffer[]) => Promise<void>;

function tempPath(target: string): string {
  return `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
}

/** The stamp comes from the handle we wrote, never from a replacement at the same path. */
async function writeThenRename(
  target: string,
  data: readonly Buffer[],
  stillCurrent?: () => Promise<boolean>,
): Promise<BigIntStats | null | false> {
  const temp = tempPath(target);
  const handle = await open(temp, "wx");
  let installed = false;
  try {
    try {
      await writeParts(handle, data);
      if (stillCurrent) {
        await handle.sync();
        if (!(await stillCurrent())) return false;
      }
      await rename(temp, target);
      installed = true;
      return await handle.stat({ bigint: true }).catch(() => null);
    } finally { await handle.close(); }
  } finally {
    if (!installed) await unlink(temp).catch(() => {});
  }
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

/** A failed write is tried again after this long, doubling up to the cap. */
const RETRY_FIRST_MS = 250;
const RETRY_MAX_MS = 5_000;

/** One model's file writes, one at a time. */
class Saver {
  /** Settles when the write under way has ended, either way. */
  private writing: Promise<void> = Promise.resolve();
  /** The write that starts when that one ends. */
  private next: Promise<void> | null = null;
  private stopped: "deleted" | "stopping" | null = null;
  private wake: (() => void) | null = null;

  constructor(
    private readonly modelId: string,
    private readonly write: () => Promise<void>,
  ) {}

  /**
   * Resolves once a write that began after this call has landed, so whatever
   * was in memory at the call is in the file. Calls made while a write is out
   * share the next one. A write that fails is tried again until it lands;
   * this rejects only for a model that was deleted, or when the app is
   * stopping and the write still fails.
   */
  save(): Promise<void> {
    if (this.stopped === "deleted") return Promise.reject(new Error(`[mutinybim-web] model ${this.modelId} was deleted; it is not saved again`));
    if (this.next) return this.next;
    const next = this.writing.then(() => {
      // From here the write reads the model: a later call needs a write of its own.
      this.next = null;
      return this.untilWritten();
    });
    this.next = next;
    this.writing = next.catch(() => {});
    return next;
  }

  private async untilWritten(): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      if (this.stopped === "deleted") throw new Error(`[mutinybim-web] model ${this.modelId} was deleted; it is not saved again`);
      try {
        await this.write();
        return;
      } catch (err) {
        const again = this.stopped === null;
        console.error(`[mutinybim-web] saving a model failed; ${again ? "it stays in memory, nobody is told it is saved, and the write is tried again" : "the app is stopping, so its last changes are not on disk"}`, { modelId: this.modelId, attempt: attempt + 1, err });
        if (!again) throw err;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** attempt));
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.wake = null;
      }
    }
  }

  /** A write is waiting to start. One already under way isn't counted: `idle()` waits for both. */
  get waiting(): boolean {
    return this.next !== null;
  }

  /** `deleted`: nothing more is written. `stopping`: a write that fails is not tried again. */
  stop(why: "deleted" | "stopping"): void {
    if (this.stopped !== "deleted") this.stopped = why;
    this.wake?.();
  }

  /** Nothing is being written and nothing is waiting to be. */
  async idle(): Promise<void> {
    for (;;) {
      const waiting = this.next;
      if (waiting) await waiting.catch(() => {});
      await this.writing;
      if (!this.next) return;
    }
  }
}

/** The file the last write left, and the Main revision it holds. */
interface WrittenFile {
  readonly revision: number;
  readonly stamp: BigIntStats;
}

interface Open {
  readonly host: InMemoryBranchHost;
  readonly saver: Saver;
  copyShares: readonly CopyShare[];
  records: MergeRecords;
  readonly merges: HostedMerges | null;
  saving: Promise<void>;
  readonly bytes: ModelFileBytes;
  written: WrittenFile | null;
  /** The file as it was read or last written here. Null when a custom writer wrote it. */
  stamp: BigIntStats | null;
  /** How large the file was then. */
  fileBytes: number;
  /** Deleted: nothing more is written. */
  removed: boolean;
  /** Being settled, so that it can be let go. */
  closing: boolean;
}

/** An opened model the store keeps, and when a request last asked for it. */
interface Kept {
  readonly opening: Promise<Open>;
  /** Null while it is being opened. */
  opened: Open | null;
  usedAt: number;
  uses: number;
}

interface SavedModel {
  readonly stamp: BigIntStats;
  readonly head: ModelState;
  readonly host: InMemoryHostSnapshot | null;
  readonly copyShares: readonly CopyShare[];
  readonly records?: MergeRecords;
}

export class ModelStore {
  private readonly open = new Map<string, Kept>();
  /**
   * Models let go. A page, an assistant, a guest link, a merge or a request that still holds any part of one (its hub, its
   * sequencer) keeps all of it alive, and then the next request gets that same model back. So a model is never open twice,
   * and closing one can't race an edit: it is read from its file again only when nothing can reach it any more.
   */
  private readonly letGo = new Map<string, WeakRef<Open>>();
  /** What lists ask about models that aren't open, each with the file it was made from: here, and beside the models for after a restart. */
  private readonly summaries = new Map<string, SummaryOfFile>();
  private readonly records: ModelRecords;
  private readonly summaryReader = new SummaryReader();
  private readonly summarizing = new Map<string, Promise<SummaryOfFile>>();
  /** Files are read one at a time, large ones in a line of their own: after a restart everyone is back at once, and the text of all of them doesn't fit. */
  private readonly reading: Record<"large" | "small", Promise<void>> = { large: Promise.resolve(), small: Promise.resolve() };
  private checking: NodeJS.Timeout | undefined;
  private crowded = false;
  private collectedAt = -Infinity;
  private readonly limits: OpenModelLimits;
  private readonly removing = new Set<string>();
  private stopping = false;

  constructor(
    private readonly dir: string,
    private readonly onSaved: (modelId: string) => void = () => {},
    private readonly writeFileSafely?: ModelFileWriter,
    private readonly db?: Db,
    /** False turns voice off in every project's meetings. */
    private readonly meetingVoice = true,
    /** How the checks of a branch run. Absent: in this process. */
    private readonly checks?: BranchChecks,
    limits: Partial<OpenModelLimits> = {},
  ) {
    this.limits = { ...OPEN_MODEL_LIMITS, ...limits };
    this.records = new ModelRecords(path.join(dir, "records"));
  }

  /** Where the file of somebody placed by name comes from. Without one, nobody's does. */
  setFileBringer(bring: FileBringer): void {
    this.bringFiles = bring;
  }
  private bringFiles: FileBringer = async () => new Map();

  /** Where hosted IFC imports store validated mesh files before landing records. */
  setImportMeshFiles(meshFiles: ImportLandDeps["meshFiles"] | undefined): void {
    this.importMeshes = meshFiles;
  }
  private importMeshes: ImportLandDeps["meshFiles"] | undefined;

  private file(modelId: string): string {
    if (!/^[a-z0-9-]{8,64}$/.test(modelId)) throw new Error(`[mutinybim-web] "${modelId}" is not a model id this app made`);
    return path.join(this.dir, `${modelId}.json`);
  }

  /** Where a model's last save is, and Main in it, for a process that reads it apart from the server. */
  savedFile(modelId: string): SavedModelFile {
    return { file: this.file(modelId), inside: ["host", "main", "head"] };
  }

  /** What to tell the owner of a model whose saved file has grown large. Null while it hasn't. */
  largeFile(modelId: string): Promise<LargeModelFile | null> {
    return largeModelFile(this.savedFile(modelId));
  }

  /** Writes a new model's first snapshot. */
  async create(modelId: string, kind: StarterKind): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.file(modelId), canonicalJson(starterModel(modelId, kind)), { flag: "wx" });
  }

  /** The only way a saved model is read here. */
  private async load(modelId: string): Promise<SavedModel> {
    const askedAt = performance.now();
    const { size } = await stat(this.file(modelId));
    this.makeRoom();
    const line = size >= this.limits.largeFileBytes ? "large" : "small";
    const turn = this.reading[line].then(async () => {
      // The guess alone would refuse the largest files for good, though records that share what didn't change take far less.
      const { largestShare, readPerFileByte } = this.limits;
      if (line === "large") await this.roomToRead(Math.min(size * readPerFileByte, this.limits.heap().limit * largestShare), size, askedAt);
      return this.readSaved(modelId, line);
    });
    // Keeps the order only: what was read belongs to whoever asked for it.
    this.reading[line] = turn.then(() => undefined, () => undefined);
    return turn;
  }

  private async readSaved(modelId: string, line: "large" | "small"): Promise<SavedModel> {
    const handle = await open(this.file(modelId), "r");
    let stamp: BigIntStats, parsed: unknown;
    try {
      stamp = await handle.stat({ bigint: true });
      const fileBytes = Number(stamp.size);
      // What a large file will take isn't known before it is read, so room is looked for on the way too.
      parsed = await readModelFile(handle, line === "large" ? { between: () => this.roomToRead(0, fileBytes, performance.now()) } : {});
    } finally { await handle.close(); }
    if (isModelFile(parsed)) return { stamp, head: parsed.host.main.head, host: parsed.host, ...(parsed.mergeRecords ? { records: parsed.mergeRecords } : {}), copyShares: readCopyShares(parsed.privateCopyShares) };
    if (isModelState(parsed)) return { stamp, head: parsed, host: null, copyShares: [] };
    throw new Error(`[mutinybim-web] the saved file for model ${modelId} is not a model`);
  }

  /** Waits until this much more fits on the heap. Refuses the file rather than let the whole server run out. */
  private async roomToRead(bytes: number, fileBytes: number, askedAt: number): Promise<void> {
    let lastOne = false;
    for (;;) {
      const { used, limit } = this.limits.heap();
      const short = used + bytes - limit * this.limits.fullShare;
      if (short <= 0) return;
      const now = performance.now();
      // Any unused model can go for it, even one used moments ago. What each gives back is a guess, so every pass asks again.
      void this.releaseOldest(short, now);
      const late = now - askedAt >= this.limits.waitMs;
      const collect = !lastOne && now - this.collectedAt >= this.limits.collectEveryMs;
      const collecting = now - this.collectedAt < this.limits.collectMs;
      if (this.stopping || (late && !collect && !collecting)) {
        console.warn("[mutinybim-web] a model wasn't opened: the server's memory is full of models in use", { fileMiB: inMiB(fileBytes), heapUsedMiB: inMiB(used), heapLimitMiB: inMiB(limit), open: this.open.size });
        throw new ModelsBusy();
      }
      if (collect) {
        this.collectedAt = now;
        lastOne = late;
      }
      // Models being let go need a moment for it.
      await new Promise((resolve) => setTimeout(resolve, this.limits.recheckMs));
      // They still count until they are collected, which V8 leaves for late.
      if (collect) this.limits.collect();
    }
  }

  private async persist(modelId: string, opened: Open, copyShares = opened.copyShares, recordActivity = true, requiredRevision?: number, nextRecords?: MergeRecords): Promise<boolean> {
    this.keepAgain(modelId, opened);
    const main = opened.host.main.sequencer;
    // A merge may decide while a snapshot reads several copies. If so,
    // recapture the copies together with the receipt and the registry state.
    let records, host;
    do {
      records = opened.records;
      host = await opened.host.snapshot();
    } while (records !== opened.records);
    records = nextRecords ?? records;
    const revision = host.main.head.revision;
    if (requiredRevision !== undefined && revision !== requiredRevision) return false;
    const target = this.file(modelId);
    const body = await opened.bytes.encode(FILE_FORMAT, host, {
      ...(records.reviews.length || records.protection ? { mergeRecords: records } : {}),
      ...(copyShares.length > 0 ? { privateCopyShares: copyShares } : {}) } satisfies Omit<ModelFile, "format" | "host">);
    opened.written = null;
    opened.stamp = null;
    opened.fileBytes = body.reduce((sum, part) => sum + part.length, 0);
    if (requiredRevision === undefined && this.writeFileSafely) {
      // A custom writer does not provide a handle to prove which file it wrote.
      await this.writeFileSafely(target, body);
    } else {
      const stamp = await writeThenRename(target, body, requiredRevision === undefined ? undefined :
        async () => (await main.head()).revision === requiredRevision);
      if (stamp === false) return false;
      if (requiredRevision !== undefined && (!stamp || !sameFile(stamp, await stat(target, { bigint: true })))) return false;
      if (stamp) opened.written = { revision, stamp };
      opened.stamp = stamp;
      if (stamp) this.records.later(modelId, fileStamp(stamp), host.main.head);
    }
    if (recordActivity) this.onSaved(modelId);
    return requiredRevision === undefined || (await main.head()).revision === requiredRevision;
  }

  /** All file writes for this model share one queue. A concurrent confirmation cannot replace a newer snapshot with old bytes. */
  private queueSave(modelId: string, opened: Open, requiredRevision?: number): Promise<boolean> {
    const pending = opened.saving.then(() => this.persist(modelId, opened, opened.copyShares, true, requiredRevision));
    opened.saving = pending.then(() => undefined, () => undefined);
    return pending;
  }

  /** Prove this exact Main revision reached the saved model file, or give no receipt. */
  async confirmSavedRevision(modelId: string, revision: number): Promise<boolean> {
    const opened = await this.served(modelId);
    // Drain the sequencer BEFORE entering the shared disk write queue so Saver's pending write can finish without deadlock.
    await opened.host.main.sequencer.settled();
    // Removal waits for the queue, but this request has not joined it yet.
    // Do not recreate the archived file or overwrite a replacement model.
    if (opened.removed) return false;
    const pending = opened.saving.then(async () => await this.syncWritten(modelId, opened, revision) ||
      this.persist(modelId, opened, opened.copyShares, true, revision));
    opened.saving = pending.then(() => undefined, () => undefined);
    return pending;
  }

  /**
   * The edit's own save usually wrote this revision a moment ago. Then the file only needs to reach the disk itself,
   * not to be written a second time. False when the file is not the one that write left, or either revision moved on.
   */
  private async syncWritten(modelId: string, opened: Open, revision: number): Promise<boolean> {
    const { written, host } = opened;
    const main = host.main.sequencer;
    if (written?.revision !== revision || (await main.head()).revision !== revision) return false;
    let handle;
    try {
      const target = this.file(modelId);
      handle = await open(target, "r+");
      if (!sameFile(written.stamp, await handle.stat({ bigint: true }))) return false;
      await handle.sync();
      // Syncing an unlinked file does not make a new file at this path durable.
      if (!sameFile(written.stamp, await stat(target, { bigint: true }))) return false;
    } catch {
      // Not readable as the file we wrote: write it again, which reports what is wrong.
      return false;
    } finally { await handle?.close(); }
    return (await main.head()).revision === revision;
  }

  private async openModel(modelId: string): Promise<Open> {
    const saved = await this.load(modelId);
    const started: { opened: Open | null } = { opened: null };
    const saver = new Saver(modelId, async () => {
      // Share the same per-model write queue as confirmSavedRevision and copy-share updates so no two writes race on disk.
      if (started.opened) await this.queueSave(modelId, started.opened);
    });
    const merges = this.db ? new HostedMerges(this.db, this, modelId, () => opened.records, async records => {
      const writing = opened.saving.then(async () => {
        if (opened.removed) throw new Error("This model is no longer available.");
        await this.persist(modelId, opened, opened.copyShares, true, undefined, records);
        opened.records = records;
      });
      opened.saving = writing.then(() => {}, () => {});
      return writing;
    }, records => { opened.records = records; }, this.checks) : null;
    // An edit is durable, and its author answered, once the write that holds it has landed (#519).
    const host = await InMemoryBranchHost.start(saved.head, { meetingVoice: this.meetingVoice }, merges?.bind ?? null, {
      pullRules: () => opened.records.protection,
      ...(merges ? { reopenReview: merges.reopenReview } : {}),
      bringFiles: (...args) => this.bringFiles(...args),
    }, saved.host ?? undefined, { save: () => saver.save() });
    const opened: Open = { host, saver, merges, records: saved.records ?? { sequence: 0, reviews: [] }, copyShares: saved.copyShares, saving: Promise.resolve(), bytes: new ModelFileBytes(), written: null, stamp: saved.stamp, fileBytes: Number(saved.stamp.size), removed: false, closing: false };
    started.opened = opened;
    if (this.stopping) saver.stop("stopping");
    return opened;
  }

  async mergesFor(modelId: string): Promise<HostedMerges | null> {
    return (await this.served(modelId)).merges;
  }

  private served(modelId: string): Promise<Open> {
    if (this.removing.has(modelId)) return Promise.reject(new Error("This model is no longer available."));
    const kept = this.open.get(modelId) ?? this.reopen(modelId);
    kept.usedAt = performance.now();
    kept.uses += 1;
    return kept.opening;
  }

  private reopen(modelId: string): Kept {
    const alive = this.stillAlive(modelId);
    const kept = this.keep(modelId, alive ? Promise.resolve(alive) : this.openModel(modelId));
    kept.opening.catch((err: unknown) => {
      if (!(err instanceof ModelsBusy)) console.error("[mutinybim-web] a model couldn't be opened", { modelId, err });
      if (this.open.get(modelId) === kept) this.open.delete(modelId);
    });
    return kept;
  }

  private keep(modelId: string, opening: Promise<Open>): Kept {
    const kept: Kept = { opening, opened: null, usedAt: performance.now(), uses: 0 };
    opening.then((opened) => { kept.opened = opened; }, () => {});
    this.open.set(modelId, kept);
    this.letGo.delete(modelId);
    if (!this.stopping) this.checking ??= setInterval(() => this.check(), this.limits.checkMs).unref();
    return kept;
  }

  /** A model that was let go, while something still holds it. */
  private stillAlive(modelId: string): Open | undefined {
    const alive = this.letGo.get(modelId)?.deref();
    if (!alive) this.letGo.delete(modelId);
    return alive;
  }

  /** Someone still holding a model that was let go changed it: it is open like any other. */
  private keepAgain(modelId: string, opened: Open): void {
    if (!opened.removed && !this.open.has(modelId) && this.stillAlive(modelId) === opened) this.keep(modelId, Promise.resolve(opened));
  }

  /** Every model here that can still change: the open ones, and those let go that something still holds. */
  private *live(): Generator<[string, Promise<Open>]> {
    for (const [modelId, { opening }] of this.open) yield [modelId, opening];
    for (const modelId of [...this.letGo.keys()]) {
      const alive = this.stillAlive(modelId);
      if (alive) yield [modelId, Promise.resolve(alive)];
    }
  }

  private check(): void {
    this.makeRoom();
    const before = performance.now() - this.limits.idleMs;
    for (const [modelId, kept] of this.open) if (kept.usedAt <= before) void this.release(modelId, kept, "idle");
    if (this.open.size > 0) return;
    clearInterval(this.checking);
    this.checking = undefined;
  }

  /**
   * Too much of the heap is in use: models nobody uses go now, the one used longest ago first, until that should be enough.
   * One used moments ago stays, because what is in use includes what V8 hasn't collected yet, and an assistant leaves the
   * model between its calls. It goes too when the heap is nearly full.
   */
  private makeRoom(): void {
    const { used, limit } = this.limits.heap();
    const over = used - limit * this.limits.heapShare;
    const already = this.crowded;
    this.crowded = over > 0;
    if (over <= 0) return;
    if (!already) {
      console.warn("[mutinybim-web] the server's memory is filling up; models nobody uses are let go", {
        heapUsedMiB: inMiB(used), heapLimitMiB: inMiB(limit), open: this.open.size,
        // Let go earlier, and not collected yet or still held by something.
        letGoInMemory: [...this.letGo.keys()].filter((modelId) => this.stillAlive(modelId)).length,
      });
    }
    const graceMs = used > limit * this.limits.fullShare ? 0 : this.limits.graceMs;
    void this.releaseOldest(over, performance.now() - graceMs);
  }

  /** Lets go of unused models last used before a moment, the one used longest ago first, until about this many bytes should come free. */
  private async releaseOldest(bytes: number, usedBefore: number): Promise<void> {
    let freed = 0;
    for (const [modelId, kept] of [...this.open].sort(([, a], [, b]) => a.usedAt - b.usedAt)) {
      if (freed >= bytes || kept.usedAt > usedBefore) return;
      // One still being opened may be waiting for this room, and one whose save is waiting, or that is asked for meanwhile, is in use.
      const { uses, opened } = kept;
      if (!opened || opened.saver.waiting || await opened.host.connections() > 0 || kept.uses !== uses) continue;
      freed += opened.fileBytes * this.limits.keptPerFileByte;
      void this.release(modelId, kept, "memory");
    }
  }

  /** Stops keeping a model that nobody is on, once its file holds everything. If that can't be shown, it stays open. */
  private async release(modelId: string, kept: Kept, why: "idle" | "memory"): Promise<void> {
    const { opened } = kept;
    if (!opened || opened.closing) return;
    opened.closing = true;
    try {
      const { uses } = kept;
      if (await opened.host.connections() > 0) {
        kept.usedAt = performance.now();
        return;
      }
      await opened.host.drain();
      await opened.saver.idle();
      await opened.saving;
      const head = await opened.host.main.sequencer.head();
      // Nothing is waited for from here on.
      if (this.stopping || opened.removed || kept.uses !== uses || opened.saver.waiting || this.open.get(modelId) !== kept) return;
      if (opened.stamp) {
        const made = { stamp: fileStamp(opened.stamp), summary: summarize(head) };
        this.summaries.set(modelId, made);
        void this.records.write(modelId, made);
      }
      this.open.delete(modelId);
      this.letGo.set(modelId, new WeakRef(opened));
      opened.bytes.release();
      console.log("[mutinybim-web] let go of a model nobody uses", { why, fileMiB: inMiB(opened.fileBytes), open: this.open.size, heapUsedMiB: inMiB(this.limits.heap().used) });
    } catch (err) {
      kept.usedAt = performance.now();
      console.error("[mutinybim-web] a model nobody uses stays open: its last changes couldn't be shown to be saved", { modelId, err });
    } finally { opened.closing = false; }
  }

  /** One lineage index per request, even for a list containing many proposals.
   * Call only for accounts whose project edit access was just verified. */
  async mergeScopes(baseModelId: string) {
    const opened = await this.served(baseModelId);
    const rows = new Map((await opened.host.registry.rows(baseModelId)).map(row => [row.lineage.id, row]));
    const merged = (lineage: Lineage) => opened.host.registry.stateOf(lineageModelId(baseModelId, lineage)) === "merged";
    const chainOf = (id: string) => {
      const links = lineageChain(key => rows.get(key)?.lineage, id);
      const chain = links.map(({ lineage }) => {
        const row = rows.get(lineage.id);
        if (!row) throw new Error(`Copy ${lineage.id} is missing from this model's own list of copies.`);
        return row;
      });
      return { links, chain };
    };
    return (branchId: string, userId: string, requestedTargetId?: string | null) => {
      if (!rows.has(branchId)) return null;
      const { links, chain } = chainOf(branchId);
      const rights = lineageRights({ userId, model: { read: true, edit: true }, chain, grants: opened.copyShares });
      const source = chain[0]?.lineage;
      const parent = chain[1]?.lineage;
      const ancestors = chain.slice(1).map(row => row.lineage);
      // An open branch whose parent already merged goes where the parent went (re-parent on merge).
      const target = (source?.state === "open" ? mergeTarget(links, merged)?.lineage : parent) ?? parent;
      if (typeof requestedTargetId === "string" && !ancestors.some(l => l.id === requestedTargetId)) {
        const targetRow = rows.get(requestedTargetId);
        if (!source || !targetRow || targetRow.lineage.parent === null || targetRow.lineage.id === source.id) {
          return { source, parent, target, ancestors, rights, targetRights: rights, siblingTarget: undefined, sameParent: false };
        }
        const { chain: targetChain } = chainOf(requestedTargetId);
        const targetRights = lineageRights({ userId, model: { read: true, edit: true }, chain: targetChain, grants: opened.copyShares });
        const sameParent = !!source.parent && source.parent.lineageId === targetRow.lineage.parent.lineageId;
        return { source, parent, target, ancestors, rights, targetRights, siblingTarget: targetRow.lineage, sameParent };
      }
      return { source, parent, target, ancestors, rights, targetRights: rights, siblingTarget: undefined, sameParent: true };
    };
  }

  /** Existing project grants reach the root; the shared lineage rules decide each copy. */
  async copyAdmission(baseModelId: string, modelId: string, personId: string, canEditRoot: boolean): Promise<{ readonly lineage: PrincipalLineage; readonly canWrite: boolean; readonly role: string; readonly name: string; readonly state: Lineage["state"]; readonly openProposalLine?: boolean; readonly openProposalWithMergedAncestor?: boolean } | null> {
    const opened = await this.served(baseModelId);
    const chain = await opened.host.chainOf(modelId);
    const here = chain?.[0];
    if (!chain || !here) return null;
    const rightsOf: PrincipalLineage["rightsOf"] = (on) => lineageRights({
      userId: personId, model: { read: true, edit: canEditRoot }, chain: on, grants: opened.copyShares,
    });
    const rights = rightsOf(chain);
    const mine = rightsOn(rights, here.lineage.id);
    const branch = parseBranchModelId(modelId);
    const root = chain[chain.length - 1]?.lineage;
    // Lineage calls both a merge and a manual closure "closed". Only the registry
    // can confirm a merge, and only a proposal above the open target may have merged.
    const proposalLine = (allowMergedAncestors: boolean) =>
      branch?.baseModelId === baseModelId && branch.branchId === here.lineage.id &&
      chain.length >= 2 && root?.parent === null && root.state === "open" &&
      chain.slice(0, -1).every(({ lineage }, i) => lineage.role === "proposal" &&
        lineage.parent?.lineageId === chain[i + 1]?.lineage.id &&
        (lineage.state === "open" || (allowMergedAncestors && i > 0 && lineage.state === "closed" &&
          opened.host.registry.stateOf(lineageModelId(baseModelId, lineage)) === "merged")));
    // Linked models and merge approvals still require every proposal to be open.
    const openProposalLine = proposalLine(false);
    const openProposalWithMergedAncestor = !openProposalLine && proposalLine(true);
    return mine.has("read") ? {
      ...(openProposalLine ? { openProposalLine } : {}),
      ...(openProposalWithMergedAncestor ? { openProposalWithMergedAncestor } : {}),
      lineage: { lineageId: here.lineage.id, personId, rights, rightsOf }, canWrite: mine.has("edit"),
      role: here.lineage.role, name: here.lineage.name, state: here.lineage.state,
    } : null;
  }

  /** Copy access settings are visible only to each private working copy's creator. */
  async copySharing(baseModelId: string, creatorId: string): Promise<readonly PrivateCopySharing[]> {
    const opened = await this.served(baseModelId);
    return (await opened.host.registry.rows(baseModelId))
      .filter(({ lineage }) => lineage.parent !== null && lineage.role === "private_option" && lineage.createdBy.kind === "person" && lineage.createdBy.subject === creatorId)
      .map(({ lineage }) => ({
        id: lineage.id, name: lineage.name, open: lineage.state === "open",
        shares: opened.copyShares.filter((row) => row.lineageId === lineage.id && row.grantedBy === creatorId)
          .map(({ userId, capability }) => ({ userId, capability })),
      }));
  }

  /** Only the creator may name another person. This never changes the model's own grants. */
  async changeCopyShare(baseModelId: string, input: { readonly copyId: string; readonly creatorId: string; readonly userId: string; readonly capability: CopyShareCapability | null }): Promise<boolean> {
    const opened = await this.served(baseModelId);
    const saved = opened.saving.then(async () => {
      const owned = (await this.copySharing(baseModelId, input.creatorId)).find((copy) => copy.id === input.copyId);
      if (!owned || input.userId === input.creatorId || (input.capability !== null && !owned.open)) return false;
      const previous = opened.copyShares.find((r) => r.lineageId === input.copyId && r.userId === input.userId);
      if ((previous?.capability ?? null) === input.capability) return true;
      const next = opened.copyShares.filter((r) => !(r.lineageId === input.copyId && r.userId === input.userId));
      if (input.capability !== null) next.push({
        lineageId: input.copyId, userId: input.userId, grantedBy: input.creatorId, capability: input.capability,
      });
      // A setting is visible to the authorizer only after its snapshot was saved.
      await this.persist(baseModelId, opened, next);
      opened.copyShares = next;
      return true;
    });
    opened.saving = saved.then(() => undefined, () => undefined);
    return saved;
  }

  /** Files currently publish to all readers of Main. A named-only copy or its descendants cannot use that destination. */
  async filesCanPublishFrom(modelId: string, legacy = false): Promise<boolean> {
    const branch = parseBranchModelId(modelId);
    if (!branch) return !modelId.includes("~");
    const { host } = await this.served(branch.baseModelId);
    const chain = await host.chainOf(modelId);
    // Older printing indexed every branch on the base, even after its
    // metadata was deleted. Retain those existing files, not new writes.
    return chain === null ? legacy : chain.every(({ lineage }) => lineage.parent === null || lineageRole(lineage.role)?.read === "parent_readers");
  }

  /** The hub for Main or one of its branches (`<model>~<branch>`); null for a branch this process doesn't have. */
  async hubFor(baseModelId: string, requested: string | null): Promise<SyncHub | null> {
    const opened = await this.served(baseModelId);
    if (requested === null || requested === baseModelId) return opened.host.main.hub;
    const branch = await opened.host.open(requested);
    if (branch) return branch.hub;
    return parseBranchModelId(requested) ? null : opened.host.main.hub;
  }

  /** The hub people may be on now. Null when this model or branch isn't open here, and nothing is opened for it. */
  async openHub(modelId: string): Promise<SyncHub | null> {
    const baseModelId = parseBranchModelId(modelId)?.baseModelId ?? modelId;
    const opened = await this.open.get(baseModelId)?.opening ?? this.stillAlive(baseModelId);
    return (await opened?.host.ifOpen(modelId))?.hub ?? null;
  }

  /** The branch may release only an exact revision present in the hosted saved snapshot. */
  async keepExactCopyRevision(baseModelId: string, modelId: string, revision: number): Promise<boolean> {
    const opened = await this.served(baseModelId);
    const saved = opened.saving.then(async () => {
      const copy = await opened.host.open(modelId);
      if (!copy || (await copy.sequencer.head()).revision !== revision) return false;
      // Saving the current state for a read-only export is not a model edit.
      await this.persist(baseModelId, opened, opened.copyShares, false);
      return (await copy.sequencer.head()).revision === revision;
    });
    opened.saving = saved.then(() => undefined, () => undefined);
    return saved;
  }

  /** #1401: Main's or one branch's changes since `revision`; null when that branch doesn't exist. */
  async changesSinceOn(baseModelId: string, modelId: string, revision: number) {
    const served = await (await this.host(baseModelId)).open(modelId);
    return served ? served.store.changesSince(revision) : null;
  }

  /** Saved versions on Main or one of its branches/copies, for checking a person's private review marker names one of them. */
  async savedVersions(modelId: string): Promise<readonly SavedVersion[]> {
    const branch = parseBranchModelId(modelId);
    if (modelId.includes("~") && !branch) return [];
    const baseModelId = branch?.baseModelId ?? modelId;
    return (await this.host(baseModelId)).registry.versions(modelId);
  }

  /** #2390: one saved version of Main, rebuilt and summarized within the page's limits. Null: Main has no such saved version. */
  async savedVersionSummary(modelId: string, versionId: string, revision: number): Promise<SavedVersionSummary | null> {
    const host = await this.host(modelId);
    const version = findSavedVersion(await host.registry.versions(modelId), modelId, versionId, revision);
    if (!version) return null;
    const head = await host.main.sequencer.head();
    return { version, summary: await readSavedVersionSummary(head, version, (from) => host.main.sequencer.changesSince(from)) };
  }

  /** Main, its branches and saved versions for one model, opened if it isn't already. */
  async host(modelId: string): Promise<InMemoryBranchHost> {
    return (await this.served(modelId)).host;
  }

  /**
   * Selectable saved targets for portable native export (#1000): Main's saved head,
   * Main's saved versions, and every branch the calling owner is admitted to read.
   */
  async exportTargets(baseModelId: string, personId: string): Promise<PortableExportTargets> {
    const host = await this.host(baseModelId);
    const [mainHead, savedVersions, refs] = await Promise.all([
      host.main.sequencer.head(),
      host.registry.versions(baseModelId),
      host.registry.list(baseModelId),
    ]);
    const branches: PortableExportBranchTarget[] = [];
    for (const ref of refs) {
      const admitted = await this.copyAdmission(baseModelId, ref.modelId, personId, true);
      if (!admitted) continue;
      const served = await host.open(ref.modelId);
      if (!served) continue;
      const head = await served.sequencer.head();
      branches.push({
        branchId: ref.branchId,
        modelId: ref.modelId,
        name: ref.name,
        state: ref.state,
        headRevision: head.revision,
        baseRevision: ref.baseRevision,
        parentBranchId: ref.parentBranchId ?? null,
      });
    }
    return { mainRevision: mainHead.revision, savedVersions, branches };
  }

  /**
   * Reads an exact saved Main or branch revision for portable native export (#1000).
   * Rebuilds earlier revisions via `forkState` without mutating the source model.
   */
  async readRevision(baseModelId: string, branchId: string | null, revision: number | null, personId: string): Promise<PortableRevisionReadOutcome> {
    const host = await this.host(baseModelId);
    if (branchId === null) {
      const head = await host.main.sequencer.head();
      const wanted = revision ?? head.revision;
      if (!Number.isSafeInteger(wanted) || wanted < 0 || wanted > head.revision) return "revision_unavailable";
      if (wanted === head.revision) return { scope: "main", revision: head.revision, model: head };
      try {
        const changes = await host.main.store.changesSince(wanted);
        const past = forkState(head, wanted, changes);
        return past.revision === wanted ? { scope: "main", revision: past.revision, model: past } : "history_unavailable";
      } catch (err) {
        if (err instanceof ForkHistoryError) return "history_unavailable";
        throw err;
      }
    }
    const ref = (await host.registry.list(baseModelId)).find((row) => row.branchId === branchId);
    if (!ref) return "not_found";
    const admitted = await this.copyAdmission(baseModelId, ref.modelId, personId, true);
    if (!admitted) return "not_found";
    const served = await host.open(ref.modelId);
    if (!served) return "not_found";
    const head = await served.sequencer.head();
    const wanted = revision ?? head.revision;
    if (!Number.isSafeInteger(wanted) || wanted < ref.baseRevision || wanted > head.revision) return "revision_unavailable";
    if (wanted === head.revision) return { scope: "branch", branchName: ref.name, revision: head.revision, model: head };
    try {
      const changes = await served.store.changesSince(wanted);
      const past = forkState(head, wanted, changes);
      return past.revision === wanted ? { scope: "branch", branchName: ref.name, revision: past.revision, model: past } : "history_unavailable";
    } catch (err) {
      if (err instanceof ForkHistoryError) return "history_unavailable";
      throw err;
    }
  }

  /**
   * Branch creation, close, sequencer and mesh-file storage hooks for `landImportOnBranch`.
   * When `setImportMeshFiles` has been wired with the model content store, eligible generic
   * IFC mesh objects convert and store their validated mesh files before any records land.
   */
  importLandDeps(baseModelId: string): ImportLandDeps {
    return {
      createBranch: async (input) => (await this.host(baseModelId)).registry.create({ baseModelId, ...input }),
      closeBranch: async (branchModelId) => { await (await this.host(baseModelId)).registry.close(branchModelId); },
      openBranch: async (branchModelId) => {
        const opened = await (await this.host(baseModelId)).open(branchModelId);
        if (!opened) throw new Error(`[mutinybim-web] branch ${branchModelId} didn't open`);
        return opened.sequencer;
      },
      ...(this.importMeshes ? { meshFiles: this.importMeshes } : {}),
    };
  }

  async head(modelId: string): Promise<ModelState> {
    return (await this.served(modelId)).host.main.sequencer.head();
  }

  /**
   * What Main holds now, for a list or a card. A model that isn't open isn't opened for it: its record says, while its file
   * is the one the record was made from, and else a thread of its own reads the file and makes the record.
   */
  async summaryOf(modelId: string): Promise<ModelSummary> {
    const isClosed = () => !this.open.has(modelId) && !this.removing.has(modelId);
    for (let attempt = 0; attempt < 3 && isClosed(); attempt++) {
      const file = this.file(modelId);
      const now = await stat(file, { bigint: true }).then(fileStamp, () => null);
      if (!now || !isClosed()) break;
      const known = this.summaries.get(modelId);
      if (known && sameStamp(known.stamp, now)) return known.summary;

      const recorded = await this.records.read(modelId, now);
      const made = recorded ? { stamp: now, summary: recorded } : await this.readSummary(modelId);
      if (!made || !isClosed()) break;
      // A replacement may have landed during either read, including a worker shared with an earlier list.
      // A completed removal leaves no file to stat and must never recreate a record.
      const current = fileStamp(await stat(file, { bigint: true }));
      if (!isClosed()) break;
      if (!sameStamp(current, made.stamp)) continue;
      this.summaries.set(modelId, made);
      if (!recorded) void this.records.write(modelId, made);
      return made.summary;
    }
    return summarize(await this.head(modelId));
  }

  /** Null when the file can't be read apart: opening the model then says what is wrong with it. */
  private async readSummary(modelId: string): Promise<SummaryOfFile | null> {
    const reading = this.summarizing.get(modelId) ?? this.summaryReader.read(this.file(modelId)).finally(() => this.summarizing.delete(modelId));
    this.summarizing.set(modelId, reading);
    try {
      return await reading;
    } catch (err) {
      console.warn("[mutinybim-web] a model's summary couldn't be made apart; the model is opened for it", { modelId, err });
      return null;
    }
  }

  /** The revision of Main or one of its branches; null when a requested branch does not exist. */
  async revisionOf(baseModelId: string, requested: string | null): Promise<number | null> {
    if (requested === null || requested === baseModelId) return (await this.summaryOf(baseModelId)).revision;
    return (await this.headFor(baseModelId, requested))?.revision ?? null;
  }

  /** Head state for Main or one of its branches (`<model>~<branch>`); null when a requested branch does not exist. */
  async headFor(baseModelId: string, requested: string | null): Promise<ModelState | null> {
    if (requested === null || requested === baseModelId) return this.head(baseModelId);
    const opened = await this.served(baseModelId);
    const branch = await opened.host.open(requested);
    if (branch) return branch.sequencer.head();
    return parseBranchModelId(requested) ? null : opened.host.main.sequencer.head();
  }

  /** Stops serving a deleted model and sets its file aside (renamed, not erased, so a mistake can be undone by hand). */
  async remove(modelId: string): Promise<void> {
    if (this.removing.has(modelId)) throw new Error("This model is no longer available.");
    this.removing.add(modelId);
    try {
      const pending = this.open.get(modelId)?.opening ?? this.stillAlive(modelId);
      this.open.delete(modelId);
      this.letGo.delete(modelId);
      this.summaries.delete(modelId);
      if (pending) {
        const opened = await pending;
        opened.removed = true;
        // A page still connected can no longer save: its edits are refused as not saved, and the file is not written again.
        opened.saver.stop("deleted");
        await opened.saver.idle();
        await opened.saving;
        opened.bytes.release();
      }
      // A disposable record must never prevent archiving the model or mask a failure to rename it.
      try { await this.records.remove(modelId); }
      catch (err) { console.warn("[mutinybim-web] a deleted model's record couldn't be removed", { modelId, err }); }
      await rename(this.file(modelId), `${this.file(modelId)}.deleted-${Date.now()}`);
    } finally {
      this.removing.delete(modelId);
    }
  }

  /** Persist an explicit release before telling the person it was saved. */
  async saveNow(modelId: string): Promise<void> {
    const opened = await this.served(modelId);
    const writing = opened.saving.then(async () => { await this.persist(modelId, opened); });
    opened.saving = writing.catch((err: unknown) => console.error("[mutinybim-web] explicit model save failed", { modelId, err }));
    await writing;
  }

  private stopLettingGo(): void {
    this.stopping = true;
    clearInterval(this.checking);
    this.checking = undefined;
  }

  /** Wake failed writes even when the socket or request being drained is awaiting one. */
  beginShutdown(): void {
    this.stopLettingGo();
    for (const [, pending] of this.live()) {
      // A failed open already reports its error and has no active saver.
      void pending.then(({ saver }) => saver.stop("stopping"), () => {});
    }
  }

  /** Waits until every open model's changes are in its file (shutdown). A write that fails now is not tried again. */
  async flush(): Promise<void> {
    this.stopLettingGo();
    for (const [modelId, pending] of this.live()) {
      const opened = await pending.catch(() => null);
      if (!opened) continue;
      opened.saver.stop("stopping");
      await opened.host.drain().catch((err: unknown) => console.error("[mutinybim-web] a model's last edits could not be saved before stopping", { modelId, err }));
      await opened.merges?.settleUpdates();
      await opened.saver.idle();
      await opened.saving;
    }
    await this.records.flush();
    await this.summaryReader.close();
  }
}
