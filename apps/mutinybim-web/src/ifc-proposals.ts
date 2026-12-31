// SPDX-License-Identifier: Apache-2.0
/**
 * Propose changes to a hosted web model from one of its linked IFC files
 * (the editor's `ifcImport` port; `apps/mutinybim-web/client/ifc-proposals.ts`
 * calls these routes). Works identically whether linked IFC files live on
 * default disk storage (`ifc-disk-store.ts`) or managed storage
 * (`ifc-references.ts`).
 *
 * The linked IFC file is read in a separate child process (reusing
 * `@permitzip/bim-devserver/src/linked-read.ts` under the server's shared
 * `childMemory` budget) and converted elements land on a new branch of Main
 * via the shared `landImportOnBranch` helper. Main never changes directly.
 * When the host supplies `meshFiles` (backed by private model content storage
 * and quota reservation), eligible generic closed-mesh objects convert and
 * store their validated mesh files before any records land; without mesh
 * storage (or for unconvertible meshes), those objects stay linked and are
 * clearly reported in the proposal summary.
 */
import { createHash, randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import type { Actor, BranchRef, IfcImportReport, ImportSource, ModelState } from "@permitzip/bim-kernel";
import { CHILD_SHARES, childMemory, ShortOfMemoryError } from "@permitzip/bim-mcp";
import { BRANCH_NAME_TAKEN, BranchRefusal } from "@permitzip/bim-sync";
import {
  ImportRefusal,
  importReviewScope,
  landImportOnBranch,
  pipeMaterialChoiceSchema,
  pipeSizeReviewSchema,
  previewImport,
  reviewedImportGroups,
  type ImportLandDeps,
  type ImportLandInput,
  type ReviewedPipeGroups,
} from "@permitzip/bim-sync/import-land";
import type { IfcProposalSource } from "./ifc-references";

const READ_TIMEOUT_MS = 10 * 60 * 1000;
const READ_HEAP_MB = 2048;
const KEEP_READING_MS = 10 * 60 * 1000;

const AGREEMENT_BODY = [
  "This reads the linked IFC file kept for this model and adds what it can convert to a new branch of Main.",
  "Main doesn't change, and the linked file stays as it is. Unconverted items stay on the linked model and are listed in the report.",
  "Review the new branch before proposing to merge it into Main.",
].join("\n\n");

const AGREEMENT = {
  version: "web-1",
  title: "Propose changes from a linked model",
  body: AGREEMENT_BODY,
  sha256: createHash("sha256").update(AGREEMENT_BODY).digest("hex"),
} as const;

export const VIEW_ONLY_PROPOSE_REFUSAL = "You can view this model, not make branches on it. Ask the owner for edit access.";

const NOT_FOUND = "That proposal isn't on this server (it may have restarted). Start Propose changes again.";
const CHANGED = "The agreement or linked model changed. Close this and open Propose changes again.";
const STOPPED = "Stopped. Nothing was converted and Main didn't change.";
const ACCESS_LOST = "Your edit access to this model ended, so the proposal was stopped. Main didn't change.";
const FAILED = "The branch couldn't be made on this server. Try again; the server's log says why.";
const PREVIEW_FAILED = "The preview couldn't be made on this server. Try again; the server's log says why.";

export class WebReadFailed extends Error {}

export interface WebLinkedReadInput {
  readonly ifcPath: string;
  readonly expectedSha256: string;
  readonly read: {
    readonly sourceId: string;
    readonly label: string;
    readonly disciplines: readonly string[];
    readonly collectObjectEvidence: boolean;
    readonly placement?: { readonly dx: number; readonly dy: number; readonly dz: number; readonly rotationDeg: number };
  };
}

export type WebLinkedReader = (input: WebLinkedReadInput) => { readonly result: Promise<ImportSource>; cancel(): void };

function readerPlacement({ x, y, z, rotationDeg }: IfcProposalSource["adjustment"]) {
  return { dx: x * 1000, dy: y * 1000, dz: z * 1000, rotationDeg };
}

function readerOutcome(input: {
  readonly answer: { readonly ok: true; readonly source: ImportSource } | { readonly ok: false; readonly message: string } | null;
  readonly stopped: string | null;
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly errText: string;
}): { readonly source: ImportSource } | { readonly error: string } {
  if (input.stopped) return { error: input.stopped };
  if (input.answer?.ok) return { source: input.answer.source };
  if (input.answer) return { error: input.answer.message };
  if (/heap out of memory|allocation failed|out of memory/i.test(input.errText) || (input.signal === "SIGKILL" && input.code === null)) {
    return { error: "This file is too large to read on this server (it ran out of memory). Export a smaller part of the model, then link it." };
  }
  return { error: "Reading the file stopped before it finished, so nothing was converted. Try again; the server's log says why." };
}

function afterExit(child: ChildProcess, then: () => void): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) then();
  else child.once("exit", then);
}

/** Run the shared IFC reader (`linked-read.ts`) in its own credential-free child process within `childMemory`. */
export const webChildProcessReader: WebLinkedReader = (input) => {
  const controller = new AbortController();
  let stopped: string | null = null;
  let activeChild: ReturnType<typeof fork> | null = null;

  const result = (async (): Promise<ImportSource> => {
    const share = await childMemory.take({ ...CHILD_SHARES.ifcConversion, signal: controller.signal }).catch((err: unknown) => {
      if (stopped) throw new WebReadFailed(stopped);
      if (err instanceof ShortOfMemoryError) throw new WebReadFailed(err.message);
      throw err;
    });
    let unwatch = () => {};
    let child: ReturnType<typeof fork> | undefined;
    try {
      const worker = createRequire(path.join(process.cwd(), "package.json")).resolve("@permitzip/bim-devserver/src/linked-read.ts");
      const folder = path.dirname(input.ifcPath);
      const proc = fork(worker, [], {
        cwd: path.resolve(path.dirname(worker), "../../.."),
        execArgv: [`--max-old-space-size=${READ_HEAP_MB}`, "--import", "tsx"],
        // Never pass server secrets or database credentials to the IFC parser child process.
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: folder },
        serialization: "advanced",
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
      child = proc;
      activeChild = proc;
      unwatch = share.watch(proc.pid);
      let answer: { readonly ok: true; readonly source: ImportSource } | { readonly ok: false; readonly message: string } | null = null;
      let errText = "";
      proc.stderr?.on("data", (d: Buffer) => {
        if (errText.length < 4096) errText += d.toString("utf8");
        console.error("[mutinybim-web/proposals] reader:", d.toString("utf8").slice(0, 2000).trimEnd());
      });
      proc.on("message", (m) => { answer = m as typeof answer; });
      const onMemoryStop = () => {
        stopped ??= "The server is short of memory for this right now. Try again in a minute.";
        proc.kill("SIGKILL");
      };
      share.stop.addEventListener("abort", onMemoryStop, { once: true });
      const timer = setTimeout(() => {
        stopped ??= "Reading this file took longer than 10 minutes, so it was stopped. Export a smaller part of the model, then link it.";
        proc.kill("SIGKILL");
      }, READ_TIMEOUT_MS);
      if (controller.signal.aborted) {
        clearTimeout(timer);
        proc.kill("SIGKILL");
      }
      return await new Promise<ImportSource>((resolve, reject) => {
        proc.once("error", (err) => {
          clearTimeout(timer);
          share.stop.removeEventListener("abort", onMemoryStop);
          reject(err);
        });
        proc.once("close", (code, signal) => {
          clearTimeout(timer);
          share.stop.removeEventListener("abort", onMemoryStop);
          const outcome = readerOutcome({ answer, stopped, code, signal, errText });
          if ("source" in outcome) resolve(outcome.source);
          else reject(new WebReadFailed(outcome.error));
        });
        if (!controller.signal.aborted) proc.send(input);
      });
    } finally {
      unwatch();
      activeChild = null;
      if (child) afterExit(child, () => share.release());
      else share.release();
    }
  })();

  return {
    result,
    cancel() {
      stopped ??= STOPPED;
      controller.abort();
      activeChild?.kill("SIGKILL");
    },
  };
};

type RunStatus = "converting" | "landing" | "done" | "failed" | "cancelled";

interface Run {
  readonly id: string;
  readonly modelId: string;
  readonly referenceId: string;
  readonly createdBy: string;
  readonly proposalVersion: string;
  cancelled: boolean;
  reading: { cancel(): void } | null;
  status: RunStatus;
  total: number;
  landed: number;
  branch: BranchRef | null;
  report: IfcImportReport | null;
  error: string | null;
}

export const webProposalPreviewSchema = z.object({
  referenceId: z.uuid(),
  agreementVersion: z.string().min(1).max(40),
}).strict();

export const webProposalStartSchema = z.object({
  referenceId: z.uuid(),
  agreementVersion: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(70),
  reviewPipeSizesFromRun: pipeSizeReviewSchema,
  choosePipeMaterialsFromRun: pipeMaterialChoiceSchema,
  floorPlans: z.boolean().optional(),
}).strict();

export const webProposalStopSchema = z.object({
  runId: z.uuid(),
}).strict();

export interface WebProposalsOptions {
  source(modelId: string, referenceId: string): Promise<IfcProposalSource | null>;
  mainHead(modelId: string): Promise<ModelState>;
  landDeps(modelId: string): ImportLandDeps;
  readonly read?: WebLinkedReader;
  readonly chunkSize?: number;
  readonly keepReadingMs?: number;
  readonly keepFinishedRuns?: number;
}

export class WebProposals {
  private readonly runs = new Map<string, Run>();
  private readonly sessionId = randomUUID();
  private readonly accepted = new Map<string, { readonly version: string; readonly at: string }>();
  private readonly read: WebLinkedReader;
  private reading: { readonly proposalVersion: string; readonly source: ImportSource; readonly timer: NodeJS.Timeout } | null = null;

  constructor(private readonly options: WebProposalsOptions) {
    this.read = options.read ?? webChildProcessReader;
  }

  /** Settles once no run is converting or landing (tests and clean shutdown). */
  async idle(): Promise<void> {
    for (let i = 0; i < 2000 && [...this.runs.values()].some(r => r.status === "converting" || r.status === "landing"); i++) {
      await new Promise(r => setTimeout(r, 10));
    }
  }

  /** Cancel any in-flight runs for a deleted model so nothing lands on or after removal. */
  stopForModel(modelId: string): void {
    for (const run of this.runs.values()) {
      if (run.modelId !== modelId) continue;
      if (run.status === "converting" || run.status === "landing") {
        run.cancelled = true;
        run.reading?.cancel();
      }
    }
    this.dropReading();
  }

  /** Cancel all in-flight runs and clear timers when the server stops. */
  close(): void {
    for (const run of this.runs.values()) {
      if (run.status === "converting" || run.status === "landing") {
        run.cancelled = true;
        run.reading?.cancel();
      }
    }
    this.dropReading();
  }

  private forgetOldRuns(): void {
    const keep = Math.max(0, this.options.keepFinishedRuns ?? 20);
    const finished = [...this.runs.values()].filter(r => r.status !== "converting" && r.status !== "landing");
    for (const run of finished.slice(0, Math.max(0, finished.length - keep + 1))) this.runs.delete(run.id);
  }

  private proposalVersion(modelId: string, userId: string, source: IfcProposalSource): string {
    const context = [
      this.sessionId, AGREEMENT.version, AGREEMENT.sha256, modelId, userId, source.referenceId,
      source.referenceRevision, source.version?.id, source.version?.fileId, source.version?.bytes,
      source.label, source.contributor, importReviewScope(source.disciplines, readerPlacement(source.adjustment)),
    ];
    return createHash("sha256").update(JSON.stringify(context)).digest("base64url").slice(0, 40);
  }

  private blockedReason(source: IfcProposalSource, canCreateBranch: boolean): string | null {
    if (!canCreateBranch) return VIEW_ONLY_PROPOSE_REFUSAL;
    if (!source.version) return "This linked model's current version isn't ready yet. Wait for it to finish converting.";
    return null;
  }

  async state(modelId: string, referenceId: string, userId: string, canCreateBranch: boolean): Promise<{ status: number; body: unknown }> {
    const source = await this.options.source(modelId, referenceId);
    if (!source) return { status: 404, body: { error: "This linked model isn't in this model any more. Reload the page." } };
    return {
      status: 200,
      body: {
        agreement: {
          ...AGREEMENT,
          version: this.proposalVersion(modelId, userId, source),
          acceptedAt: this.accepted.get(userId)?.version === AGREEMENT.version ? this.accepted.get(userId)?.at ?? null : null,
        },
        reference: { id: source.referenceId, label: source.label, disciplines: [...source.disciplines], contributor: source.contributor },
        blocked: this.blockedReason(source, canCreateBranch),
        defaultName: `Proposal: ${source.label}`.slice(0, 70),
      },
    };
  }

  private busyRefusal(): { status: number; body: unknown } | null {
    const busy = [...this.runs.values()].some(r => r.status === "converting" || r.status === "landing");
    return busy ? { status: 409, body: { error: "Another proposal is still converting on this server. Wait for it to finish, or stop it, then try again." } } : null;
  }

  private async admit(
    modelId: string,
    userId: string,
    input: z.infer<typeof webProposalPreviewSchema>,
    canWrite: () => Promise<boolean>,
  ): Promise<{ readonly refusal: { status: number; body: unknown } } | { readonly refusal: null; readonly source: IfcProposalSource }> {
    const refuse = (status: number, error: string) => ({ refusal: { status, body: { error } } });
    if (!await canWrite()) return refuse(403, VIEW_ONLY_PROPOSE_REFUSAL);
    const source = await this.options.source(modelId, input.referenceId);
    if (!source) return refuse(404, "This linked model isn't in this model any more. Reload the page.");
    const blocked = this.blockedReason(source, true);
    if (blocked || !source.version) return refuse(409, blocked ?? "This linked model can't be read yet.");
    if (input.agreementVersion !== this.proposalVersion(modelId, userId, source)) return refuse(409, CHANGED);
    return { refusal: null, source };
  }

  private begin(modelId: string, referenceId: string, userId: string, proposalVersion: string): Run {
    if (this.accepted.get(userId)?.version !== AGREEMENT.version) {
      this.accepted.set(userId, { version: AGREEMENT.version, at: new Date().toISOString() });
    }
    const run: Run = {
      id: randomUUID(),
      modelId,
      referenceId,
      createdBy: userId,
      proposalVersion,
      cancelled: false,
      reading: null,
      status: "converting",
      total: 0,
      landed: 0,
      branch: null,
      report: null,
      error: null,
    };
    this.forgetOldRuns();
    this.runs.set(run.id, run);
    return run;
  }

  async preview(
    modelId: string,
    actor: Actor,
    input: z.infer<typeof webProposalPreviewSchema>,
    canWrite: () => Promise<boolean>,
  ): Promise<{ status: number; body: unknown }> {
    const admitted = await this.admit(modelId, actor.id, input, canWrite);
    if (admitted.refusal) return admitted.refusal;
    const busy = this.busyRefusal();
    if (busy) return busy;
    const run = this.begin(modelId, input.referenceId, actor.id, input.agreementVersion);
    void this.runPreview(run, admitted.source, actor, canWrite).catch((err: unknown) => {
      console.error("[mutinybim-web/proposals] the preview failed", { runId: run.id, err });
      this.finish(run, { status: "failed", error: err instanceof ImportRefusal ? err.message : PREVIEW_FAILED });
    });
    return { status: 202, body: { jobId: run.id, runId: run.id, modelId } };
  }

  async start(
    modelId: string,
    actor: Actor,
    input: z.infer<typeof webProposalStartSchema>,
    canWrite: () => Promise<boolean>,
  ): Promise<{ status: number; body: unknown }> {
    const admitted = await this.admit(modelId, actor.id, input, canWrite);
    if (admitted.refusal) return admitted.refusal;
    const busy = this.busyRefusal();
    if (busy) return busy;
    const reviewed: { -readonly [K in keyof ReviewedPipeGroups]: ReviewedPipeGroups[K] } = {};
    for (const [kind, review] of [["pipe size", input.reviewPipeSizesFromRun], ["pipe material", input.choosePipeMaterialsFromRun]] as const) {
      if (!review) continue;
      const prior = this.runs.get(review.runId);
      const matchingPrior = prior && prior.createdBy === actor.id && prior.modelId === modelId && prior.proposalVersion === input.agreementVersion ? prior : null;
      try {
        const groups = reviewedImportGroups(kind, matchingPrior, review.groupIds);
        if (kind === "pipe size") reviewed.reviewedPipeSizeGroups = groups;
        else reviewed.chosenPipeMaterialGroups = groups;
      } catch (error) {
        if (error instanceof ImportRefusal) return { status: 409, body: { error: error.message } };
        throw error;
      }
    }
    const run = this.begin(modelId, input.referenceId, actor.id, input.agreementVersion);
    void this.runProposal(run, admitted.source, input.name, actor, canWrite, {
      ...reviewed,
      ...(input.floorPlans ? { floorPlans: true } : {}),
    }).catch((err: unknown) => {
      console.error("[mutinybim-web/proposals] the run failed", { runId: run.id, err });
      this.finish(run, { status: "failed", error: FAILED });
    });
    return { status: 202, body: { jobId: run.id, runId: run.id, modelId } };
  }

  progress(modelId: string, userId: string, runId: string): { status: number; body: unknown } {
    const run = this.runs.get(runId);
    if (!run || run.modelId !== modelId || run.createdBy !== userId) return { status: 404, body: { error: NOT_FOUND } };
    return {
      status: 200,
      body: {
        status: run.status,
        total: run.total,
        landed: run.landed,
        branchId: run.branch?.branchId ?? null,
        report: run.report,
        error: run.error,
      },
    };
  }

  stop(modelId: string, userId: string, runId: string): { status: number; body: unknown } {
    const run = this.runs.get(runId);
    if (!run || run.modelId !== modelId || run.createdBy !== userId) return { status: 404, body: { error: NOT_FOUND } };
    run.cancelled = true;
    run.reading?.cancel();
    return { status: 200, body: { ok: true } };
  }

  private finish(run: Run, patch: Partial<Pick<Run, "status" | "report" | "error">>): void {
    Object.assign(run, patch);
  }

  private keepReading(proposalVersion: string, source: ImportSource): void {
    this.dropReading();
    const timer = setTimeout(() => this.dropReading(), this.options.keepReadingMs ?? KEEP_READING_MS);
    timer.unref();
    this.reading = { proposalVersion, source, timer };
  }

  private dropReading(): void {
    if (this.reading) clearTimeout(this.reading.timer);
    this.reading = null;
  }

  private async unchanged(run: Run, userId: string): Promise<boolean> {
    const latest = await this.options.source(run.modelId, run.referenceId);
    return !!latest && !this.blockedReason(latest, true) && this.proposalVersion(run.modelId, userId, latest) === run.proposalVersion;
  }

  private async readFor(run: Run, source: IfcProposalSource, userId: string, canWrite: () => Promise<boolean>): Promise<ImportSource | null> {
    const kept = this.reading?.proposalVersion === run.proposalVersion ? this.reading.source : null;
    this.dropReading();
    const version = source.version;
    if (!version) {
      this.finish(run, { status: "failed", error: CHANGED });
      return null;
    }
    if (kept && await canWrite() && await this.unchanged(run, userId)) {
      if (run.cancelled) {
        this.finish(run, { status: "cancelled", error: STOPPED });
        return null;
      }
      return kept;
    }
    const folder = await mkdtemp(path.join(tmpdir(), "mutiny-propose-"));
    try {
      if (!await canWrite()) {
        this.finish(run, { status: "failed", error: ACCESS_LOST });
        return null;
      }
      const stored = await source.openSource();
      if (!stored) {
        this.finish(run, { status: "failed", error: "This linked model's file isn't available any more. Upload it again, then propose changes." });
        return null;
      }
      const ifcPath = path.join(folder, "source.ifc");
      const hash = createHash("sha256");
      const hasher = new Transform({
        transform(chunk: Buffer, _encoding, cb) {
          hash.update(chunk);
          cb(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(stored.body as NodeReadableStream<Uint8Array>), hasher, createWriteStream(ifcPath, { flags: "wx", mode: 0o600 }));
      if ((await stat(ifcPath)).size !== version.bytes) {
        this.finish(run, { status: "failed", error: "The stored IFC file size no longer matches this linked version. Upload it again, then propose changes." });
        return null;
      }
      if (!await canWrite()) {
        this.finish(run, { status: "failed", error: ACCESS_LOST });
        return null;
      }
      const placement = readerPlacement(source.adjustment);
      const moved = placement.dx !== 0 || placement.dy !== 0 || placement.dz !== 0 || placement.rotationDeg !== 0;
      const reading = this.read({
        ifcPath,
        expectedSha256: hash.digest("hex"),
        read: {
          sourceId: version.id,
          label: source.label,
          disciplines: [...source.disciplines],
          collectObjectEvidence: true,
          ...(moved ? { placement } : {}),
        },
      });
      run.reading = reading;
      if (run.cancelled) reading.cancel();
      const imported = await reading.result;
      if (run.cancelled) {
        this.finish(run, { status: "cancelled", error: STOPPED });
        return null;
      }
      return imported;
    } catch (err) {
      if (run.cancelled) {
        this.finish(run, { status: "cancelled", error: STOPPED });
      } else {
        console.error("[mutinybim-web/proposals] reading the linked model failed", { runId: run.id, err });
        this.finish(run, {
          status: "failed",
          error: err instanceof WebReadFailed ? err.message : "The linked model couldn't be read. Try again; the server's log says why.",
        });
      }
      return null;
    } finally {
      run.reading = null;
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async mainFor(run: Run, imported: ImportSource, versionId: string, userId: string, canWrite: () => Promise<boolean>): Promise<ModelState | null> {
    if (!await canWrite()) {
      this.finish(run, { status: "failed", error: ACCESS_LOST });
      return null;
    }
    const main = await this.options.mainHead(run.modelId);
    const current = await this.unchanged(run, userId);
    if (run.cancelled) this.finish(run, { status: "cancelled", error: STOPPED });
    else if (!await canWrite()) this.finish(run, { status: "failed", error: ACCESS_LOST });
    else if (main.modelId !== run.modelId || imported.id !== versionId || !current) this.finish(run, { status: "failed", error: CHANGED });
    else return main;
    return null;
  }

  private landingOf(run: Run, main: ModelState, source: ImportSource, actor: Actor) {
    return {
      main,
      source,
      actor,
      referenceId: run.referenceId,
      sourceKey: source.id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "src",
      ...(this.options.chunkSize ? { chunkSize: this.options.chunkSize } : {}),
    };
  }

  private async runPreview(run: Run, source: IfcProposalSource, actor: Actor, canWrite: () => Promise<boolean>): Promise<void> {
    const versionId = source.version?.id ?? "";
    const imported = await this.readFor(run, source, actor.id, canWrite);
    if (!imported) return;
    const main = await this.mainFor(run, imported, versionId, actor.id, canWrite);
    if (!main) return;
    let revoked = false;
    const result = await previewImport({
      ...this.landingOf(run, main, imported, actor),
      meshFiles: !!this.options.landDeps(run.modelId).meshFiles,
      isCancelled: async () => {
        await new Promise<void>(resolve => setImmediate(resolve));
        if (run.cancelled) return true;
        if (!await canWrite()) {
          revoked = true;
          return true;
        }
        return false;
      },
    });
    const current = await this.unchanged(run, actor.id);
    if (revoked || !await canWrite()) return this.finish(run, { status: "failed", error: ACCESS_LOST });
    if (result.status === "cancelled" || run.cancelled) return this.finish(run, { status: "cancelled", error: STOPPED });
    if (!current) return this.finish(run, { status: "failed", error: CHANGED });
    this.keepReading(run.proposalVersion, imported);
    this.finish(run, { status: "done", report: result.report });
  }

  private async runProposal(
    run: Run,
    source: IfcProposalSource,
    branchName: string,
    actor: Actor,
    canWrite: () => Promise<boolean>,
    options: ReviewedPipeGroups & Pick<ImportLandInput, "floorPlans"> = {},
  ): Promise<void> {
    const versionId = source.version?.id ?? "";
    const imported = await this.readFor(run, source, actor.id, canWrite);
    if (!imported) return;
    run.status = "landing";
    try {
      const main = await this.mainFor(run, imported, versionId, actor.id, canWrite);
      if (!main) return;
      const base = this.options.landDeps(run.modelId);
      const deps: ImportLandDeps = {
        ...base,
        createBranch: async (input) => {
          if (!await canWrite()) throw new BranchRefusal(ACCESS_LOST);
          try {
            return await base.createBranch(input);
          } catch (err) {
            if (err instanceof BranchRefusal && err.message === BRANCH_NAME_TAKEN) {
              if (!await canWrite()) throw new BranchRefusal(ACCESS_LOST);
              return base.createBranch({ ...input, name: `${input.name.slice(0, 65).trimEnd()} ${run.id.slice(0, 4)}` });
            }
            throw err;
          }
        },
      };
      let changed = false;
      let revoked = false;
      const result = await landImportOnBranch(deps, {
        ...this.landingOf(run, main, imported, actor),
        branchName,
        ...options,
        isCancelled: async () => {
          await new Promise<void>(resolve => setImmediate(resolve));
          if (run.cancelled) return true;
          try {
            if (!await canWrite()) {
              revoked = true;
              return true;
            }
            changed = !await this.unchanged(run, actor.id);
          } catch (err) {
            console.error("[mutinybim-web/proposals] couldn't recheck the linked model", { runId: run.id, err });
            changed = true;
          }
          return changed || revoked || run.cancelled;
        },
        onProgress: (p) => {
          run.landed = p.landed;
          run.total = p.total;
          run.branch = p.branch;
        },
      });
      if (result.status === "nothing") {
        return this.finish(run, {
          status: "failed",
          report: result.report,
          error: "Nothing in this linked model could be converted, so no branch was made. The report says why for each kind of item.",
        });
      }
      if (result.status === "cancelled") {
        const message = run.branch ? "Stopped. The half-made branch was closed; Main didn't change." : STOPPED;
        run.branch = null;
        if (revoked) return this.finish(run, { status: "failed", error: ACCESS_LOST });
        if (changed) return this.finish(run, { status: "failed", error: CHANGED });
        return this.finish(run, { status: "cancelled", report: result.report, error: message });
      }
      run.branch = result.branch;
      return this.finish(run, { status: "done", report: result.report });
    } catch (err) {
      console.error("[mutinybim-web/proposals] landing the import failed", { runId: run.id, err });
      run.branch = null;
      return this.finish(run, {
        status: "failed",
        error: err instanceof ImportRefusal || err instanceof BranchRefusal ? err.message : FAILED,
      });
    }
  }
}
