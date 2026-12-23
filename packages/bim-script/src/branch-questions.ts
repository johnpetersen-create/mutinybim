// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { LineQuestion } from "@permitzip/bim-kernel";

/** Main ("main") or a branch, by id and name. */
export interface BranchLine {
  readonly id: string;
  readonly name: string;
}

/** What `reads.branchQuestions` brings: questions and replies on the model's other branches that this one doesn't have. */
export interface SliceBranchQuestions {
  /** Whose words these are. Repeat it wherever the words go. */
  readonly note: string;
  /** Waiting for this branch first. */
  readonly questions: readonly LineQuestion[];
  /** How many there are, including any left out of `questions`. */
  readonly total: number;
  /** Asked of this branch, or replies to what it asked, that it hasn't replied to. */
  readonly waiting: number;
  readonly branchesRead: readonly BranchLine[];
  /** Branches past the limit, too slow, or not readable by the caller. Name them in `reads.branchQuestions` to read them. */
  readonly notRead?: { readonly count: number; readonly names: readonly string[] };
}

const line = z.looseObject({ id: z.string().min(1).max(64), name: z.string().min(1).max(200) });
const count = z.number().int().min(0);
const lineQuestion: z.ZodType<LineQuestion> = z.looseObject({
  id: z.string().min(1), number: z.string(), type: z.string(), status: z.string(), text: z.string(), askOf: z.string(),
  askedBy: z.string().optional(), line, elementIds: z.array(z.string()),
  point: z.custom<LineQuestion["point"]>((v) => typeof v === "object" && v !== null && typeof (v as { levelId?: unknown }).levelId === "string").optional(),
  forThisLine: z.boolean(), onThisLine: z.boolean(), waiting: z.boolean(),
  replies: z.array(z.looseObject({ who: z.string(), did: z.string(), to: z.string().optional(), reason: z.string().optional(), text: z.string().optional(), at: z.string(), line })),
  earlierReplies: count.optional(),
});
export const sliceBranchQuestionsSchema: z.ZodType<SliceBranchQuestions> = z.looseObject({
  note: z.string(), questions: z.array(lineQuestion).max(200), total: count, waiting: count,
  branchesRead: z.array(line), notRead: z.object({ count, names: z.array(z.string()) }).optional(),
});
