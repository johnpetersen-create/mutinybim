// SPDX-License-Identifier: Apache-2.0
import { createWriteStream, existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { isCutOff } from "./ifc-complete";
import { planRequest, type CutInput } from "./ifc-plan-input";
import { z } from "zod";
import { BRANCH_SEPARATOR, isReferencePlan, modelLevels, type ModelState, type ReferencePlan, type SheetReference, type ViewElement } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { backgroundCutFor, sheetReferenceOf } from "@permitzip/bim-editor/contracts/building-model/view-background-request";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { packagePlanWorker } from "./ifc-plan-package";
import { CHILD_SHARES, execNodeWithin, ShortOfMemoryError } from "@permitzip/bim-mcp";
import { matchesRegistration } from "@permitzip/bim-mcp/linked-ifc";
import type { IfcSourceStore } from "./ifc-references";

/** `lasting`: trying again gives the same answer until the file, its placement or the view changes. */
type Skipped = { referenceId: string; label: string; reason: string; lasting?: boolean; levelChoice?: { linkId: string; level: string; options: string[] } };
type Drawn = { label: string; plan: ReferencePlan };
type WorkerFailure = { failure: "frame" | "cut" };
/** The one answer a plan worker prints: the drawn plan, why it drew none, or which step failed. */
const workerAnswerSchema: z.ZodType<Drawn | Skipped | WorkerFailure> = z.union([
  z.looseObject({ failure: z.enum(["frame", "cut"]) }),
  // `failure` and `plan` say which answer it is, so neither may ride along on another kind.
  z.looseObject({ label: z.string(), plan: z.custom<ReferencePlan>(isReferencePlan), failure: z.never().exactOptional() }),
  z.looseObject({
    referenceId: z.string(), label: z.string(), reason: z.string(), plan: z.never().exactOptional(), failure: z.never().exactOptional(),
    levelChoice: z.looseObject({ linkId: z.string(), level: z.string(), options: z.array(z.string()) }).exactOptional(),
  }),
]);
// Only these fixed strings may cross the worker boundary. Never forward subprocess errors.
/** Why one linked file is left out of a plan while the others are drawn. */
const fileMessages = {
  frame: "Could not verify the linked IFC placement. Check its units, levels and placed geometry.",
  cut: "Could not cut the linked IFC plan. Check the storey and view range.",
  output: "The linked plan worker reached its output limit. Reduce the linked detail or view range and retry.",
  cutOff: "This file is incomplete. Upload it again.",
  size: "The file is over 150 MiB, the most one plan can read.",
  timeout: "The linked plan worker reached its time limit. Reduce the linked detail or view range and retry.",
  unread: "The file could not be read. Check that it opens as an IFC file, or retry.",
  unreached: "The file was not reached, because two others took too long. Hide those in the view and retry.",
};
type FileFailure = keyof typeof fileMessages;
const MAY_PASS: ReadonlySet<FileFailure> = new Set(["timeout", "unread", "unreached"]);
/** Why the whole request is refused. */
const planMessages = {
  busy: "The linked plan renderer is busy. Wait for a running cut to finish and retry.",
  memory: "The server is short of memory for this linked plan right now. Retry in a minute.",
  count: "Plan rendering supports up to 8 linked IFC files per model. Review the active links.",
  bytes: "The visible IFC files exceed 150 MiB for this plan. Hide unneeded links in the view and retry.",
  copy: "Linked plans are drawn on Main or on an open proposal you can edit, with every copy up to Main an open proposal.",
  connection: "This connection can't read linked plans. Use a web assistant.",
};
export class PlanCutFailure extends Error {
  constructor(readonly phase: keyof typeof planMessages) {
    super(planMessages[phase]);
  }
  /** The caller may not read any linked plan here, whatever the view asks for. */
  get notAdmitted(): boolean { return this.phase === "copy" || this.phase === "connection"; }
}
type Allowed = () => Promise<boolean>;
const PLAN_BYTES = 150 * 1024 ** 2;
/** Files that never finish, in one request, before the rest are left unopened. */
const SLOW_FILES = 2;
// Absorb a sheet opening several views together without starting more IFC workers.
const PLAN_SLOTS = 2;
const MAX_WAITING = 16;
const WAIT_MS = 15_000;

/** How a worker that gave no answer ended. Anything else is this host's own failure and is thrown. */
function workerFailure(error: unknown): FileFailure | "memory" {
  if (error instanceof ShortOfMemoryError) return "memory";
  if (typeof error !== "object" || error === null) throw error;
  const { code, killed, signal } = error as { readonly code?: unknown; readonly killed?: unknown; readonly signal?: unknown };
  if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "output";
  if (killed && signal === "SIGKILL") return "timeout";
  // Nothing here sent that signal, so the system did, to get its memory back.
  if (signal === "SIGKILL") return "memory";
  // It started and died on the file: a number is its exit code, a signal is how it crashed.
  if (typeof code === "number" || typeof signal === "string") return "unread";
  throw error;
}
const imageWorker = fileURLToPath(new URL("./ifc-plan-worker.mjs", import.meta.url));

/** Cut the current source, never a caller-selected object or a box from the clash index. */
export function hostedPlans(list: (model: string) => Promise<readonly IfcReference[]>,
  uploads: IfcSourceStore, placement: (a: IfcReference["adjustment"]) => number[][] | null, { workerMs = 45_000 } = {}) {
  let active = 0;
  const waiting = new Set<() => void>();
  function waitForSlot(): Promise<boolean> {
    return new Promise(resolve => {
      const admit = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        waiting.delete(admit);
        resolve(false);
      }, WAIT_MS);
      waiting.add(admit);
    });
  }
  return async (model: string, input: unknown, allowed: Allowed, expected?: readonly string[]) => {
    const cut = planRequest.parse(input);
    // Files are registered on Main. A copy's own id would match none and read as "nothing linked".
    if (model.includes(BRANCH_SEPARATOR)) throw new Error("Cut a copy's linked plans from its Main model.");
    if (!await allowed()) throw new Error("Plan unavailable.");
    const queued = active >= PLAN_SLOTS;
    if (!queued) active++;
    else if (waiting.size >= MAX_WAITING || !await waitForSlot()) {
      if (!await allowed()) throw new Error("Plan unavailable.");
      throw new PlanCutFailure("busy");
    }
    try {
      // Neither the grant nor the link registration is a snapshot from before the wait.
      if (queued && !await allowed()) throw new Error("Plan unavailable.");
      const refs = await list(model);
      if (expected && !matchesRegistration(model, refs, expected)) throw new Error("Plan changed.");
      if (refs.length > 8) {
        if (!await allowed()) throw new Error("Plan unavailable.");
        throw new PlanCutFailure("count");
      }
      const backgrounds: Drawn[] = [], skipped: Skipped[] = [];
      let failure: keyof typeof planMessages | undefined;
      let slow = 0;
      const leaveOut = (ref: IfcReference, why: FileFailure) => {
        skipped.push({ referenceId: ref.id, label: ref.label, reason: fileMessages[why], ...(MAY_PASS.has(why) ? {} : { lasting: true }) });
      };
      // Admit the entire visible cut before opening any source. A worker on an
      // earlier link must not hide a known aggregate limit or do needless work.
      const visible = refs.filter(ref => !cut.excludeReferenceIds?.includes(ref.id)).map(ref => {
        const v = ref.versions.find(v => v.id === ref.currentVersionId);
        if (!v) throw new Error("Plan unavailable.");
        return { ref, v };
      });
      const fits = ({ v }: { v: { bytes: number } }) => v.bytes <= PLAN_BYTES;
      if (visible.filter(fits).reduce((sum, { v }) => sum + v.bytes, 0) > PLAN_BYTES) failure = "bytes";
      for (const { ref, v } of visible) {
        if (failure) break;
        if (!fits({ v }) || slow >= SLOW_FILES) {
          leaveOut(ref, fits({ v }) ? "unreached" : "size");
          continue;
        }
        if (!await allowed()) throw new Error("Plan unavailable.");
        const upload = await uploads.find(model, v.fileId, "edit");
        if (!upload?.committed || upload.category !== "ifc" || upload.model_id !== model || upload.id !== v.fileId || upload.size_bytes !== v.bytes)
          throw new Error("Missing IFC.");
        const folder = await mkdtemp(join(tmpdir(), "mutiny-plan-"));
        try {
          const file = join(folder, "model.ifc");
          const source = await uploads.open(upload);
          if (!source) throw new Error("Missing IFC.");
          await pipeline(Readable.fromWeb(source.body as NodeReadableStream<Uint8Array>), createWriteStream(file, { flags: "wx" }));
          if ((await stat(file)).size !== v.bytes || !await allowed()) throw new Error("Plan unavailable.");
          // The reader draws whatever such a file still holds, so the plan would look right with objects missing.
          if (await isCutOff(file)) {
            leaveOut(ref, "cutOff");
            continue;
          }
          const discipline = ref.disciplines[0] ?? "other";
          const spec: CutInput = { id: ref.id, label: ref.label, cut, placement: placement(ref.adjustment),
            discipline };
          const worker = existsSync(imageWorker) ? imageWorker : await packagePlanWorker(folder);
          const output = await execNodeWithin(CHILD_SHARES.linkedPlan,
            ["--max-old-space-size=1536", worker, file, JSON.stringify(spec)], {
              timeout: workerMs, maxBuffer: 12 * 1024 ** 2, env: { PATH: process.env.PATH, TMPDIR: folder },
            }).catch(workerFailure);
          if (output === "memory") { failure = output; break; }
          if (typeof output === "string") {
            if (output === "timeout") slow++;
            leaveOut(ref, output);
            continue;
          }
          const answer = workerAnswerSchema.safeParse(JSON.parse(output.stdout));
          if (!answer.success) throw new Error("Invalid drawing.");
          const result = answer.data;
          if ("failure" in result) leaveOut(ref, result.failure);
          else if ("plan" in result) {
            if (result.plan.id !== ref.id) throw new Error("Invalid drawing.");
            backgrounds.push(result);
          } else skipped.push({ ...result, lasting: true });
        } finally { await rm(folder, { recursive: true, force: true }); }
      }
      if (!await allowed() || JSON.stringify(refs) !== JSON.stringify(await list(model)) || !await allowed()) throw new Error("Plan changed.");
      if (failure) throw new PlanCutFailure(failure);
      return { backgrounds, skipped };
    } finally {
      // Hand the slot straight to the oldest waiter. A new request cannot jump the queue.
      const next = waiting.values().next().value;
      if (next) {
        waiting.delete(next);
        next();
      } else active--;
    }
  };
}

export type HostedPlans = ReturnType<typeof hostedPlans>;
/** `onMissing` hears which files a picture leaves out. Without it, as for a PDF, a missing file refuses the plan: no sheet may lack one silently. */
export async function scriptPlans(model: ModelState, views: readonly ViewElement[], read: HostedPlans, allowed: Allowed, onMissing?: (words: string) => void) {
  const result: Record<string, readonly SheetReference[]> = {};
  const levels = modelLevels(model);
  const byCut = new Map<string, { references: readonly SheetReference[]; missing: string }>();
  for (const view of views) {
    // In the model's own scope: its add-ons' disciplines and systems go with the request.
    const cut = withModelStatePacks(model, () => backgroundCutFor(view, levels, [], { elements: model.elements }));
    if (cut?.kind !== "plan") continue;
    const key = JSON.stringify(cut);
    let drawn = byCut.get(key);
    if (!drawn) {
      if (byCut.size >= 8) throw new Error("These views need more than 8 different linked plans. Each different level, view range or Show only choice needs its own. Ask for fewer views at a time, or give views of the same level the same Show only.");
      // Process failures can include the command line, local paths and user-supplied linked file labels.
      const answer = await read(model.modelId, cut, allowed).catch((error: unknown) => {
        if (error instanceof PlanCutFailure) throw error;
        throw new Error("The linked plan is unavailable. Check access and the current IFC revision before retrying.");
      });
      drawn = {
        references: answer.backgrounds.map(b => sheetReferenceOf(b.plan)),
        missing: answer.skipped.map(s =>
          `"${s.label.slice(0, 400)}": ${s.reason}${s.levelChoice?.options.length ? " Choose it in the view's properties." : ""}`).join(" "),
      };
      byCut.set(key, drawn);
    }
    if (drawn.missing) {
      const missing = `Linked files missing from "${view.name}": ${drawn.missing}`;
      if (!onMissing || !drawn.references.length) throw new Error(`${missing} To go on without a file, hide it in the view.`);
      onMissing(missing);
    }
    result[view.id] = drawn.references;
  }
  return result;
}
