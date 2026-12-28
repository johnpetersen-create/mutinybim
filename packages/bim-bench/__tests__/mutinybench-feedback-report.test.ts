/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { pairedFeedbackReport } from "../src/feedback-report";
import { readAgentReport } from "../src/command";

const pin = (marker: string) => "sha512:" + marker.repeat(128);
const green = { checked: 1, redlines: 0, notChecked: 0 };
const life = { checked: 3, redlines: 0, notChecked: 0 };

function fixture() {
  const identity = { caseId: "example-door-A", repeat: 1, requestDigest: pin("a"), startModelDigest: pin("b"), checkSetDigest: pin("c") };
  const inventory = { life_safety: 3, code: 1, coordination: 1, cosmetic: 1 };
  const plan = { studyId: "synthetic-paired-study", model: "synthetic-adapter", runnerCommit: "1".repeat(40),
    contextDigest: pin("d"), scorerDigest: pin("e"), usageBasis: "disjoint-synthetic-v1",
    fullPolicyDigest: pin("f"), tersePolicyDigest: pin("0"), pairs: [{ ...identity, inventory }] };
  const score = { source: "outside_session", scorerDigest: plan.scorerDigest, resultDigest: pin("1"), gradeReceiptDigest: pin("2"), invariants: "pass",
    tiers: { life_safety: { ...life }, code: { ...green }, coordination: { ...green }, cosmetic: { ...green } } };
  const full = { ...identity, arm: "full", contextDigest: plan.contextDigest, usageBasis: plan.usageBasis, feedbackPolicyDigest: plan.fullPolicyDigest,
    tokens: { freshInput: 110, cacheRead: 30, cacheWrite: 20, output: 61 }, score };
  const terse = { ...full, arm: "terse", feedbackPolicyDigest: plan.tersePolicyDigest,
    tokens: { freshInput: 85, cacheRead: 27, cacheWrite: 0, output: 55 },
    score: { ...structuredClone(score), resultDigest: pin("3"), gradeReceiptDigest: pin("4") } };
  return { format: "mutinybench-feedback-study/v1", plan, runs: [full, terse] };
}

test("matches the two arms and shows outcomes before distinct token deltas", () => {
  const input = fixture();
  const report = pairedFeedbackReport(input);
  expect(report).toMatchObject({
    basis: { planDigest: expect.stringMatching(/^sha512:[a-f0-9]{128}$/) },
    summary: { planned: 1, matchedOutcomePairs: 1, eligibleTokenPairs: 1, pairsWithOutcomeBlockers: 0 },
    pairs: [{ outcome: "comparable_outcomes", tiers: { life_safety: { full: life, terse: life, unresolvedDelta: 0 } },
      tokens: { terseMinusFull: { freshInput: -25, cacheRead: -3, cacheWrite: -20, output: -6 } } }],
  });
  expect(pairedFeedbackReport({ ...input, runs: [...input.runs].reverse() })).toEqual(report);
  expect(JSON.stringify(report)).not.toContain("tokens_per_issue");
});

test("halts interpretation for missing inputs or severe redlines even when tokens fall", () => {
  const input = fixture(), [full, terse] = input.runs;
  terse!.score.tiers.life_safety = { checked: 2, redlines: 0, notChecked: 1 };
  expect(pairedFeedbackReport(input).pairs[0]).toMatchObject({ outcome: "life_safety_not_clear", tokens: { terseMinusFull: null } });
  terse!.score.tiers.life_safety = { ...life };
  terse!.score.tiers.code = { ...green, redlines: 1 };
  expect(pairedFeedbackReport(input).pairs[0]).toMatchObject({ outcome: "more_redlines", tokens: { terseMinusFull: null } });
  terse!.score.tiers.code = { checked: 0, redlines: 0, notChecked: 1 };
  expect(pairedFeedbackReport(input).pairs[0]).toMatchObject({ outcome: "lost_check_coverage", tokens: { terseMinusFull: null } });
  terse!.score.invariants = "fail";
  expect(pairedFeedbackReport(input).pairs[0]).toMatchObject({ outcome: "invariants_not_clear", tokens: { terseMinusFull: null } });
  expect(pairedFeedbackReport({ ...input, runs: [full] }).pairs[0]).toMatchObject({ outcome: "missing_arm", tokens: { terse: null, terseMinusFull: null } });
  expect(pairedFeedbackReport({ ...input, runs: [full, { ...terse, score: null }] }).pairs[0]).toMatchObject({ outcome: "awaiting_external_grade" });
});

test("rejects cross-run drift, duplicate pairs, wrong policy and omitted inventory", () => {
  const input = fixture(), [full, terse] = input.runs;
  for (const field of ["startModelDigest", "requestDigest", "checkSetDigest", "contextDigest", "feedbackPolicyDigest"] as const) {
    expect(() => pairedFeedbackReport({ ...input, runs: [full, { ...terse, [field]: pin("9") }] })).toThrow("match the retained pair plan");
  }
  expect(() => pairedFeedbackReport({ ...input, runs: [full, { ...terse, usageBasis: "inclusive-counter" }] })).toThrow("match the retained pair plan");
  expect(() => pairedFeedbackReport({ ...input, runs: [full, { ...terse, score: { ...terse!.score, scorerDigest: pin("9") } }] })).toThrow("match the retained pair plan");
  expect(() => pairedFeedbackReport({ ...input, runs: [full, { ...terse, score: { ...terse!.score, source: "inside_session" } }] })).toThrow("Invalid paired feedback data");
  expect(() => pairedFeedbackReport({ ...input, runs: [full, full] })).toThrow("distinct, planned pair arm");
  terse!.score.tiers.life_safety = { checked: 2, redlines: 0, notChecked: 0 };
  expect(() => pairedFeedbackReport(input)).toThrow("omitted or added checks");
  expect(() => pairedFeedbackReport({ ...input, plan: { ...input.plan, fullPolicyDigest: "sha1:" + "1".repeat(40) } })).toThrow("Invalid paired feedback data");
});

test("checks the inventory of each available grade even when its peer is missing or ungraded", () => {
  const input = fixture(), [full, terse] = input.runs;
  full!.score.tiers.life_safety = { checked: 2, redlines: 0, notChecked: 0 };
  expect(() => pairedFeedbackReport({ ...input, runs: [full] })).toThrow("omitted or added checks");
  expect(() => pairedFeedbackReport({ ...input, runs: [full, { ...terse, score: null }] })).toThrow("omitted or added checks");
  terse!.score.tiers.code = { checked: 1, redlines: 0, notChecked: 1 };
  expect(() => pairedFeedbackReport({ ...input, runs: [terse] })).toThrow("omitted or added checks");
});

test("checks no aggregate input or partial cache values are silently turned into disjoint counts", () => {
  function usage(value: object) {
    return readAgentReport({ stdout: "", replyFile: null, usageFile: JSON.stringify(value) }).usage;
  }
  expect(usage({ input_tokens: 110, output_tokens: 61, token_breakdown: { freshInput: 90, cacheRead: 20, cacheWrite: 0 } }))
    .toEqual({ input_tokens: 110, output_tokens: 61 });
  expect(usage({ usage: { token_breakdown: { freshInput: 0, cacheRead: 100, cacheWrite: 0, output: 60 } } }))
    .toEqual({ token_breakdown: { freshInput: 0, cacheRead: 100, cacheWrite: 0, output: 60 } });
  const input = fixture(), [full, terse] = input.runs;
  expect(pairedFeedbackReport({ ...input, runs: [full, { ...terse, tokens: null }] }).pairs[0]).toMatchObject({
    outcome: "comparable_outcomes", tokens: { terse: null, terseMinusFull: null },
  });
});
