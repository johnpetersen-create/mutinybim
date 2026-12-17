import {
  executeCommand,
  filterPrivateNotesFor,
  recordLinkProblem,
  recordValidityOf,
  unifiedStorybook,
  withoutPrivateNote,
  type ChangeOrder,
} from "../src";
import { BUILTIN_FIRM_DECISION_TEMPLATES, decisionTemplateFromDetermination, parseItem } from "../../bim-library/src";
import { createShowcaseDemoModel } from "../../bim-first-party/src/seed";
import { releaseBuswaySegment } from "./fixtures/shared-busway";

describe("Unified Record Bedrock (links, multi-firm privacy, evidence, reliance, PE sign-off & firm library)", () => {
  test("unifies Showcase Campus determinations, RFIs, submittals, divergences, 4D stages, PE sign-offs, and host Change Orders with fail-closed multi-firm privacy & Reliance", () => {
    const base = createShowcaseDemoModel("bedrock-showcase-test");

    // 1. Showcase seed ships pre-linked Storybook decision, RFI, Submittal, Divergence, 4D Stage & PE-sealed DD Set
    const pubView = unifiedStorybook(base, { readerPartyId: null });
    expect(pubView.entries.every((e) => e.privateNotes.length === 0)).toBe(true);
    expect(pubView.entries.some((e) => e.id === "det-campus-busway-basis")).toBe(true);
    expect(pubView.entries.some((e) => e.id === "q-campus-busway-clearance")).toBe(true);
    expect(pubView.entries.some((e) => e.id === "sub-campus-26-01")).toBe(true);
    expect(pubView.entries.some((e) => e.id === "div-campus-crah-plenum")).toBe(true);
    expect(pubView.entries.some((e) => e.id === "issued-campus-dd-rev1")).toBe(true);

    // 2. Multi-firm fail-closed privacy across ALL record kinds
    const eorView = unifiedStorybook(base, { readerPartyId: "firm:mep-eor" });
    const detEor = eorView.entries.find((e) => e.id === "det-campus-busway-basis")!;
    expect(detEor.privateNotes).toHaveLength(1);
    expect(detEor.privateNotes[0]!.partyId).toBe("firm:mep-eor");
    expect(eorView.entries.find((e) => e.id === "q-campus-busway-clearance")!.privateNotes).toHaveLength(1);

    const gcView = unifiedStorybook(base, { readerPartyId: "firm:gc" });
    const detGc = gcView.entries.find((e) => e.id === "det-campus-busway-basis")!;
    expect(detGc.privateNotes).toHaveLength(1);
    expect(detGc.privateNotes[0]!.partyId).toBe("firm:gc");
    expect(gcView.entries.find((e) => e.id === "q-campus-busway-clearance")!.privateNotes).toHaveLength(0);

    // Direct record filters cover Question & Determination alike
    const strippedQ = withoutPrivateNote(base.elements["q-campus-busway-clearance"]!);
    expect("privateNotes" in strippedQ).toBe(false);
    const gcFilteredDet = filterPrivateNotesFor(base.elements["det-campus-busway-basis"]!, "firm:gc");
    expect(gcFilteredDet.kind === "determination" && gcFilteredDet.determination.privateNotes?.map((n) => n.partyId)).toEqual(["firm:gc"]);

    // 3. Commercial firewall blocks engineering -> Change Order links; allows Change Order -> RFI one-way citation
    const badLink = executeCommand(base, {
      type: "link_records",
      recordId: "det-campus-busway-basis",
      link: { target: { kind: "change_order", id: "co-1" }, relation: "cites_trigger" },
    });
    expect(badLink.ok).toBe(false);
    expect(recordLinkProblem("change_order", { target: { kind: "question", id: "q-campus-busway-clearance" }, relation: "cites_trigger" })).toBeNull();

    // 4. Host Change Orders weave cleanly into Unified Storybook with `commercial: true` & reverse links on RFI
    const hostCo: ChangeOrder = {
      id: "co-01",
      target: { kind: "version_range", modelId: base.modelId, fromRevision: 1, toRevision: base.revision },
      title: "CO-01 Busway Hanger Offset",
      addressee: { kind: "organization", ref: "org-gc", label: "General Contractor" },
      status: "sent",
      openedBy: "PM",
      openedAt: "2026-12-05T16:00:00Z",
      citations: [{ target: { kind: "question", id: "q-campus-busway-clearance" }, relation: "cites_trigger", note: "Triggered by RFI-101" }],
    };
    const withCo = unifiedStorybook(base, { readerPartyId: "firm:mep-eor", changeOrders: [hostCo] });
    const coEntry = withCo.entries.find((e) => e.id === "co-01")!;
    expect(coEntry.commercial).toBe(true);
    expect(coEntry.links.some((l) => l.targetId === "q-campus-busway-clearance" && l.relation === "cites_trigger")).toBe(true);
    const rfiEntry = withCo.entries.find((e) => e.id === "q-campus-busway-clearance")!;
    expect(rfiEntry.links.some((l) => l.targetId === "det-campus-busway-basis")).toBe(true);
    expect(rfiEntry.links.some((l) => l.targetId === "co-01")).toBe(true);

    // 5. Universal Evidence attached to Determination & Submittal
    expect(detEor.evidence).toHaveLength(2);
    expect(withCo.entries.find((e) => e.id === "sub-campus-26-01")!.evidence).toHaveLength(1);

    // 6. Strict provenance protects the locked busway basis; overriding it flips BOTH Determination & PE-Issued Set Reliance from `holds` -> `may_not_hold`!
    expect(recordValidityOf(base, "det-campus-busway-basis")?.state).toBe("holds");
    expect(recordValidityOf(base, "issued-campus-dd-rev1")?.state).toBe("holds");

    const buswayId = detEor.elementIds[0]!;
    const remove = { type: "delete_elements" as const, ids: [buswayId], policy: "disconnect" as const };
    const approval = { overrideDeterminationIds: ["det-campus-busway-basis"] };

    // The shared busway now carries rack feeders. Even a decision override
    // cannot leave a surviving feeder referring to a deleted segment.
    const assigned = executeCommand(base, remove, approval);
    expect(assigned.ok).toBe(false);
    if (!assigned.ok) expect(assigned.error.message).toContain(`needs run segment ${buswayId}`);

    const cleared = releaseBuswaySegment(base, buswayId);
    expect(recordValidityOf(cleared, "det-campus-busway-basis")?.state).toBe("holds");
    expect(recordValidityOf(cleared, "issued-campus-dd-rev1")?.state).toBe("holds");

    const blocked = executeCommand(cleared, remove);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.code).toBe("forbidden");
      expect(blocked.error.message).toContain("det-campus-busway-basis");
    }

    const overridden = executeCommand(cleared, remove, approval);
    expect(overridden.ok).toBe(true);
    if (!overridden.ok) throw new Error(overridden.error.message);
    const mutated = overridden.model;
    expect(mutated.elements[buswayId]).toBeUndefined();
    expect(recordValidityOf(mutated, "det-campus-busway-basis")?.state).toBe("may_not_hold");
    expect(recordValidityOf(mutated, "issued-campus-dd-rev1")?.state).toBe("may_not_hold");
    const afterSb = unifiedStorybook(mutated, { readerPartyId: "firm:mep-eor" });
    expect(afterSb.staleCount).toBeGreaterThanOrEqual(2);

    // 7. Firm Decision Library round-trip validation
    const detEl = base.elements["det-campus-busway-basis"]!;
    expect(detEl.kind).toBe("determination");
    if (detEl.kind === "determination") {
      const tpl = decisionTemplateFromDetermination(detEl.determination, { discipline: "electrical", tags: ["data-hall"] });
      expect(BUILTIN_FIRM_DECISION_TEMPLATES.length).toBeGreaterThanOrEqual(4);
      const parsed = parseItem({ type: "decision_template", body: tpl });
      expect(parsed.ok).toBe(true);
    }
  });
});
