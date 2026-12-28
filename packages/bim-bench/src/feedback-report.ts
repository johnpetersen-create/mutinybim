// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import { CONTENT_DIGEST_RE } from "@permitzip/bim-kernel";
import { stableJson } from "./fingerprint";
import { feedbackTokenKeys, readFeedbackTokenCounts } from "./feedback-tokens";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/u);
const digest = z.string().regex(CONTENT_DIGEST_RE);
const nat = z.number().int().min(0).max(100_000_000);
const tierNames = ["life_safety", "code", "coordination", "cosmetic"] as const;
const tier = z.strictObject({ checked: nat, redlines: nat, notChecked: nat }).refine((value) => value.redlines <= value.checked);
const inventory = z.strictObject({ life_safety: nat, code: nat, coordination: nat, cosmetic: nat });
const scores = z.strictObject({ life_safety: tier, code: tier, coordination: tier, cosmetic: tier });
const tokenSchema = z.strictObject({ freshInput: nat, cacheRead: nat, cacheWrite: nat, output: nat });
const pairIdentity = { caseId: id, repeat: z.number().int().min(1).max(1_000), requestDigest: digest, startModelDigest: digest, checkSetDigest: digest };
const plannedPair = z.strictObject({ ...pairIdentity, inventory });
const arm = z.strictObject({
  ...pairIdentity, arm: z.enum(["full", "terse"]), contextDigest: digest, feedbackPolicyDigest: digest,
  usageBasis: id, tokens: tokenSchema.nullable(),
  score: z.strictObject({ source: z.literal("outside_session"), scorerDigest: digest, resultDigest: digest, gradeReceiptDigest: digest,
    invariants: z.enum(["pass", "fail", "not_checked"]), tiers: scores }).nullable(),
});
const studySchema = z.strictObject({
  format: z.literal("mutinybench-feedback-study/v1"),
  plan: z.strictObject({
    studyId: id, model: id, runnerCommit: z.string().regex(/^[a-f0-9]{40}$/u), contextDigest: digest, scorerDigest: digest,
    usageBasis: id, fullPolicyDigest: digest, tersePolicyDigest: digest,
    pairs: z.array(plannedPair).min(1).max(500),
  }),
  runs: z.array(arm).max(1_000),
});
type Run = z.output<typeof arm>;
type Pair = z.output<typeof plannedPair>;
const pairKey = ({ caseId, repeat }: Pick<Pair, "caseId" | "repeat">) => JSON.stringify([caseId, repeat]);
const sortText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const pinned = (value: object) => "sha512:" + createHash("sha512").update(stableJson(value)).digest("hex");
const unresolved = (score: NonNullable<Run["score"]>, tier: typeof tierNames[number]) =>
  score.tiers[tier].redlines + score.tiers[tier].notChecked;

function evaluated(full: Run, terse: Run, pair: Pair) {
  const fullScore = full.score, terseScore = terse.score;
  if (!fullScore || !terseScore) return { state: "awaiting_external_grade" as const, tiers: null };
  const tiers = Object.fromEntries(tierNames.map((name) => [name, {
    full: fullScore.tiers[name], terse: terseScore.tiers[name], unresolvedDelta: unresolved(terseScore, name) - unresolved(fullScore, name),
  }]));
  const state = fullScore.invariants !== "pass" || terseScore.invariants !== "pass" ? "invariants_not_clear" as const
    : pair.inventory.life_safety === 0 ? "no_life_safety_coverage" as const
    : unresolved(fullScore, "life_safety") || unresolved(terseScore, "life_safety") ? "life_safety_not_clear" as const
    : tierNames.some((name) => terseScore.tiers[name].notChecked > fullScore.tiers[name].notChecked) ? "lost_check_coverage" as const
    : tierNames.some((name) => terseScore.tiers[name].redlines > fullScore.tiers[name].redlines) ? "more_redlines" as const
    : "comparable_outcomes" as const;
  return { state, tiers };
}

/**
 * Report a matched feedback pilot using retained external grading metadata.
 * Does not execute a task, inspect traces, run a hidden scorer or authenticate that a grader ran.
 */
export function pairedFeedbackReport(value: unknown) {
  const parsed = studySchema.safeParse(value);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.map(String).join(".") || "study";
    throw new Error(`Invalid paired feedback data at ${field}. Use the documented metadata-only format.`);
  }
  const { plan, runs } = parsed.data;
  if (plan.fullPolicyDigest === plan.tersePolicyDigest) throw new Error("Retain two distinct feedback policies.");
  const byPair = new Map<string, Pair>();
  const byArm = new Map<string, Run>();
  for (const pair of plan.pairs) {
    const key = pairKey(pair);
    if (byPair.has(key)) throw new Error("Give each planned case and repetition once.");
    byPair.set(key, pair);
  }
  for (const run of runs) {
    const key = pairKey(run), pair = byPair.get(key), armKey = key + run.arm;
    if (!pair || byArm.has(armKey)) throw new Error("Each run must fill one distinct, planned pair arm.");
    const policy = run.arm === "full" ? plan.fullPolicyDigest : plan.tersePolicyDigest;
    if (run.contextDigest !== plan.contextDigest || run.feedbackPolicyDigest !== policy || run.usageBasis !== plan.usageBasis ||
      run.requestDigest !== pair.requestDigest || run.startModelDigest !== pair.startModelDigest || run.checkSetDigest !== pair.checkSetDigest ||
      (run.score && run.score.scorerDigest !== plan.scorerDigest)) {
      throw new Error("Run context, policy, task, starting model and grader must match the retained pair plan.");
    }
    if (run.score) {
      for (const name of tierNames) {
        const counts = run.score.tiers[name];
        if (counts.checked + counts.notChecked !== pair.inventory[name]) {
          throw new Error("An external grade omitted or added checks relative to the retained case inventory.");
        }
      }
    }
    byArm.set(armKey, run);
  }
  const ordered = [...byPair.entries()].sort(([, a], [, b]) => sortText(a.caseId, b.caseId) || a.repeat - b.repeat);
  const pairs = ordered.map(([key, pair]) => {
    const full = byArm.get(key + "full"), terse = byArm.get(key + "terse");
    const result = full && terse ? evaluated(full, terse, pair) : { state: "missing_arm" as const, tiers: null };
    const f = readFeedbackTokenCounts(full?.tokens), t = readFeedbackTokenCounts(terse?.tokens);
    const delta = f && t && result.state === "comparable_outcomes"
      ? Object.fromEntries(feedbackTokenKeys.map((metric) => [metric, t[metric] - f[metric]])) : null;
    return { caseId: pair.caseId, repeat: pair.repeat, requestDigest: pair.requestDigest, startModelDigest: pair.startModelDigest,
      checkSetDigest: pair.checkSetDigest, inventory: pair.inventory, outcome: result.state, tiers: result.tiers,
      grading: { full: full?.score ?? null, terse: terse?.score ?? null },
      tokens: { full: f, terse: t, terseMinusFull: delta } };
  });
  const comparable = pairs.filter((pair) => pair.outcome === "comparable_outcomes").length;
  return { format: "mutinybench-feedback-report/v1" as const, basis: {
    studyId: plan.studyId, model: plan.model, runnerCommit: plan.runnerCommit, contextDigest: plan.contextDigest, usageBasis: plan.usageBasis,
    scorerDigest: plan.scorerDigest, fullPolicyDigest: plan.fullPolicyDigest, tersePolicyDigest: plan.tersePolicyDigest,
    planDigest: pinned({ ...plan, pairs: ordered.map(([, pair]) => pair) }),
  }, summary: { planned: pairs.length, matchedOutcomePairs: comparable,
    eligibleTokenPairs: pairs.filter((pair) => pair.tokens.terseMinusFull !== null).length,
    pairsWithOutcomeBlockers: pairs.length - comparable },
    pairs,
    limitations: ["The input declares the external grade and invariants. This report does not verify how the scorer ran or enforce what an agent could see.",
      "Each outcome and all four token counters are shown separately. No tokens-per-cleared-issue ratio, percentage or release gate is inferred."],
  };
}
