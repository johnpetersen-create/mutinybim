// SPDX-License-Identifier: Apache-2.0
import { BCF_ARCHIVE_LIMITS, MAX_BCF_TOPICS, bcfFindingTopicPlans, bcfImportCommands, bcfImportPlan, bcfTopicPlans, readBcfFile, type BcfFindingInput, type BcfFindingTopicPlan, type BcfImportPlan, type BcfTopicPlan } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { checkBcfRead, checkBcfReferences } from "./bcf-reads";
import { onCompleteWorking, onWorking, sliceOf } from "./working";

/**
 * The script side of BCF 3.0 export (`documents.bcfTopics`, `documents.exportModel`
 * format `"bcf"`). The topics are the kernel's (`bcfTopicPlans`); the file is
 * written by the host through the `bcf` export target.
 */

/**
 * The questions a `bcf` export request carries, checked against the working
 * model now so the preview refuses what the file would: undefined for every
 * question, else each named question's id (a number is resolved to its id, so
 * renumbering after approval can't change what is sent).
 */
export function bcfQuestionsForExport(ctx: ScriptContext, questions: readonly string[] | undefined): readonly string[] | undefined {
  if (questions !== undefined && !Array.isArray(questions)) throw new ScriptRunError("questions is a list of question ids or numbers.");
  const plans = readBcfTopics(ctx, questions, "documents.exportModel (bcf)");
  if (plans.length === 0) throw new ScriptRunError("This model has no questions, so there is no BCF topic to write. Ask one first (documents.addQuestion).");
  return questions === undefined ? undefined : plans.map((p) => p.questionId);
}

export function readBcfTopics(ctx: ScriptContext, questions: readonly string[] | undefined, helper: string): readonly BcfTopicPlan[] {
  const slice = sliceOf(ctx);
  if (slice) checkBcfRead(slice, helper);
  return onWorking(ctx, helper, (model) => {
    let plans;
    try {
      plans = bcfTopicPlans(model, questions === undefined ? {} : { questions });
    } catch (err) {
      throw new ScriptRunError(err instanceof Error ? err.message : String(err));
    }
    return checkBcfReferences(slice, model, plans, helper);
  });
}

// ---------------------------------------------------------------------------
// Check findings as topics (#2273, the export's second step).

const MM_PER_FT = 304.8;

/** A finding as `checks.clashes` gives it (feet, `fix.hint`), or as the `bcf` export takes it (mm, `fixHint`). */
interface ScriptFindingLike {
  readonly id?: unknown;
  readonly rule?: unknown;
  readonly severity?: unknown;
  readonly message?: unknown;
  readonly elementIds?: unknown;
  readonly linked?: unknown;
  readonly at?: { readonly level?: unknown; readonly x_ft?: unknown; readonly y_ft?: unknown; readonly z_ft?: unknown; readonly hasPoint?: unknown };
  readonly fix?: { readonly hint?: unknown };
  readonly point?: unknown;
  readonly level?: unknown;
  readonly fixHint?: unknown;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The findings a script gives (`checks.clashes`), as the `bcf` export takes
 * them: the clash point in model millimetres (a check's legacy zero X and Y with no
 * `hasPoint` is no point), the fix hint as text. Only these fields go into the
 * request; the kernel checks each one.
 */
export function bcfFindingInputs(findings: unknown, helper: string): readonly BcfFindingInput[] {
  if (!Array.isArray(findings) || findings.length === 0) throw new ScriptRunError(`${helper}: findings is a list of 1 to ${MAX_BCF_TOPICS} check findings (checks.clashes).`);
  if (findings.length > MAX_BCF_TOPICS) throw new ScriptRunError(`${helper}: that is ${findings.length} findings; one BCF file holds at most ${MAX_BCF_TOPICS}. Send the worst first (checks.clashes lists them worst first) or filter by rule or level.`);
  return findings.map((raw: unknown, i): BcfFindingInput => {
    if (!isRecord(raw)) throw new ScriptRunError(`${helper}: finding ${i + 1} isn't a check finding. Pass findings from checks.clashes.`);
    const f = raw as ScriptFindingLike;
    const at = isRecord(f.at) ? f.at : undefined;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const [x, y, z] = [num(at?.x_ft), num(at?.y_ft), num(at?.z_ft)];
    const hasFeet = x !== undefined && y !== undefined && z !== undefined && (at?.hasPoint === true || (at?.hasPoint !== false && (x !== 0 || y !== 0)));
    const point = hasFeet ? { x: x * MM_PER_FT, y: y * MM_PER_FT, z: z * MM_PER_FT } : isRecord(f.point) ? f.point : undefined;
    const level = typeof at?.level === "string" && at.level.trim() ? at.level : typeof f.level === "string" ? f.level : undefined;
    const hint = isRecord(f.fix) && typeof f.fix.hint === "string" ? f.fix.hint : typeof f.fixHint === "string" ? f.fixHint : undefined;
    const linked = Array.isArray(f.linked)
      ? f.linked.filter(isRecord).map((l) => ({ modelId: String(l.modelId ?? ""), globalId: String(l.globalId ?? ""), name: String(l.name ?? ""), ifcClass: String(l.ifcClass ?? "") }))
      : undefined;
    return {
      id: f.id as string,
      rule: f.rule as string,
      severity: f.severity as string,
      message: f.message as string,
      elementIds: Array.isArray(f.elementIds) ? [...(f.elementIds as string[])] : (f.elementIds as string[]),
      ...(linked && linked.length > 0 ? { linked } : {}),
      ...(level !== undefined ? { level } : {}),
      ...(point !== undefined ? { point: point as { readonly x: number; readonly y: number; readonly z: number } } : {}),
      ...(hint !== undefined ? { fixHint: hint } : {}),
    };
  });
}

const FINDINGS_READ_ALL = "needs the whole model: an element it can't find must mean the model doesn't have it, not that it wasn't read. Set reads: { all: true } and run the script again.";

/** The topics the findings make on the working model, refused in words where the file would be. */
export function readBcfFindingTopics(ctx: ScriptContext, findings: unknown, helper: string): readonly BcfFindingTopicPlan[] {
  const inputs = bcfFindingInputs(findings, helper);
  return onCompleteWorking(ctx, helper, (model) => {
    try {
      return bcfFindingTopicPlans(model, inputs);
    } catch (err) {
      throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, `${helper} ${FINDINGS_READ_ALL}`);
}

/** The findings a `bcf` export request carries, checked against the working model now so the preview refuses what the file would. */
export function bcfFindingsForExport(ctx: ScriptContext, findings: unknown): readonly BcfFindingInput[] {
  const helper = "documents.exportModel (bcf)";
  readBcfFindingTopics(ctx, findings, helper);
  return bcfFindingInputs(findings, helper);
}

// ---------------------------------------------------------------------------
// Import preview (#2273): a BCF 3.0 file read back against this model.

/** At most this many characters of base64 (the script source itself is capped at 200,000). */
const MAX_BCF_BASE64_CHARS = Math.ceil((BCF_ARCHIVE_LIMITS.maxArchiveBytes * 4) / 3) + 4;
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX: ReadonlyMap<string, number> = new Map([...B64].map((c, i) => [c, i]));

/**
 * The bytes of a BCF file a script was given: a Uint8Array, base64 text, or a
 * `data:` URI carrying base64. Refused, in words, when it is none of those or
 * is bigger than a BCF file read here may be.
 */
export function bcfFileBytes(file: unknown, helper: string): Uint8Array {
  // A script-created byte view belongs to its VM realm. Preserve just the
  // selected range, not any neighbouring bytes from the backing buffer.
  if (ArrayBuffer.isView(file) && Object.prototype.toString.call(file) === "[object Uint8Array]") {
    return new Uint8Array(file.buffer, file.byteOffset, file.byteLength);
  }
  if (typeof file !== "string") throw new ScriptRunError(`${helper} reads a BCF file given as bytes (a Uint8Array), base64 text or a data: URI with base64.`);
  let text = file.trim();
  const uri = /^data:[^,]*;base64,/i.exec(text);
  if (uri) text = text.slice(uri[0].length);
  else if (text.startsWith("data:")) throw new ScriptRunError(`${helper} reads a data: URI only when it carries base64 (data:application/octet-stream;base64,...).`);
  text = text.replace(/\s+/g, "");
  if (text === "") throw new ScriptRunError(`${helper} was given an empty file. Give the BCF file's bytes or base64.`);
  if (text.length > MAX_BCF_BASE64_CHARS) throw new ScriptRunError(`${helper} reads a BCF file of at most ${BCF_ARCHIVE_LIMITS.maxArchiveBytes} bytes; this one is bigger.`);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 === 1) throw new ScriptRunError(`${helper} was given text that isn't base64. Give the BCF file's bytes or its base64.`);
  const out = new Uint8Array(Math.floor((text.replace(/=+$/, "").length * 3) / 4));
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const c of text) {
    if (c === "=") break;
    value = (value << 6) | (B64_INDEX.get(c) ?? 0);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (value >> bits) & 0xff;
    }
  }
  return out.subarray(0, at);
}

export interface BcfImportScriptOptions {
  /** The project id the exports used (absent: the model id). */
  readonly projectId?: string;
  /** `applyBcfImport` only: the topic GUIDs to apply. Absent: every topic that can be. An empty list is refused. */
  readonly topics?: readonly string[];
}

const READ_ALL = "needs the whole model: a GlobalId it can't find must mean the model doesn't have it, not that it wasn't read. Set reads: { all: true } and run the script again.";

export function previewBcfImportIn(ctx: ScriptContext, file: unknown, opts: BcfImportScriptOptions, helper: string): BcfImportPlan {
  const bytes = bcfFileBytes(file, helper);
  const projectId = opts.projectId;
  if (projectId !== undefined && (typeof projectId !== "string" || projectId.trim() === "")) throw new ScriptRunError(`${helper}: projectId is the project id the IFC and BCF exports used, as text. Leave it out to use the model id.`);
  return onCompleteWorking(ctx, helper, (model) => {
    let read;
    try {
      read = readBcfFile(bytes);
    } catch (err) {
      throw new ScriptRunError(`${helper} can't read that file: ${err instanceof Error ? err.message : String(err)}`);
    }
    return bcfImportPlan(model, read, projectId === undefined ? {} : { projectId });
  }, `${helper} ${READ_ALL}`);
}

/** Queues the plan's new questions and replies; returns what it queued and what it left, in words. */
export function applyBcfImportIn(ctx: ScriptContext, file: unknown, opts: BcfImportScriptOptions, helper: string): BcfImportApplied {
  const plan = previewBcfImportIn(ctx, file, opts, helper);
  let chosen: Set<string> | undefined;
  if (opts.topics !== undefined) {
    if (!Array.isArray(opts.topics) || opts.topics.length === 0) throw new ScriptRunError(`${helper}: name at least one topic GUID in topics, or leave topics out to apply every topic that can be.`);
    chosen = new Set(opts.topics.map((g) => String(g).trim().toLowerCase()));
    const unknown = [...chosen].filter((g) => !plan.topics.some((t) => t.topicGuid === g));
    if (unknown.length > 0) throw new ScriptRunError(`${helper}: the file has no topic ${unknown.join(", ")}. documents.previewBcfImport lists its topics.`);
  }
  const commands = bcfImportCommands(plan, () => ctx.id("q-bcf"), chosen);
  for (const c of commands) ctx.edit(c);
  const picked = plan.topics.filter((t) => !chosen || chosen.has(t.topicGuid));
  return {
    plan,
    created: picked.filter((t) => t.action === "create").map((t) => t.topicGuid),
    replies: commands.filter((c) => c.type === "reply_question").length,
    left: picked.filter((t) => t.action === "refused" || t.action === "nothing").map((t) => ({ topicGuid: t.topicGuid, why: t.why })),
  };
}

export interface BcfImportApplied {
  readonly plan: BcfImportPlan;
  /** Topic GUIDs that become new questions. */
  readonly created: readonly string[];
  /** Replies queued, on new and existing questions. */
  readonly replies: number;
  /** Topics that change nothing, or can't be applied, with why. */
  readonly left: readonly { readonly topicGuid: string; readonly why: string }[];
}
