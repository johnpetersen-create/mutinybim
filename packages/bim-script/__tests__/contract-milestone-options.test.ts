// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { cost } from "../src";

const cite = (id: string, c: string) => ({ id, revision: "1", digest: "sha384:" + c.repeat(96) });
const plan = { scopeId: "pump", contract: cite("order", "1"), milestones: [{
  id: "advance", trigger: "advance" as const, shareBasisPoints: 1000, decision: cite("decision", "2"), documents: ["bond"],
}] };
const register = { entries: [{ milestoneId: "advance", slot: "bond", document: cite("bond", "3"), receivedOn: "2026-03-01",
  review: { decision: "accepted" as const, on: "2026-03-02", source: cite("review", "4") } }] };
const observed = [cite("bond", "5")];

it("does not discard malformed observation options or hidden observations", () => {
  for (const options of [observed, { observd: observed }, { observed: null }, { observed: undefined },
    Object.defineProperty({}, "observed", { value: observed }), new Map()]) {
    expect(() => Reflect.apply(cost.reviewMilestones, cost, [plan, register, options])).toThrow(/milestone options/i);
  }
});

it("reports a supplied mismatch and still permits an omitted observation list", () => {
  expect(cost.reviewMilestones(plan, register, { observed }).rows[0]?.status).toBe("evidence_changed");
  expect(cost.reviewMilestones(plan, register).rows[0]?.status).toBe("accepted_evidence_recorded");
  expect(cost.reviewMilestones(plan, register, {})).toEqual(cost.reviewMilestones(plan, register));
});
