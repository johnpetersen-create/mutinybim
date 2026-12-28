// SPDX-License-Identifier: Apache-2.0
/**
 * Why is this duct here? A supply duct runs through a steel beam between two
 * columns. Someone asks about it (an RFI on the duct and the beam, linked to
 * the clash), and an engineer answers with a determination: drop the duct
 * 300 mm under the beam. `checks.findingLedger` then reads the clash with its
 * standing (open: nobody has decided it yet), the RFI it links to and the
 * determination that answers the RFI. `documents.decisionReach` from the
 * RFI lists every element, finding and determination it reached.
 *
 * A person records the decision on the clash (accept it as known, citing the
 * RFI, with `record_finding_disposition`); a script never does. The Showcase
 * sheet G-962 shows the same story with that decision recorded, printed as
 * a live feedback log.
 *
 * Run locally with `npm run example -- finding-trace`.
 */
import { building, checks, defineScript, documents, routes, units } from "@permitzip/bim-script";

const { ft } = units;
const X0 = 1100;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(y) });

export default defineScript({
  kind: "layout",
  // The ledger reads every decision on file, so it needs the whole model.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Trace a clash to its RFI and the determination answering it");
    ctx.note({ publicNote: "Read where a duct-through-beam clash stands, the RFI it links to and the determination that answers it." });
    const level = building.level(ctx, { id: "trace-sample-level", name: "Trace sample level", elevation: ft(600) });
    building.column(ctx, { level, at: at(0, -10), width: ft(1), depth: ft(1), height: ft(12), material: "steel", mark: "C-1" });
    building.column(ctx, { level, at: at(0, 10), width: ft(1), depth: ft(1), height: ft(12), material: "steel", mark: "C-2" });
    const beam = building.beam(ctx, { level, from: at(0, -10), to: at(0, 10), width: units.in(8), depth: units.in(18), baseOffset: ft(10), material: "steel", mark: "B-1" });
    const duct = routes.along(ctx, {
      level, domain: "duct", size: routes.rect(units.in(12), units.in(8)), height: ft(9),
      system: { id: "trace-supply", kind: "supply_air", name: "Trace supply" }, points: [at(-10, 0), at(10, 0)],
    }).segment(1);

    // The clash before anyone has asked about it.
    const before = checks.findingLedger(ctx, { elementIds: [duct, beam], sources: ["lint_rule"] });
    const clash = before.entries.find((e) => e.rule === "clash-hard");
    if (!clash) throw new Error("Expected the duct to clash with the beam.");

    const rfi = documents.addQuestion(ctx, { id: "trace-rfi", number: "TRACE-RFI-1", text: "The supply duct runs through beam B-1. Can it pass under the beam?", askOf: "Structural", elementIds: [duct, beam] });
    documents.linkRecords(ctx, rfi, { target: { kind: "finding", id: clash.findingId }, relation: "about", note: "The clash this RFI asks about." });
    ctx.edit({
      type: "record_determination", determinationId: "trace-det", subject: { kind: "element", id: duct }, key: "routing.duct_under_beam",
      value: "300 mm below the beam", title: "Duct drops 300 mm under beam B-1",
      reasoning: "The beam can't take a hole that size near its support; the ceiling has room 300 mm lower.",
      decidedBy: "R. Example", decidedAt: "2026-11-03T10:00:00.000Z", confidence: "high",
      links: [{ target: { kind: "question", id: rfi }, relation: "decided_from" }],
    });
    ctx.edit({ type: "answer_question", questionId: rfi, answer: "Yes. Drop the duct 300 mm under the beam; see the determination.", at: "2026-11-03T11:00:00.000Z" });

    // For linked files add linked: true to reads. When files share a finding ID,
    // entry.linkedOccurrences gives the message and source of each clash.
    const ledger = checks.findingLedger(ctx, { elementIds: [duct, beam], sources: ["lint_rule"] });
    ctx.report("Finding ledger", ledger.entries.map((e) => ({
      finding: e.findingId, rule: e.rule, standing: e.standingWords, decidedBy: e.decision?.decidedBy ?? null,
      questions: e.links.questions.map((q) => `${q.label} (${q.how})`), determinations: e.links.determinations.map((d) => `${d.label} (${d.how})`),
    })));
    const reach = documents.decisionReach(ctx, { questionId: "TRACE-RFI-1" });
    ctx.report("What the RFI reached", { elements: reach.elements, findings: reach.findings.map((f) => f.findingId), determinations: reach.determinations.map((d) => d.label), sheets: reach.sheets.map((s) => s.sheetNumber) });
  },
});
