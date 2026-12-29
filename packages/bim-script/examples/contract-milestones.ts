// SPDX-License-Identifier: Apache-2.0
import { cost, defineScript, type MilestonePlan, type MilestoneRegister } from "@permitzip/bim-script";

// Synthetic pins. A real register cites each document's sha384 or sha512 digest.
const pin = (c: string) => "sha384:" + c.repeat(96);
const cite = (id: string, c: string) => ({ id, revision: "A", digest: pin(c) });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const plan: MilestonePlan = {
      scopeId: "pump-supply",
      contract: cite("CON-22-11", "0"),
      milestones: [
        { id: "Advance", trigger: "advance", shareBasisPoints: 1000, decision: cite("DEC-3", "1"), documents: ["advance bond"] },
        { id: "Delivery", trigger: "delivery", shareBasisPoints: 6000, decision: cite("DEC-3", "1"), documents: ["delivery note", "test report"] },
        { id: "Commissioning", trigger: "commissioning", shareBasisPoints: 2000, decision: cite("DEC-3", "1"), documents: ["commissioning sheet"] },
        { id: "Acceptance", trigger: "acceptance", shareBasisPoints: 1000, decision: cite("DEC-3", "1"), documents: ["acceptance letter"] },
      ],
    };
    const register: MilestoneRegister = {
      entries: [
        { milestoneId: "Advance", slot: "advance bond", document: cite("BOND-1", "2"), receivedOn: "2027-01-04",
          review: { decision: "accepted", on: "2027-01-06", source: cite("RVW-1", "3") } },
        { milestoneId: "Delivery", slot: "delivery note", document: cite("DN-1", "4"), receivedOn: "2027-03-10",
          review: { decision: "accepted", on: "2027-03-11", source: cite("RVW-2", "5") } },
        { milestoneId: "Commissioning", slot: "commissioning sheet", document: cite("CX-1", "6"), receivedOn: "2027-04-20",
          review: { decision: "rejected", on: "2027-04-22", source: cite("RVW-3", "7") } },
        { milestoneId: "Acceptance", slot: "acceptance letter", document: cite("ACC-1", "8"), receivedOn: "2027-05-02" },
      ],
    };
    // The bond as the script read it today: a different digest from the one on record.
    const read = cost.reviewMilestones(plan, register, { observed: [{ id: "BOND-1", revision: "A", digest: pin("9") }] });
    ctx.report("Milestones", read.totals);
    ctx.report("Rows", read.rows.map((r) => ({ id: r.id, trigger: r.trigger, status: r.status, missing: r.missing, invoiceCreated: r.invoiceCreated })));
    ctx.report("Shares", read.shares.words);
  },
});
