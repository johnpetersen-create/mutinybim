/**
 * Which script run a waiting request is for, so that saving one closes its
 * older previews. Kept in the approval row, written by this server only.
 *
 * Two requests are the same work when the same assistant connection asked
 * for the same person, on the same model or branch, with the same script,
 * values, area and selection (the preview hash covers those four). Only the
 * revision they were previewed on differs.
 */
import { z } from "zod";
import { approvalPlanEvidence } from "./approval-plan";

export interface ApprovalWork {
  readonly format: "script-work/v1";
  /** The script, its values, area and selection, as one hash. */
  readonly work: string;
  /** The assistant connection that asked. */
  readonly recipientGrant: string;
  readonly baseRevision: number;
}

/** Why a waiting request closed without an answer: a newer preview of the same work was saved as this revision. */
export interface SavedByNewer {
  readonly format: "script-saved-by-newer/v1";
  readonly revision: number;
}

const workFields = z.looseObject({ work: z.string().min(1), recipientGrant: z.string().min(1), baseRevision: z.int().nonnegative() });
const savedByNewerShape: z.ZodType<SavedByNewer> = z.looseObject({ format: z.literal("script-saved-by-newer/v1"), revision: z.int().positive() });

/** From a waiting plan, or from what is left of it once approved. Undefined when the request never said (an older row, or no plan). */
export function approvalWork(landing: unknown): ApprovalWork | undefined {
  const kept = typeof landing === "object" && landing !== null && "format" in landing && landing.format === "script-work/v1";
  const read = kept || approvalPlanEvidence(landing) ? workFields.safeParse(landing).data : undefined;
  return read && { format: "script-work/v1", work: read.work, recipientGrant: read.recipientGrant, baseRevision: read.baseRevision };
}

export function savedByNewer(landing: unknown): SavedByNewer | undefined {
  return savedByNewerShape.safeParse(landing).data;
}

/** Whether `saved`, now in the model as `revision`, was a newer preview of what `older` asks for. */
export function supersedes(saved: ApprovalWork, revision: number, older: ApprovalWork | undefined): boolean {
  return older !== undefined && older.work === saved.work && older.recipientGrant === saved.recipientGrant &&
    older.baseRevision <= saved.baseRevision && saved.baseRevision < revision;
}

export function savedByNewerWords(revision: number): string {
  return `Already saved as Rev ${revision}, from a newer preview of the same script. There is nothing left to approve here.`;
}

const savedAnswer = z.looseObject({ status: z.literal("saved"), revision: z.int().positive() });

/** The revision an answer says it saved; undefined unless the answer says so itself. */
export function savedRevision(result: unknown): number | undefined {
  const text = z.looseObject({ content: z.array(z.looseObject({ text: z.string().optional() })) }).safeParse(result).data?.content[0]?.text;
  if (!text?.trimStart().startsWith("{")) return undefined;
  try {
    return savedAnswer.safeParse(JSON.parse(text)).data?.revision;
  } catch {
    return undefined;
  }
}
