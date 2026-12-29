/**
 * Propose changes to this model from a linked IFC file, in the local demo
 * (the editor's `ifcImport` port; `packages/bim-editor/demo/local-proposals.ts`
 * calls these routes). The same steps as the model server's import service
 * (`services/bim-authority/src/import/service.ts`), on one computer: the
 * linked file is read in its own process, then `landImportOnBranch` lands what
 * converts on a new branch of Main, in chunks, as the person. Main never
 * changes. Runs, like the dev server's branches, last until it stops.
 *
 * What it trusts: the page names a linked model and a branch name, never a
 * file. The file is the linked model's current version as the linked models
 * store kept it, read only once that version is converted.
 *
 *   GET  /api/local/propose-changes/state?projectId=&referenceId=   the agreement, and why it can't run, if it can't
 *   POST /api/local/propose-changes/preview { projectId, referenceId, agreementVersion, userId? }   what start would convert, with no branch
 *   POST /api/local/propose-changes/start   { projectId, referenceId, agreementVersion, name, personName?, userId?, reviewPipeSizesFromRun?, choosePipeMaterialsFromRun?, floorPlans? }
 *   GET  /api/local/propose-changes/run/<runId>?projectId=           progress and report
 *   POST /api/local/propose-changes/stop    { projectId, runId }
 */
import { createHash, randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Actor, BranchRef, IfcImportReport, ImportSource, ModelState } from "@permitzip/bim-kernel";
import { BRANCH_NAME_TAKEN, BranchRefusal } from "@permitzip/bim-sync";
import { ImportRefusal, importReviewScope, landImportOnBranch, pipeMaterialChoiceSchema, pipeSizeReviewSchema, previewImport, reviewedImportGroups, type ImportLandDeps, type ImportLandInput, type ReviewedPipeGroups } from "@permitzip/bim-sync/import-land";
import { z } from "zod";
import { localOnlyRefusal, requestJson, send, type LinkedProposalSource } from "./linked-models";

export const PROPOSALS_ROUTE = "/api/local/propose-changes/";
/** A read that takes longer than this is stopped. */
const READ_TIMEOUT_MS = 10 * 60 * 1000;
const READ_HEAP_MB = 3072;
/** How long a preview's read of the file is kept for the start that follows it, so the file is read once. */
const KEEP_READING_MS = 10 * 60 * 1000;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * On this computer there is no contributor to agree terms with: the person
 * links their own file. The editor still asks once, so it says plainly what
 * happens to the file.
 */
const AGREEMENT_BODY = [
  "This reads the linked IFC file kept by the local server on this computer and adds what it can convert to a new branch of this model.",
  "Nothing is sent anywhere. Main doesn't change, and the linked file stays as it is.",
  "The local server keeps the branch until it stops, as it keeps every branch.",
].join("\n\n");
const AGREEMENT = {
  version: "local-1",
  title: "On this computer",
  body: AGREEMENT_BODY,
  sha256: createHash("sha256").update(AGREEMENT_BODY).digest("hex"),
} as const;

type RunStatus = "converting" | "landing" | "done" | "failed" | "cancelled";

/** Reads `ifcPath` into what lands on the branch; stoppable. Swapped out in tests. */
export type LinkedReader = (input: {
  readonly ifcPath: string;
  readonly expectedSha256: string;
  readonly read: { readonly sourceId: string; readonly label: string; readonly disciplines: readonly string[]; readonly collectObjectEvidence: boolean;
    readonly placement?: { readonly dx: number; readonly dy: number; readonly dz: number; readonly rotationDeg: number } };
}) => { readonly result: Promise<ImportSource>; cancel(): void };

type ReadInput = Parameters<LinkedReader>[0];

/** Use the same transform for reading the file and checking the review. */
function readerPlacement({ x, y, z, rotationDeg }: LinkedProposalSource["adjustment"]) {
  return { dx: x * 1000, dy: y * 1000, dz: z * 1000, rotationDeg };
}

/** The file's digest as it is on disk now, or null when it can't be read. */
async function fileSha256(file: string): Promise<string | null> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  } catch (err) {
    console.error("[bim-devserver/proposals] the linked file couldn't be checked", err);
    return null;
  }
  return hash.digest("hex");
}

/** A refusal the person reads. */
export class ReadFailed extends Error {}

const READ_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "linked-read.ts");

/**
 * What a finished reader process means, in words that are true: its own
 * answer when it gave one; otherwise why it stopped. A reader that ended
 * without answering says so, rather than blaming the file.
 */
export function readerOutcome(input: {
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
    return { error: "This file is too large to read on this computer (it ran out of memory). Export a smaller part of the model, then link it." };
  }
  return { error: "Reading the file stopped before it finished, so nothing was converted. Try again; the dev server's log says why." };
}

/** Run `linked-read.ts` in its own process with its own heap limit and a time limit. */
export const childProcessReader: LinkedReader = (input) => {
  const child = fork(READ_SCRIPT, [], {
    cwd: path.resolve(path.dirname(READ_SCRIPT), "../../.."),
    execArgv: [`--max-old-space-size=${READ_HEAP_MB}`, "--import", "tsx"],
    // Only what node needs: the reader reads no settings of the dev server.
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "" },
    serialization: "advanced",
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let stopped: string | null = null;
  let answer: { readonly ok: true; readonly source: ImportSource } | { readonly ok: false; readonly message: string } | null = null;
  let errText = "";
  child.stderr?.on("data", (d: Buffer) => {
    if (errText.length < 4096) errText += d.toString("utf8");
    console.error("[bim-devserver/proposals] reader:", d.toString("utf8").slice(0, 2000).trimEnd());
  });
  child.on("message", (m) => { answer = m as typeof answer; });
  const timer = setTimeout(() => {
    stopped = "Reading this file took longer than 10 minutes, so it was stopped. Export a smaller part of the model, then link it.";
    child.kill("SIGKILL");
  }, READ_TIMEOUT_MS);
  const result = new Promise<ImportSource>((resolve, reject) => {
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    // `close`, not `exit`: by then every message the reader sent has arrived.
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      const outcome = readerOutcome({ answer, stopped, code, signal, errText });
      if ("source" in outcome) resolve(outcome.source);
      else reject(new ReadFailed(outcome.error));
    });
    child.send(input);
  });
  return { result, cancel: () => { stopped = "Stopped. Nothing was converted and Main didn't change."; clearTimeout(timer); child.kill("SIGKILL"); } };
};

export interface LocalProposalsOptions {
  /** The linked model as the store keeps it (`LocalLinkedModels.proposalSource`). */
  source(projectId: string, referenceId: string): Promise<LinkedProposalSource | null>;
  /** Whether this server serves the project a page asks about (its Main). */
  readonly servesProject: (projectId: string) => boolean;
  /** Main's head. */
  mainHead(projectId: string): Promise<ModelState>;
  /** Branch creation and the branch's sequencer, for Main. */
  landDeps(projectId: string): ImportLandDeps;
  readonly read?: LinkedReader;
  /** Records per revision (tests make it small). */
  readonly chunkSize?: number;
  /** How long a preview's read is kept for the start after it (default 10 minutes). */
  readonly keepReadingMs?: number;
  /** How many finished runs keep their report for the page (default 20). */
  readonly keepFinishedRuns?: number;
}

interface Run {
  readonly id: string;
  readonly projectId: string;
  readonly referenceId: string;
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

const NOT_FOUND = "That proposal isn't on this local server (it may have restarted). Start Propose changes again.";
const CHANGED = "The agreement or linked model changed. Close this and open Propose changes again.";
const STOPPED = "Stopped. Nothing was converted and Main didn't change.";
const FAILED = "The branch couldn't be made on this local server. Try again; the dev server's log says why.";
const PREVIEW_FAILED = "The preview couldn't be made on this local server. Try again; the dev server's log says why.";

const projectIdSchema = z.string().min(1).max(200);
// The page names the person, as the local linked models routes do (`byName`): this demo has one
// person and no sign-in. The model server takes the person from their sign-in instead.
const startSchema = z.object({
  projectId: projectIdSchema,
  referenceId: z.string().regex(ID_RE),
  agreementVersion: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(70),
  personName: z.string().trim().max(80).optional(),
  userId: z.string().trim().max(120).optional(),
  reviewPipeSizesFromRun: pipeSizeReviewSchema,
  choosePipeMaterialsFromRun: pipeMaterialChoiceSchema,
  floorPlans: z.boolean().optional(),
}).strict();
const previewSchema = startSchema.pick({ projectId: true, referenceId: true, agreementVersion: true, userId: true }).strict();
const stopSchema = z.object({ projectId: projectIdSchema, runId: z.string().regex(ID_RE) }).strict();

export class LocalProposals {
  private readonly runs = new Map<string, Run>();
  private readonly sessionId = randomUUID();
  /** When each person accepted the agreement's current version, on this server. */
  private readonly accepted = new Map<string, { readonly version: string; readonly at: string }>();
  private readonly read: LinkedReader;
  /** The newest preview's read, for the start that follows it. One at a time: a large file takes much memory. */
  private reading: { readonly proposalVersion: string; readonly source: ImportSource; readonly timer: NodeJS.Timeout } | null = null;

  constructor(private readonly options: LocalProposalsOptions) {
    this.read = options.read ?? childProcessReader;
  }

  /** Settles once no run is reading or landing (tests). */
  async idle(): Promise<void> {
    for (let i = 0; i < 2000 && [...this.runs.values()].some((r) => r.status === "converting" || r.status === "landing"); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  /**
   * Keep the newest finished runs only. The dialog stops asking once it has a
   * finished run's report, and a running run is never dropped, so this only
   * forgets reports no page is still reading.
   */
  private forgetOldRuns(): void {
    const keep = Math.max(0, this.options.keepFinishedRuns ?? 20);
    const finished = [...this.runs.values()].filter((r) => r.status !== "converting" && r.status !== "landing");
    for (const run of finished.slice(0, Math.max(0, finished.length - keep + 1))) this.runs.delete(run.id);
  }

  // Acceptance covers the disclosure once per person on this server. The
  // editor echoes the version string on Start, so also bind that round trip
  // to the source and placement it displayed, without another checkbox.
  private proposalVersion(projectId: string, userId: string, source: LinkedProposalSource): string {
    const context = [
      this.sessionId, AGREEMENT.version, AGREEMENT.sha256, projectId, userId, source.referenceId,
      source.version?.id, source.version?.sha256, source.label, source.contributor,
      importReviewScope(source.disciplines, readerPlacement(source.adjustment)),
    ];
    return createHash("sha256").update(JSON.stringify(context)).digest("base64url").slice(0, 40);
  }

  async state(projectId: string, referenceId: string, userId: string): Promise<{ status: number; body: unknown }> {
    const source = await this.options.source(projectId, referenceId);
    if (!source) return { status: 404, body: { error: "This linked model isn't in this project any more. Reload the page." } };
    return {
      status: 200,
      body: {
        agreement: { ...AGREEMENT, version: this.proposalVersion(projectId, userId, source), acceptedAt: this.accepted.get(userId)?.version === AGREEMENT.version ? this.accepted.get(userId)?.at ?? null : null },
        reference: { id: source.referenceId, label: source.label, disciplines: [...source.disciplines], contributor: source.contributor },
        blocked: this.blockedReason(source),
        defaultName: `Proposal: ${source.label}`.slice(0, 70),
      },
    };
  }

  private blockedReason(source: LinkedProposalSource): string | null {
    if (!source.version?.ready) return "This linked model's current version isn't ready yet. Wait for it to finish converting.";
    if (!source.ifcPath || !source.version.sha256) return "This linked model's file isn't kept on this computer any more. Upload it again, then propose changes.";
    return null;
  }

  /**
   * One read at a time: reading a large file takes much of a laptop's memory. Ask after the last await
   * before `begin`, so two requests that arrive together can't both find nothing running.
   */
  private busyRefusal(): { status: number; body: unknown } | null {
    const busy = [...this.runs.values()].some((r) => r.status === "converting" || r.status === "landing");
    return busy ? { status: 409, body: { error: "Another proposal is still converting on this computer. Wait for it to finish, or stop it, then try again." } } : null;
  }

  /** The linked file a run may read now, or why it can't. */
  private async admit(input: z.infer<typeof previewSchema>): Promise<{ readonly refusal: { status: number; body: unknown } } | { readonly refusal: null; readonly userId: string; readonly request: ReadInput }> {
    const refuse = (status: number, error: string) => ({ refusal: { status, body: { error } } });
    const source = await this.options.source(input.projectId, input.referenceId);
    if (!source) return refuse(404, "This linked model isn't in this project any more. Reload the page.");
    const blocked = this.blockedReason(source);
    if (blocked || !source.ifcPath || !source.version?.sha256) return refuse(409, blocked ?? "This linked model can't be read yet.");
    const userId = input.userId || "local-user";
    if (input.agreementVersion !== this.proposalVersion(input.projectId, userId, source)) return refuse(409, CHANGED);
    const placement = readerPlacement(source.adjustment);
    const moved = placement.dx !== 0 || placement.dy !== 0 || placement.dz !== 0 || placement.rotationDeg !== 0;
    return {
      refusal: null, userId,
      request: {
        ifcPath: source.ifcPath, expectedSha256: source.version.sha256,
        // Where the 3D view puts the file (metres there, millimetres here).
        read: { sourceId: source.version.id, label: source.label, disciplines: [...source.disciplines], collectObjectEvidence: true,
          ...(moved ? { placement } : {}) },
      },
    };
  }

  /** Record the acceptance and the run, and answer for it. */
  private begin(input: z.infer<typeof previewSchema>, userId: string, kind: "preview" | "proposal"): Run {
    if (this.accepted.get(userId)?.version !== AGREEMENT.version) this.accepted.set(userId, { version: AGREEMENT.version, at: new Date().toISOString() });
    const run: Run = { id: randomUUID(), projectId: input.projectId, referenceId: input.referenceId, proposalVersion: input.agreementVersion, cancelled: false, reading: null, status: "converting", total: 0, landed: 0, branch: null, report: null, error: null };
    this.forgetOldRuns();
    this.runs.set(run.id, run);
    console.log("[bim-devserver/proposals] started", { runId: run.id, kind, referenceId: run.referenceId });
    return run;
  }

  /** What Propose changes would convert now, checked against Main on a throwaway copy. Makes no branch. */
  async preview(input: z.infer<typeof previewSchema>): Promise<{ status: number; body: unknown }> {
    const admitted = await this.admit(input);
    if (admitted.refusal) return admitted.refusal;
    // From here to `begin` nothing may await.
    const busy = this.busyRefusal();
    if (busy) return busy;
    const { request, userId } = admitted;
    const run = this.begin(input, userId, "preview");
    void this.runPreview(run, request, { id: userId, name: "You", kind: "human" }).catch((err: unknown) => {
      console.error("[bim-devserver/proposals] the preview failed", { runId: run.id, err });
      this.finish(run, { status: "failed", error: err instanceof ImportRefusal ? err.message : PREVIEW_FAILED });
    });
    return { status: 202, body: { jobId: run.id, runId: run.id, modelId: input.projectId } };
  }

  async start(input: z.infer<typeof startSchema>): Promise<{ status: number; body: unknown }> {
    const admitted = await this.admit(input);
    if (admitted.refusal) return admitted.refusal;
    // From here to `begin` nothing may await.
    const busy = this.busyRefusal();
    if (busy) return busy;
    const { request, userId } = admitted;
    const reviewed: { -readonly [K in keyof ReviewedPipeGroups]: ReviewedPipeGroups[K] } = {};
    for (const [kind, review] of [["pipe size", input.reviewPipeSizesFromRun], ["pipe material", input.choosePipeMaterialsFromRun]] as const) {
      if (!review) continue;
      const prior = this.runs.get(review.runId);
      // The proposal version also covers this session, user, project, link, file bytes and placement.
      try {
        const groups = reviewedImportGroups(kind, prior?.proposalVersion === input.agreementVersion ? prior : null, review.groupIds);
        if (kind === "pipe size") reviewed.reviewedPipeSizeGroups = groups;
        else reviewed.chosenPipeMaterialGroups = groups;
      } catch (error) {
        if (error instanceof ImportRefusal) return { status: 409, body: { error: error.message } };
        throw error;
      }
    }
    const run = this.begin(input, userId, "proposal");
    const actor: Actor = { id: userId, name: input.personName || "You", kind: "human" };
    void this.run(run, request, input.name, actor, { ...reviewed, ...(input.floorPlans ? { floorPlans: true } : {}) }).catch((err: unknown) => {
      console.error("[bim-devserver/proposals] the run failed", { runId: run.id, err });
      run.status = "failed";
      run.error = FAILED;
    });
    return { status: 202, body: { jobId: run.id, runId: run.id, modelId: input.projectId } };
  }

  private finish(run: Run, patch: Partial<Pick<Run, "status" | "report" | "error">>): void {
    Object.assign(run, patch);
    console.log("[bim-devserver/proposals] finished", { runId: run.id, status: run.status, landed: run.landed, total: run.total, branch: run.branch?.modelId ?? null });
  }

  /** Keep a preview's read for the start that follows it, and let it go after a while. */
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

  /** The file as the reader hands it over, or null once the run is finished with why not. */
  private async readFor(run: Run, request: ReadInput): Promise<ImportSource | null> {
    // The version covers the person, link, file bytes and placement, so a kept read of it is this read.
    const kept = this.reading?.proposalVersion === run.proposalVersion ? this.reading.source : null;
    // Whatever this run reads next, the kept read is used or out of date.
    this.dropReading();
    let imported: ImportSource | null = null;
    try {
      // The file may have been replaced on disk since. The reader then says so, as it does without a preview.
      if (kept && await fileSha256(request.ifcPath) === request.expectedSha256) imported = kept;
      if (!imported) {
        const reading = this.read(request);
        run.reading = reading;
        if (run.cancelled) reading.cancel();
        imported = await reading.result;
      }
    } catch (err) {
      if (run.cancelled) this.finish(run, { status: "cancelled", error: STOPPED });
      else {
        console.error("[bim-devserver/proposals] reading the linked model failed", { runId: run.id, err });
        this.finish(run, { status: "failed", error: err instanceof ReadFailed ? err.message : "The linked model couldn't be read. Try again; the dev server's log says why." });
      }
      return null;
    } finally {
      run.reading = null;
    }
    if (!run.cancelled) return imported;
    this.finish(run, { status: "cancelled", error: STOPPED });
    return null;
  }

  /** Whether the link still is what the person was shown: the same file, placement, disciplines and words. */
  private async unchanged(run: Run, userId: string): Promise<boolean> {
    const latest = await this.options.source(run.projectId, run.referenceId);
    return !!latest && !this.blockedReason(latest) && this.proposalVersion(run.projectId, userId, latest) === run.proposalVersion;
  }

  /** Main's head once the read is checked against the current link, or null once the run is finished with why not. */
  private async mainFor(run: Run, imported: ImportSource, versionId: string, userId: string): Promise<ModelState | null> {
    const main = await this.options.mainHead(run.projectId);
    // Conversion can take minutes. Do not attach a previous file or placement to the current link.
    const current = await this.unchanged(run, userId);
    if (run.cancelled) this.finish(run, { status: "cancelled", error: STOPPED });
    else if (main.modelId !== run.projectId || imported.id !== versionId || !current) this.finish(run, { status: "failed", error: CHANGED });
    else return main;
    return null;
  }

  private landingOf(run: Run, main: ModelState, source: ImportSource, actor: Actor) {
    return {
      main, source, actor,
      referenceId: run.referenceId,
      sourceKey: source.id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "src",
      ...(this.options.chunkSize ? { chunkSize: this.options.chunkSize } : {}),
    };
  }

  private async runPreview(run: Run, request: ReadInput, actor: Actor): Promise<void> {
    const imported = await this.readFor(run, request);
    if (!imported) return;
    const main = await this.mainFor(run, imported, request.read.sourceId, actor.id);
    if (!main) return;
    const result = await previewImport({
      ...this.landingOf(run, main, imported, actor),
      meshFiles: !!this.options.landDeps(run.projectId).meshFiles,
      isCancelled: async () => {
        // Let HTTP Stop run between chunks, as the proposal does.
        await new Promise<void>((resolve) => setImmediate(resolve));
        return run.cancelled;
      },
    });
    const current = await this.unchanged(run, actor.id);
    // After the last await, so a Stop during that check counts too.
    if (result.status === "cancelled" || run.cancelled) return this.finish(run, { status: "cancelled", error: STOPPED });
    if (!current) return this.finish(run, { status: "failed", error: CHANGED });
    this.keepReading(run.proposalVersion, imported);
    this.finish(run, { status: "done", report: result.report });
  }

  private async run(run: Run, request: ReadInput, branchName: string, actor: Actor, options: ReviewedPipeGroups & Pick<ImportLandInput, "floorPlans"> = {}): Promise<void> {
    const finish = (patch: Partial<Pick<Run, "status" | "report" | "error">>) => this.finish(run, patch);
    const imported = await this.readFor(run, request);
    if (!imported) return;
    run.status = "landing";
    try {
      const main = await this.mainFor(run, imported, request.read.sourceId, actor.id);
      if (!main) return;
      const base = this.options.landDeps(run.projectId);
      const deps: ImportLandDeps = {
        ...base,
        // A second proposal from the same file gets the same default name: keep both, told apart.
        createBranch: async (input) => {
          try {
            return await base.createBranch(input);
          } catch (err) {
            // Still within the 70 characters a branch name may have.
            if (err instanceof BranchRefusal && err.message === BRANCH_NAME_TAKEN) return base.createBranch({ ...input, name: `${input.name.slice(0, 65).trimEnd()} ${run.id.slice(0, 4)}` });
            throw err;
          }
        },
      };
      let changed = false;
      const result = await landImportOnBranch(deps, {
        ...this.landingOf(run, main, imported, actor),
        branchName,
        ...options,
        // The in-memory sequencer can finish every chunk in one turn. Let HTTP
        // Stop and placement updates run, including on single-chunk imports.
        isCancelled: async () => {
          await new Promise<void>((resolve) => setImmediate(resolve));
          if (run.cancelled) return true;
          try {
            changed = !await this.unchanged(run, actor.id);
          } catch (err) {
            // Returning cancellation lets the landing service close only the provisional branch.
            console.error("[bim-devserver/proposals] couldn't recheck the linked model", { runId: run.id, err });
            changed = true;
          }
          return changed || run.cancelled;
        },
        onProgress: (p) => {
          run.landed = p.landed;
          run.total = p.total;
          run.branch = p.branch;
        },
      });
      if (result.status === "nothing") return finish({ status: "failed", report: result.report, error: "Nothing in this linked model could be converted, so no branch was made. The report says why for each kind of item." });
      if (result.status === "cancelled") {
        const message = run.branch ? "Stopped. The half-made branch was closed; Main didn't change." : STOPPED;
        run.branch = null;
        if (changed) return finish({ status: "failed", error: CHANGED });
        return finish({ status: "cancelled", report: result.report, error: message });
      }
      run.branch = result.branch;
      return finish({ status: "done", report: result.report });
    } catch (err) {
      console.error("[bim-devserver/proposals] landing the import failed", { runId: run.id, err });
      return finish({ status: "failed", error: err instanceof ImportRefusal || err instanceof BranchRefusal ? err.message : FAILED });
    }
  }

  progress(projectId: string, runId: string): { status: number; body: unknown } {
    const run = this.runs.get(runId);
    if (!run || run.projectId !== projectId) return { status: 404, body: { error: NOT_FOUND } };
    return { status: 200, body: { status: run.status, total: run.total, landed: run.landed, branchId: run.branch?.branchId ?? null, report: run.report, error: run.error } };
  }

  stop(projectId: string, runId: string): { status: number; body: unknown } {
    const run = this.runs.get(runId);
    if (!run || run.projectId !== projectId) return { status: 404, body: { error: NOT_FOUND } };
    run.cancelled = true;
    run.reading?.cancel();
    console.log("[bim-devserver/proposals] stop asked", { runId, status: run.status });
    return { status: 200, body: { ok: true } };
  }

  /** The routes; false when the address isn't one of them. */
  handler() {
    return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
      if (!url.pathname.startsWith(PROPOSALS_ROUTE)) return false;
      const refusal = localOnlyRefusal(req, url);
      if (refusal) {
        req.resume();
        return send(res, 403, { error: refusal });
      }
      const action = url.pathname.slice(PROPOSALS_ROUTE.length);
      const projectOk = (id: string) => projectIdSchema.safeParse(id).success && this.options.servesProject(id);
      if (req.method === "GET" && action === "state") {
        const projectId = url.searchParams.get("projectId") ?? "";
        const referenceId = url.searchParams.get("referenceId") ?? "";
        if (!projectOk(projectId)) return send(res, 404, { error: "This local server doesn't serve that project." });
        if (!ID_RE.test(referenceId)) return send(res, 400, { error: "That request is missing the linked model." });
        const r = await this.state(projectId, referenceId, (url.searchParams.get("userId") ?? "").slice(0, 120).trim() || "local-user");
        return send(res, r.status, r.body);
      }
      const runMatch = action.match(/^run\/([0-9a-f-]{36})$/);
      if (req.method === "GET" && runMatch?.[1]) {
        const projectId = url.searchParams.get("projectId") ?? "";
        if (!projectOk(projectId)) return send(res, 404, { error: "This local server doesn't serve that project." });
        const r = this.progress(projectId, runMatch[1]);
        return send(res, r.status, r.body);
      }
      if (req.method !== "POST" || req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
        req.resume();
        return send(res, req.method === "GET" ? 404 : 405, { error: "No such proposals action." });
      }
      const body = await requestJson(req);
      if (body === null) return send(res, 400, { error: "That request wasn't readable. Reload the page and try again." });
      if (action === "start") {
        const input = startSchema.safeParse(body);
        if (!input.success) return send(res, 400, { error: "That request is missing what it needs (the linked model and the branch's name, up to 70 characters)." });
        if (!projectOk(input.data.projectId)) return send(res, 404, { error: "This local server doesn't serve that project." });
        const r = await this.start(input.data);
        return send(res, r.status, r.body);
      }
      if (action === "preview") {
        const input = previewSchema.safeParse(body);
        if (!input.success) return send(res, 400, { error: "That request is missing the linked model to preview. Reload the page and try again." });
        if (!projectOk(input.data.projectId)) return send(res, 404, { error: "This local server doesn't serve that project." });
        const r = await this.preview(input.data);
        return send(res, r.status, r.body);
      }
      if (action === "stop") {
        const input = stopSchema.safeParse(body);
        if (!input.success || !projectOk(input.data.projectId)) return send(res, 400, { error: "That request is missing the proposal to stop." });
        const r = this.stop(input.data.projectId, input.data.runId);
        return send(res, r.status, r.body);
      }
      return send(res, 404, { error: "No such proposals action." });
    };
  }
}
