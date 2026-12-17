import { CONTENT_DIGEST_RE, canonicalJson, designOptionBriefProblem, designOptionBriefDigest, payloadDigest, utf8Bytes } from "@permitzip/bim-kernel";
import { z } from "zod";
import { optionBaseId, optionBranchId, savedOptionVersion } from "./saved-design-option-identity";
import type { SyncClient } from "../client";
import { readSavedDesignOptions, type SavedDesignOptionsSpec } from "./saved-design-options";

type Reader = Pick<SyncClient, "confirmedModel" | "request">;
type VerifiedReview = Extract<Awaited<ReturnType<typeof readSavedDesignOptions>>, { state: "review" }>;

const text = (max: number) => z.string().min(1).max(max).refine((value) => value.trim().length > 0);
const taggedDigest = z.string().regex(CONTENT_DIGEST_RE);
const recipeSchema = z.strictObject({ id: text(120), version: text(64), constraintPolicy: text(160) });
// The kernel owns the limits for native IDs and labels in both live and retained briefs.
const briefSchema = z.strictObject({
  title: z.string(), sources: z.array(z.string()).max(12), envelopeId: z.string(),
  levelIds: z.array(z.string()).max(8).optional(),
  program: z.array(z.strictObject({ id: z.string(), label: z.string(),
    minimumArea: z.strictObject({ kind: z.literal("area"), value: z.number().positive() }),
    priority: z.enum(["required", "preferred"]), retainOutline: z.boolean().optional() })).min(1).max(24),
}).refine((brief) => designOptionBriefProblem(brief) === null);
const receiptBody = z.strictObject({
  format: z.literal("mutiny.native-option-batch.v1"),
  round: text(160),
  baseModelId: optionBaseId,
  frozenBase: savedOptionVersion,
  brief: briefSchema,
  briefDigest: taggedDigest,
  recipe: recipeSchema,
  options: z.array(z.strictObject({ branchId: optionBranchId, title: text(160), saved: savedOptionVersion })).min(2).max(6),
});
const receiptSchema = receiptBody.extend({ digest: taggedDigest });
const maxChars = 32_768;

export type SavedDesignOptionRecipe = z.infer<typeof recipeSchema>;
export type SavedDesignOptionBatchReceipt = z.infer<typeof receiptSchema>;
const digestOf = (value: unknown) => payloadDigest(utf8Bytes(canonicalJson(value)));
const stop = (reason: string) => ({ state: "not_reviewed" as const, reason });
const hasOutlines = (evidence: VerifiedReview["outlineEvidence"]) => evidence.status === "measured" &&
  !!evidence.basis.envelope && evidence.basis.frame !== null && evidence.program.every((row) => row.shape !== null);

/** Parse and check the catalog receipt content only. This does not authorize or verify native history. */
export function decodeSavedDesignOptionBatch(serialized: string): SavedDesignOptionBatchReceipt | null {
  if (serialized.length > maxChars) return null;
  try {
    const parsed = receiptSchema.safeParse(JSON.parse(serialized));
    if (!parsed.success) return null;
    const { digest, ...body } = parsed.data;
    if (digest !== digestOf(body) || body.briefDigest !== designOptionBriefDigest(body.brief) ||
      new Set(body.options.map(({ branchId }) => branchId)).size !== body.options.length) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

/** Seal references for caller-owned storage. Never writes to the model, a branch, or a shared catalog. */
export async function prepareSavedDesignOptionBatch(
  base: Reader, readers: ReadonlyMap<string, Reader>, spec: SavedDesignOptionsSpec,
  run: { readonly round: string; readonly recipe: SavedDesignOptionRecipe },
): Promise<{ readonly state: "prepared"; readonly receipt: SavedDesignOptionBatchReceipt; readonly serialized: string } | ReturnType<typeof stop>> {
  const shape = z.strictObject({ round: text(160), recipe: recipeSchema, brief: briefSchema }).safeParse({ ...run, brief: spec.brief });
  if (!shape.success) return stop("Name the round and recipe and supply a valid typed brief without extra fields.");
  const report = await readSavedDesignOptions(base, readers, { ...spec, brief: shape.data.brief });
  if (report.state !== "review" || !hasOutlines(report.outlineEvidence) || !report.briefDigest) {
    return stop("The base version or typed brief could not be verified.");
  }
  const options = report.options.flatMap((option) => option.state === "reviewed" && hasOutlines(option.outlineEvidence)
    ? [{ branchId: option.branchId, title: option.title, saved: option.saved }] : []);
  if (options.length !== spec.options.length) return stop("Every option and its selected outlines must be read from its exact authorized native branch and saved version.");
  const checked = receiptBody.safeParse({ format: "mutiny.native-option-batch.v1", round: shape.data.round, baseModelId: spec.baseModelId,
    frozenBase: report.base, brief: shape.data.brief, briefDigest: report.briefDigest, recipe: shape.data.recipe, options });
  if (!checked.success) return stop("The option batch contains an invalid pin.");
  const receipt = { ...checked.data, digest: digestOf(checked.data) };
  const serialized = canonicalJson(receipt) + "\n";
  if (serialized.length > maxChars) return stop("The option batch is too large to retain.");
  return { state: "prepared", receipt, serialized };
}

/** A local receipt is not a permission grant. Reopen through the exact authorized history every time. */
export async function reopenSavedDesignOptionBatch(
  base: Reader, readers: ReadonlyMap<string, Reader>, serialized: string,
): Promise<{ readonly state: "reopened"; readonly receipt: SavedDesignOptionBatchReceipt; readonly review: VerifiedReview } | ReturnType<typeof stop>> {
  const receipt = decodeSavedDesignOptionBatch(serialized);
  if (!receipt) return stop("This is not an intact supported native option batch receipt.");
  const review = await readSavedDesignOptions(base, readers, receipt);
  if (review.state !== "review" || !hasOutlines(review.outlineEvidence) ||
    review.briefDigest !== receipt.briefDigest || review.base.savedBy !== receipt.frozenBase.savedBy ||
    review.options.some((option, i) => option.state !== "reviewed" || !hasOutlines(option.outlineEvidence) ||
      option.saved.savedBy !== receipt.options[i]!.saved.savedBy)) {
    return stop("The exact authorized base, brief or option histories could not be revalidated.");
  }
  return { state: "reopened", receipt, review };
}

type Drift = "base" | "brief" | "recipe" | "constraint_policy";
type Replay =
  | { readonly state: "not_compared"; readonly reason: string }
  | { readonly state: "different_input"; readonly changed: readonly Drift[] }
  | { readonly state: "same_options" | "same_input_new_options" | "same_input_overlapping_options"; readonly sharedOptions: number };

const stopConflictingActors = (): Replay => ({
  state: "not_compared", reason: "The receipts disagree on who saved the same version. Reopen both against authorized history.",
});

/** Classifies saved receipts without reading their geometry or asserting how their options were made. */
export function compareSavedDesignOptionBatches(left: string, right: string): Replay {
  const a = decodeSavedDesignOptionBatch(left), b = decodeSavedDesignOptionBatch(right);
  if (!a || !b) return { state: "not_compared", reason: "Compare two intact supported native option batch receipts." };
  const changed: Drift[] = [];
  if (a.baseModelId !== b.baseModelId || a.frozenBase.versionId !== b.frozenBase.versionId || a.frozenBase.revision !== b.frozenBase.revision) changed.push("base");
  else if (a.frozenBase.savedBy !== b.frozenBase.savedBy) return stopConflictingActors();
  if (a.briefDigest !== b.briefDigest) changed.push("brief");
  if (a.recipe.id !== b.recipe.id || a.recipe.version !== b.recipe.version) changed.push("recipe");
  if (a.recipe.constraintPolicy !== b.recipe.constraintPolicy) changed.push("constraint_policy");
  if (changed.length) return { state: "different_input", changed };
  const key = ({ branchId, saved }: SavedDesignOptionBatchReceipt["options"][number]) =>
    canonicalJson([branchId, saved.versionId, saved.revision]);
  const prior = new Map(a.options.map((option) => [key(option), option.saved.savedBy]));
  let sharedOptions = 0;
  for (const option of b.options) {
    const actor = prior.get(key(option));
    if (actor === undefined) continue;
    if (actor !== option.saved.savedBy) return stopConflictingActors();
    sharedOptions++;
  }
  return { state: sharedOptions === 0 ? "same_input_new_options" :
    sharedOptions === a.options.length && sharedOptions === b.options.length ? "same_options" : "same_input_overlapping_options", sharedOptions };
}
