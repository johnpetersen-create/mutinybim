// SPDX-License-Identifier: Apache-2.0
import { reviewContractMilestones, type MilestonePlan, type MilestoneRegister } from "../src";

const pin = (c: string) => `sha384:${c.repeat(96)}`;
const cite = (id: string, c: string, revision = "A") => ({ id, revision, digest: pin(c) });

const plan: MilestonePlan = {
  scopeId: "chiller-supply",
  contract: cite("contract-cs-01", "0"),
  milestones: [
    { id: "advance", trigger: "advance", shareBasisPoints: 1000, decision: cite("dec-1", "1"), documents: ["advance bond"] },
    { id: "delivery", trigger: "delivery", shareBasisPoints: 6000, decision: cite("dec-2", "2"), documents: ["delivery note", "inspection report"] },
    { id: "commissioning", trigger: "commissioning", shareBasisPoints: 2000, decision: cite("dec-3", "3"), documents: ["commissioning certificate"] },
    { id: "acceptance", trigger: "acceptance", shareBasisPoints: 1000, decision: cite("dec-4", "4"), documents: ["acceptance letter"] },
  ],
};

const register: MilestoneRegister = {
  entries: [
    { milestoneId: "advance", slot: "advance bond", document: cite("bond-1", "5"), receivedOn: "2026-03-01", review: { decision: "accepted", on: "2026-03-02", source: cite("rev-1", "6") } },
    { milestoneId: "delivery", slot: "delivery note", document: cite("dn-1", "7"), receivedOn: "2026-06-10", review: { decision: "accepted", on: "2026-06-11", source: cite("rev-2", "8") } },
    { milestoneId: "commissioning", slot: "commissioning certificate", document: cite("cx-1", "9"), receivedOn: "2026-09-01", review: { decision: "rejected", on: "2026-09-03", source: cite("rev-3", "a") } },
    { milestoneId: "acceptance", slot: "acceptance letter", document: cite("acc-1", "b"), receivedOn: "2026-10-01" },
  ],
};

describe("contract milestones (#2347)", () => {
  test("each milestone reads its own status from its documents and reviews", () => {
    const r = reviewContractMilestones(plan, register);
    expect(r.rows.map((row) => [row.id, row.status])).toEqual([
      ["advance", "accepted_evidence_recorded"],
      ["delivery", "documents_missing"],
      ["commissioning", "rejected"],
      ["acceptance", "awaiting_decision"],
    ]);
    expect(r.rows[1]!.missing).toEqual(["inspection report"]);
    expect(r.totals).toEqual({ milestones: 4, evidence_changed: 0, rejected: 1, documents_missing: 1, awaiting_decision: 1, accepted_evidence_recorded: 1 });
    expect(r.shares).toEqual({ totalBasisPoints: 10000, overScope: false, words: "The shares add up to 100 % of chiller-supply" });
  });

  test("no row creates an invoice, completes a milestone or works out an amount", () => {
    for (const row of reviewContractMilestones(plan, register).rows) {
      expect(row.invoiceCreated).toBe(false);
      expect(row.milestoneMarkedComplete).toBe(false);
      expect(row.amountWorkedOut).toBe(false);
      expect(row.words).toContain("No invoice was created");
      expect(JSON.stringify(row)).not.toMatch(/amount"|minor|currency/);
    }
  });

  test("a changed digest outranks every other status", () => {
    const r = reviewContractMilestones(plan, register, { observed: [{ id: "bond-1", revision: "A", digest: pin("c") }, { id: "stray", revision: "A", digest: pin("d") }] });
    expect(r.rows[0]!.status).toBe("evidence_changed");
    expect(r.rows[0]!.documents[0]!.status).toBe("changed");
    expect(r.rows[0]!.words).toContain(`bond-1 revision A reads ${pin("c")}`);
    expect(r.observedNotCited).toEqual(["stray revision A"]);
    const same = reviewContractMilestones(plan, register, { observed: [{ id: "bond-1", revision: "A", digest: pin("5") }] });
    expect(same.rows[0]!.status).toBe("accepted_evidence_recorded");
    const contract = reviewContractMilestones(plan, register, { observed: [{ id: "contract-cs-01", revision: "A", digest: pin("e") }] });
    expect(contract.rows.every((row) => row.status === "evidence_changed")).toBe(true);
  });

  test("shares over the whole scope are flagged, not refused", () => {
    const over = { ...plan, milestones: plan.milestones.map((m, i) => (i === 1 ? { ...m, shareBasisPoints: 6550 } : m)) };
    const r = reviewContractMilestones(over, register);
    expect(r.shares.overScope).toBe(true);
    expect(r.shares.words).toBe("The shares add up to 105.50 % of chiller-supply, more than the whole scope");
  });

  test("refuses inputs it cannot read", () => {
    expect(() => reviewContractMilestones({ ...plan, milestones: [...plan.milestones, plan.milestones[0]!] }, register)).toThrow("Two milestones are both advance");
    expect(() => reviewContractMilestones(plan, { entries: [{ ...register.entries[0]!, slot: "warranty" }] })).toThrow("needs no document called warranty");
    expect(() => reviewContractMilestones(plan, { entries: [{ ...register.entries[0]!, milestoneId: "retention" }] })).toThrow("doesn't have");
    expect(() => reviewContractMilestones(plan, { entries: [register.entries[0]!, register.entries[0]!] })).toThrow("twice");
    expect(() => reviewContractMilestones(plan, { entries: [{ ...register.entries[0]!, review: { ...register.entries[0]!.review!, on: "2026-02-01" } }] })).toThrow("dated before");
    expect(() => reviewContractMilestones({ ...plan, contract: { ...plan.contract, digest: "md5:abc" } }, register)).toThrow("not valid at contract.digest");
    expect(() => reviewContractMilestones({ ...plan, milestones: [{ ...plan.milestones[0]!, shareBasisPoints: 10001 }] }, register)).toThrow("not valid");
    expect(() => reviewContractMilestones({ ...plan, milestones: [{ ...plan.milestones[0]!, trigger: "retention" as never }] }, register)).toThrow("not valid");
  });

  test("reads only: the inputs are unchanged", () => {
    const p = structuredClone(plan);
    const g = structuredClone(register);
    reviewContractMilestones(p, g);
    expect(p).toEqual(plan);
    expect(g).toEqual(register);
  });
});

it("reads newer record metadata without copying private extras into evidence", () => {
  const extra = { memo: "supplier-only" };
  const updated = { ...plan, ...extra, contract: { ...plan.contract, ...extra }, milestones: plan.milestones.map(m =>
    ({ ...m, ...extra, decision: { ...m.decision, ...extra } })) };
  const entry = register.entries[0]!;
  const incoming = { ...register, ...extra, entries: [{ ...entry, ...extra,
    document: { ...entry.document, ...extra }, review: { ...entry.review!, ...extra, source: { ...entry.review!.source, ...extra } } }] };
  const seen = { ...entry.document, ...extra };
  expect(reviewContractMilestones(updated, incoming, { observed: [seen] })).toEqual(reviewContractMilestones(plan, { entries: [entry] }));
});

it("checks all 1,501 pins at capacity including the last decision", () => {
  const milestones = Array.from({ length: 60 }, (_, i) => ({
    ...plan.milestones[0]!, id: String(i), decision: cite("decision-" + i, "1"),
    shareBasisPoints: 100, documents: Array.from({ length: 12 }, (_, j) => String(j)),
  }));
  const entries = milestones.flatMap(m => m.documents.map(slot => ({
    milestoneId: m.id, slot, receivedOn: "2026-03-01", document: cite("doc-" + m.id + "-" + slot, "2"),
    review: { decision: "accepted" as const, on: "2026-03-02", source: cite("review-" + m.id + "-" + slot, "3") },
  })));
  const observed = [plan.contract, ...entries.flatMap(e => [e.document, e.review.source]),
    ...milestones.map(m => m.decision)];
  expect(observed).toHaveLength(1501);
  observed[1500] = cite("decision-59", "4");
  const result = reviewContractMilestones({ ...plan, milestones }, { entries }, { observed });
  expect(result.totals.accepted_evidence_recorded).toBe(59);
  expect(result.rows[59]!.status).toBe("evidence_changed");
});

it("refuses to treat conflicting pins for one document revision as accepted evidence", () => {
  const entry = register.entries[0]!;
  const mismatched = { ...entry, document: { ...plan.contract, digest: pin("e") } };
  expect(() => reviewContractMilestones(plan, { entries: [mismatched] })).toThrow(/conflicting digests/i);
  const distinct = { ...entry, document: { ...mismatched.document, revision: "B" } };
  expect(reviewContractMilestones(plan, { entries: [distinct] }).rows[0]?.status).toBe("accepted_evidence_recorded");
});
