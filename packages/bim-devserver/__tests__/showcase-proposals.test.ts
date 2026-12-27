import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DevProposalQueue, seedShowcaseProposals } from "../src/showcase-proposals";

describe("Showcase DevProposalQueue", () => {
  test("a decision targets one reviewed version, even if a proposal is replaced on the same tick", async () => {
    const modelId = "reviewed-version-test";
    const host = await InMemoryBranchHost.start(createShowcaseDemoModel(modelId));
    const queue = new DevProposalQueue(host, () => "2026-12-05T00:00:00.000Z");
    const seeded = await seedShowcaseProposals(queue, modelId);
    const original = seeded.find(p => p.id === "prop-coord-rfi101-clearance")!;
    const other = seeded.find(p => p.id === "prop-mep-crah-standby")!;
    const id = original.id;
    const replacement = await queue.enqueue({ ...other, id });
    expect(replacement.reviewVersion).not.toBe(original.reviewVersion);
    const approval = { action: "approve", actor: "Reviewer" } as const;
    for (const decision of [approval, { action: "rebase" }, { action: "return", note: "Fix the hanger" }, { action: "decline" }] as const) {
      expect((await queue.decide(id, original.reviewVersion, decision)).ok).toBe(false);
    }
    expect((await queue.decide(id, "", approval)).ok).toBe(false);
    expect((await host.main.sequencer.head()).elements["dc-crah-1b-proposed"]).toBeUndefined();
    const previous = replacement.reviewVersion;
    expect((await queue.decide(id, previous, { action: "rebase" })).ok).toBe(true);
    expect((await queue.decide(id, previous, approval)).ok).toBe(false);
    const latest = await queue.describeById(id);
    expect(latest?.reviewVersion).not.toBe(previous);
    const pending = queue.decide(id, latest!.reviewVersion, approval);
    expect((await queue.decide(id, latest!.reviewVersion, { action: "decline" })).ok).toBe(false);
    expect((await pending).ok).toBe(true);
    expect((await host.main.sequencer.head()).elements["dc-crah-1b-proposed"]).toBeDefined();
  });

  test("a decision on a model that no longer opens is kept, with no proposal to show", async () => {
    const modelId = "model-gone-test";
    const host = await InMemoryBranchHost.start(createShowcaseDemoModel(modelId));
    const queue = new DevProposalQueue(host);
    const [declined, returned] = await seedShowcaseProposals(queue, modelId);
    const open = jest.spyOn(host, "open").mockResolvedValue(null);
    expect(await queue.decline(declined!.id)).toEqual({ ok: true, proposal: null });
    expect(await queue.returnForChanges(returned!.id, "Move the hanger.")).toEqual({ ok: true, proposal: null });
    open.mockRestore();
    expect((await queue.describeById(declined!.id))?.status).toBe("declined");
    expect((await queue.describeById(returned!.id))?.status).toBe("returned");
  });

  test("seeds pending agent proposals with real diffs, supports return-with-pin, and approves atomically onto the live model", async () => {
    const host = await InMemoryBranchHost.start(createShowcaseDemoModel("showcase-proposals-test"));
    const queue = new DevProposalQueue(host, () => "2026-12-05T00:00:00.000Z");
    const seeded = await seedShowcaseProposals(queue, "showcase-proposals-test");
    expect(seeded).toHaveLength(4);

    const beforeHead = await host.main.sequencer.head();
    expect(beforeHead.elements["dc-crah-1b-proposed"]).toBeUndefined();

    const listed = await queue.list("showcase-proposals-test");
    expect(listed).toHaveLength(4);
    const docProp = listed.find((p) => p.id === "prop-mep-schedule-notes-detail")!;
    expect(docProp).toBeDefined();
    expect(docProp.diff.changedIds).toEqual(expect.arrayContaining(["ef-1", "note-g706-action-review", "note-wh-addendum1-detail"]));
    const crahProp = listed.find((p) => p.id === "prop-mep-crah-standby")!;
    expect(crahProp.status).toBe("pending");
    expect(crahProp.diff.counts.added).toBeGreaterThanOrEqual(1);
    // CRAH-1's note, and the two chilled-water mains the new unit taps.
    expect(crahProp.diff.modified.map((e) => e.id).sort()).toEqual(["dc-crah-1", "show-hall-return-s3", "show-hall-supply-s2"]);
    expect(crahProp.diff.added.some((e) => e.id === "dc-crah-1b-proposed")).toBe(true);
    expect(crahProp.diff.modified.find((e) => e.id === "dc-crah-1")).toMatchObject({
      id: "dc-crah-1",
      fields: [{ path: "values.serves", before: "Data Hall 01", after: "Data Hall 01 (duty, CRAH-1B standby)" }],
    });
    expect(crahProp.afterElements["dc-crah-1b-proposed"]).toBeTruthy();

    const returned = await queue.returnForChanges("prop-coord-rfi101-clearance", "Shift hanger 6 inches east of busway splice.", "dc-crah-1");
    expect(returned.ok).toBe(true);
    if (returned.ok) {
      expect(returned.proposal?.status).toBe("returned");
      expect(returned.proposal?.feedback).toMatchObject({ note: "Shift hanger 6 inches east of busway splice.", elementId: "dc-crah-1" });
    }
    expect((await host.main.sequencer.head()).revision).toBe(beforeHead.revision);

    const approved = await queue.approve("prop-mep-crah-standby", "Avery PE");
    expect(approved.ok).toBe(true);
    const afterHead = await host.main.sequencer.head();
    expect(Number(afterHead.revision)).toBe(Number(beforeHead.revision) + 1);
    expect(afterHead.elements["dc-crah-1b-proposed"]).toBeDefined();
    expect((afterHead.elements["dc-crah-1"] as { values?: Record<string, unknown> }).values?.serves).toBe("Data Hall 01 (duty, CRAH-1B standby)");
  });

  test("rebasing RFI-101 with acknowledged overrideDeterminationIds after CRAH-1B lands allows Approve & apply to commit cleanly", async () => {
    const host = await InMemoryBranchHost.start(createShowcaseDemoModel("showcase-rebase-apply-test"));
    const queue = new DevProposalQueue(host, () => "2026-12-06T00:00:00.000Z");
    await seedShowcaseProposals(queue, "showcase-rebase-apply-test");

    // 1. Approve CRAH-1B first (records det-prop-crah-1b governing dc-crah-1)
    const first = await queue.approve("prop-mep-crah-standby", "Avery PE");
    expect(first.ok).toBe(true);

    // 2. RFI-101 now surfaces a structured governance conflict while preserving its full original diff
    const conflicted = await queue.describeById("prop-coord-rfi101-clearance");
    expect(conflicted?.rebaseStatus).toBe("conflict");
    expect(conflicted?.blockingDeterminationIds).toContain("det-prop-crah-1b");
    expect(conflicted?.diff.changedIds).toContain("dc-crah-1");

    // 3. Rebase RFI-101 acknowledging det-prop-crah-1b
    const rebased = await queue.rebase("prop-coord-rfi101-clearance", {
      overrideDeterminationIds: conflicted!.blockingDeterminationIds,
    });
    expect(rebased.ok).toBe(true);
    if (rebased.ok) expect(rebased.proposal?.rebaseStatus).toBe("clean");

    // 4. Approve & apply now commits cleanly on the moved head!
    const applied = await queue.approve("prop-coord-rfi101-clearance", "Avery PE");
    expect(applied.ok).toBe(true);
    const finalHead = await host.main.sequencer.head();
    expect((finalHead.elements["dc-crah-1"] as { values?: Record<string, unknown> }).values?.chw_loop).toContain("RFI-101");
  });

  test("keeps some of a proposal's changes: refuses a door without its new partition, then lands only the kept ones (#2267)", async () => {
    const modelId = "showcase-keep-test";
    const host = await InMemoryBranchHost.start(createShowcaseDemoModel(modelId));
    const queue = new DevProposalQueue(host, () => "2026-12-23T00:00:00.000Z");
    await seedShowcaseProposals(queue, modelId);
    const proposal = (await queue.describeById("prop-fitout-phone-room"))!;
    expect(proposal.diff.counts).toMatchObject({ added: 3, modified: 3, removed: 0, total: 6 });
    expect(proposal.diff.changedIds).toEqual(expect.arrayContaining(["w-prop-phone-room", "d-prop-phone-room", "d-104", "win-101", "win-102", "note-g731-phone-room"]));
    const before = await host.main.sequencer.head();

    const refused = await queue.planKept(proposal.id, proposal.reviewVersion, ["d-prop-phone-room", "d-104"]);
    expect(refused).toMatchObject({ ok: true, plan: { ok: false, missingDependencies: [{ kept: "d-prop-phone-room", needs: "w-prop-phone-room" }] } });
    const notApplied = await queue.decide(proposal.id, proposal.reviewVersion, { action: "keep", actor: "Avery", keep: ["d-prop-phone-room", "d-104"] });
    expect(notApplied).toMatchObject({ ok: false, missingDependencies: [{ kept: "d-prop-phone-room", needs: "w-prop-phone-room" }] });
    expect((await host.main.sequencer.head()).revision).toBe(before.revision);

    const keep = ["d-104", "win-101", "note-g731-phone-room"];
    expect(await queue.planKept(proposal.id, proposal.reviewVersion, keep)).toMatchObject({ ok: true, plan: { ok: true, same: false } });
    expect((await queue.planKept(proposal.id, "stale", keep)).ok).toBe(false);
    const kept = await queue.decide(proposal.id, proposal.reviewVersion, { action: "keep", actor: "Avery", keep, note: "Phone room waits for the furniture plan." });
    expect(kept.ok).toBe(true);
    if (!kept.ok || !("revision" in kept)) throw new Error("not kept");
    const after = await host.main.sequencer.head();
    expect(Number(after.revision)).toBe(Number(before.revision) + 1);
    expect(after.elements["note-g731-phone-room"]).toBeDefined();
    expect((after.elements["d-104"] as { values?: Record<string, unknown> }).values?.["architecture.door_operation"]).toBe("SINGLE_SWING_LEFT");
    expect((after.elements["win-101"] as { values?: Record<string, unknown> }).values?.["architecture.shgc"]).toBe(0.28);
    expect((after.elements["win-102"] as { values?: Record<string, unknown> }).values?.["architecture.shgc"]).toBe(0.34);
    expect(after.elements["w-prop-phone-room"]).toBeUndefined();
    expect(after.elements["d-prop-phone-room"]).toBeUndefined();
    expect(kept.proposal).toMatchObject({
      status: "approved",
      landedRevision: Number(after.revision),
      keptIds: expect.arrayContaining(keep),
      droppedIds: expect.arrayContaining(["w-prop-phone-room", "d-prop-phone-room", "win-102"]),
      feedback: { note: expect.stringContaining("Kept 3 of 6 changes"), elementId: expect.any(String) },
    });
    expect(kept.proposal?.feedback?.note).toContain("Phone room waits for the furniture plan.");
  }, 120_000);

  test("plan and keep both refuse a wall move that would move a dropped door", async () => {
    const modelId = "keep-wall-drop-door";
    let model: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const add = (command: Command) => {
      const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
      if (!result.ok) throw new Error(result.error.message);
      model = result.model;
    };
    add({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command);
    add({
      type: "create_element", elementId: "wall", kind: "wall", levelId: "L1",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    } as Command);
    add({
      type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", mark: "101",
      hostId: "wall", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 },
    } as Command);
    const host = await InMemoryBranchHost.start(model);
    const queue = new DevProposalQueue(host);
    const before = await host.main.sequencer.head();
    const { id, reviewVersion } = await queue.enqueue({
      modelId, title: "Move partition", summary: "Move the partition with its door", agent: "Fit-out",
      commands: [{ type: "move_wall", wallId: "wall", delta: { x: 0, y: 1000 } } as Command],
    });
    const keep = ["wall"];
    const planned = await queue.planKept(id, reviewVersion, keep);
    expect(planned).toMatchObject({ ok: true, plan: { ok: false, dropped: ["door"], problem: expect.stringContaining("door") } });
    const decision = await queue.decide(id, reviewVersion, { action: "keep", actor: "Avery", keep });
    expect(decision).toMatchObject({ ok: false, message: expect.stringContaining("door") });
    const after = await host.main.sequencer.head();
    expect(after.revision).toBe(before.revision);
    expect(after.elements["door"]).toEqual(before.elements["door"]);
    const pending = await queue.describeById(id);
    expect(pending).toMatchObject({ status: "pending", reviewVersion });
    expect(pending?.droppedIds).toBeUndefined();
    expect(pending?.feedback).toBeUndefined();
  });

  test("concurrent partial approvals by one reviewer cannot overwrite a newer window record", async () => {
    const modelId = "showcase-concurrent-keep";
    const host = await InMemoryBranchHost.start(createShowcaseDemoModel(modelId));
    const queue = new DevProposalQueue(host);
    const before = await host.main.sequencer.head();
    const propose = (title: string, values: Record<string, number>) => queue.enqueue({
      modelId, title, summary: title, agent: "Glazing",
      commands: [
        { type: "set_element_values", elementIds: ["win-101"], values },
        { type: "set_element_values", elementIds: ["win-102"], values: { "architecture.shgc": 0.28 } },
      ],
    });
    const solar = await propose("Solar gain", { "architecture.shgc": 0.28 });
    const thermal = await propose("Heat loss", { "architecture.thermal_transmittance": 1.6 });
    const submit = jest.spyOn(host.main.sequencer, "submit");
    const decision = { action: "keep", actor: "Reviewer", keep: ["win-101"] } as const;
    const [first, second] = await Promise.all([
      queue.decide(solar.id, solar.reviewVersion, decision),
      queue.decide(thermal.id, thermal.reviewVersion, decision),
    ]);
    expect(submit.mock.calls.map(([request]) => request.baseRevision)).toEqual([before.revision, before.revision]);
    expect([first, second].filter(result => result.ok)).toHaveLength(1);
    expect(first.ok ? second : first).toMatchObject({ ok: false, message: expect.stringContaining("changed win-101") });
    const after = await host.main.sequencer.head();
    expect(Number(after.revision)).toBe(Number(before.revision) + 1);
    expect(after.elements["win-101"]).toMatchObject({ values: {
      "architecture.shgc": first.ok ? 0.28 : 0.34,
      "architecture.thermal_transmittance": first.ok ? 1.98 : 1.6,
    } });
    expect(after.elements["win-102"]).toEqual(before.elements["win-102"]);
  }, 120_000);

  test("keeping every change approves the whole proposal (#2267)", async () => {
    const modelId = "showcase-keep-all-test";
    const host = await InMemoryBranchHost.start(createShowcaseDemoModel(modelId));
    const queue = new DevProposalQueue(host, () => "2026-12-23T00:00:00.000Z");
    await seedShowcaseProposals(queue, modelId);
    const proposal = (await queue.describeById("prop-fitout-phone-room"))!;
    const kept = await queue.decide(proposal.id, proposal.reviewVersion, { action: "keep", actor: "Avery", keep: proposal.diff.changedIds });
    expect(kept).toMatchObject({ ok: true, proposal: { status: "approved" } });
    const after = await host.main.sequencer.head();
    expect(after.elements["w-prop-phone-room"]).toBeDefined();
    expect(after.elements["d-prop-phone-room"]).toBeDefined();
    expect(kept.ok && kept.proposal?.droppedIds).toBeFalsy();
  }, 120_000);
});
