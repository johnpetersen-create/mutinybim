/**
 * @jest-environment node
 *
 * #963: "Merge approved parts" lands one part and leaves the branch open.
 * Later edits to what landed used to be compared with the branch's original
 * base: editing it again conflicted with the branch's own landing, and
 * deleting a wall that landed new was missed. Every case here goes through
 * the served branch: preview, approve, apply and rebase over a session.
 */
import type { BimElement, Changeset, Command, ElementId, MergeApprovalRecord, ModelState, Responsibility } from "@permitzip/bim-kernel";
import { airflowOf } from "@permitzip/bim-pack-mechanical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { computeBranchRebase, computeMerge, InMemoryBranchHost, storeHistory, type ApprovalSnapshot, type HistoryReader, type MergeApprovalSource, type MergeServerMessage } from "../src";
import { attach, avery, expectAnswer, jordan, settle, type Attached } from "./support/b8-branch-host";

const PROPOSAL = "33333333-3333-4333-8333-333333333333";
const covering = (id: string, ref: string, discipline: string, scope?: Responsibility["scope"]): Responsibility => ({ id, party: { kind: "person", ref, label: ref }, discipline, acceptedAt: "2026-11-01T05:00:00Z", ...(scope ? { scope } : {}) });
const doe = covering("44444444-4444-4444-8444-444444444444", "user-doe", "architecture");
const rao = covering("11111111-1111-4111-8111-111111111111", "user-rao", "mechanical");
const lead = { ref: "user-lead", label: "P. Lead" };

const wall = (elementId: string, y: number): Command => ({
  type: "create_element", elementId, kind: "wall", levelId: "lvl-1",
  placement: { kind: "line", start: { x: 0, y }, end: { x: 3000, y } }, size: { thicknessMm: 150, heightMm: 3000 },
} as Command);
const thickness = (id: string, thicknessMm: number) => ({ type: "set_element_thickness", elementIds: [id], thicknessMm } as Command);
const move = (elementId: string, y: number) => ({ type: "set_element_placement", elementId, placement: {
  kind: "line", levelId: "lvl-1", start: { x: 0, y }, end: { x: 3000, y }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom",
} } as Command);
const airflow = (cfm: number) => ({ type: "set_terminal_cfm", terminalId: "sd-1", cfm } as Command);
const remove = (...ids: string[]) => ({ type: "delete_elements", ids, policy: "disconnect" } as Command);

const thick = (m: ModelState, id: string) => (m.elements[id] as { thickness?: number } | undefined)?.thickness;
const alongY = (m: ModelState, id: string) => (m.elements[id] as { placement?: { start?: { y?: number } } } | undefined)?.placement?.start?.y;

function result<T extends MergeServerMessage["type"]>(msg: MergeServerMessage, type: T): Extract<MergeServerMessage, { type: T }> {
  if (msg.type !== type) throw new Error(`expected ${type}, got ${msg.type}${msg.type === "merge_refused" ? `: ${msg.message}` : ""}`);
  return msg as Extract<MergeServerMessage, { type: T }>;
}

/**
 * Main: the mechanical demo, a level and walls w0 and w1 (150 mm). A branch from there, with a page on each.
 * `mergedParent`: the branch starts from another branch, which merges into Main first.
 */
async function world(mergedParent = false, responsibilities: readonly Responsibility[] = [doe, rao]) {
  const approvals: MergeApprovalRecord[] = [];
  let branchId = "";
  const snapshot = (): ApprovalSnapshot => ({ responsibilities, approvals: [...approvals], leads: [lead], rules: {} });
  const source: MergeApprovalSource = {
    responsibilitiesFor: async () => snapshot(),
    proposalFor: async () => ({ ...snapshot(), proposal: { id: PROPOSAL, baseModelId: "site-1", branchId, status: "open", proposedBy: avery.id } }),
  };
  const host = await InMemoryBranchHost.start(createDemoModel("site-1"), {}, source);
  const edit = async (page: Attached, ...commands: Command[]) => {
    for (const command of commands) {
      const at = page.outcomes.length;
      page.client.submit(command);
      await settle();
      expect(page.outcomes[at]).toMatchObject({ status: "committed" });
    }
  };
  const mainPage = attach(host.main.hub, jordan, "main-jordan", { modelId: "site-1" });
  // The branch's author on Main: undo takes back your own changes, and a landing is theirs.
  const authorOnMain = attach(host.main.hub, avery, "main-avery", { modelId: "site-1" });
  await settle();
  await edit(mainPage, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 } as Command, wall("w0", 0), wall("w1", 12000));
  const start = async (from: Attached, name: string) => {
    const { branch } = expectAnswer(await from.client.request({ type: "branch_create", name }), "branch_saved");
    branchId = branch.branchId;
    const served = await host.open(branch.modelId);
    if (!served) throw new Error("branch not served");
    const page = attach(served.hub, avery, `branch-${name}`, { modelId: branch.modelId });
    await settle();
    return { branch, served, page };
  };
  const parent = mergedParent ? await start(mainPage, "Option A") : null;
  if (parent) await edit(parent.page, thickness("w0", 175), wall("w-parent", 18000));
  const { branch, served, page } = await start(parent?.page ?? mainPage, "Option B");
  const preview = async () => result(await page.client.mergeRequest({ type: "merge_preview" }), "merge_preview_result").preview;
  const part = async (discipline: string) => (await preview()).parts.find((p) => p.discipline === discipline);
  /** Approve one discipline's part as it stands (nothing when it has none), without landing it. */
  const approve = async (r: Responsibility | null, discipline: string) => {
    const p = await part(discipline);
    if (!p) throw new Error(`no ${discipline} part to approve`);
    approvals.push({ responsibilityId: r?.id ?? null, approverRef: r?.party.ref ?? lead.ref, approverLabel: "approver", decision: "approved", seenBranchHead: 0, decidedAt: "2026-11-01T06:00:00Z", deltaDigest: p.deltaDigest });
  };
  const apply = async () => {
    const reply = result(await page.client.mergeRequest({ type: "merge_apply", proposalId: PROPOSAL }), "merge_apply_result");
    await settle();
    return reply;
  };
  /** Lands one discipline's part: the other one waits and the branch stays open. */
  const land = async (r: Responsibility, discipline: string) => {
    await approve(r, discipline);
    const reply = await apply();
    expect(reply.landed.map((l) => l.discipline)).toEqual([discipline]);
    expect(reply.waiting).toHaveLength(1);
    expect(host.registry.stateOf(branch.modelId)).toBe("open");
  };
  if (parent) {
    // The parent lands whole, and Main moves on before the child merges.
    branchId = parent.branch.branchId;
    const ask = parent.page.client;
    const plan = result(await ask.mergeRequest({ type: "merge_preview" }), "merge_preview_result").preview;
    for (const p of plan.parts) approvals.push({ responsibilityId: doe.id, approverRef: doe.party.ref, approverLabel: "approver", decision: "approved", seenBranchHead: 0, decidedAt: "2026-11-01T06:00:00Z", deltaDigest: p.deltaDigest });
    expect(result(await ask.mergeRequest({ type: "merge_apply", proposalId: PROPOSAL }), "merge_apply_result").allLanded).toBe(true);
    branchId = branch.branchId;
    await edit(mainPage, wall("w-main", 24000));
  }
  const rebase = async () => {
    const reply = expectAnswer(await page.client.request({ type: "branch_rebase" }), "branch_rebase_result");
    await settle();
    return reply;
  };
  return {
    branch, served, snapshot, preview, part, approve, apply, rebase,
    landArchitecture: () => land(doe, "architecture"),
    landMechanical: () => land(rao, "mechanical"),
    onBranch: (...commands: Command[]) => edit(page, ...commands),
    onMain: (...commands: Command[]) => edit(mainPage, ...commands),
    /** Undoes a revision on Main as the branch's author: the newest unless named. Returns the undo's own revision. */
    undoOnMain: async (revision?: number) => {
      await edit(authorOnMain, { type: "undo", revision: revision ?? (await host.main.store.head()).revision } as Command);
      return (await host.main.store.head()).revision;
    },
    main: () => host.main.store.head(),
    ours: () => served.store.head(),
    host,
  };
}

describe("editing a branch after some of its parts merged (#963)", () => {
  it("merges a second change to a landed wall, once it is approved again", async () => {
    const w = await world();
    await w.onBranch(thickness("w0", 200), airflow(420));
    await w.landArchitecture();
    await w.onBranch(thickness("w0", 250));
    const preview = await w.preview();
    expect(preview.conflicts).toEqual([]);
    expect(preview.parts.find((p) => p.discipline === "architecture")?.elementIds).toEqual(["w0"]);
    expect((await w.apply()).landed).toEqual([]);
    expect(thick(await w.main(), "w0")).toBe(200);
    await w.landArchitecture();
    expect(thick(await w.main(), "w0")).toBe(250);
  });

  it("carries the deletion of a wall that landed new", async () => {
    const w = await world();
    await w.onBranch(wall("w-new", 6000), airflow(420));
    await w.landArchitecture();
    expect((await w.main()).elements["w-new"]).toBeDefined();
    await w.onBranch(remove("w-new"));
    const preview = await w.preview();
    expect(preview.conflicts).toEqual([]);
    expect(preview.parts.find((p) => p.discipline === "architecture")?.elementIds).toEqual(["w-new"]);
    await w.landArchitecture();
    expect((await w.main()).elements["w-new"]).toBeUndefined();
  });

  it("a rebase keeps both follow-up edits, and the branch merges cleanly after it", async () => {
    const w = await world();
    await w.onBranch(thickness("w0", 200), wall("w-new", 6000), airflow(420));
    await w.landArchitecture();
    await w.onBranch(thickness("w0", 250), remove("w-new"));
    expect(await w.rebase()).toMatchObject({ status: "rebased", conflicts: [] });
    expect(thick(await w.ours(), "w0")).toBe(250);
    expect((await w.ours()).elements["w-new"]).toBeUndefined();
    await w.onBranch(thickness("w0", 300));
    await w.landArchitecture();
    expect(thick(await w.main(), "w0")).toBe(300);
    expect((await w.main()).elements["w-new"]).toBeUndefined();
    await w.approve(rao, "mechanical");
    expect((await w.apply()).allLanded).toBe(true);
  });

  it("still conflicts when Main changed the landed wall itself, on preview and on rebase", async () => {
    const w = await world();
    await w.onBranch(thickness("w0", 200), wall("w-new", 6000), airflow(420));
    await w.landArchitecture();
    await w.onMain(thickness("w0", 300), thickness("w-new", 175));
    await w.onBranch(thickness("w0", 250), remove("w-new"));
    const expected = [["w-new", "deleted_on_branch"], ["w0", "both_modified"]];
    const kinds = (conflicts: readonly { readonly elementId: string; readonly kind?: string }[]) => conflicts.map((c) => [c.elementId, c.kind]).sort();
    const preview = await w.preview();
    expect(kinds(preview.conflicts)).toEqual(expected);
    // The conflict shows the value both sides last shared, not the one from before the merge.
    expect(preview.conflicts.find((c) => c.elementId === "w0")?.fields).toEqual([{ path: "thickness", base: 200, ours: 300, theirs: 250 }]);
    const rebased = await w.rebase();
    expect(rebased.status).toBe("conflict");
    expect(kinds(rebased.conflicts)).toEqual(expected);
    expect(thick(await w.main(), "w0")).toBe(300);
  });

  it("offers only the waiting part when nothing else changed", async () => {
    const w = await world();
    await w.onBranch(thickness("w0", 200), airflow(420));
    await w.landArchitecture();
    expect(await w.preview()).toMatchObject({ conflicts: [], parts: [{ discipline: "mechanical" }] });
    await w.approve(rao, "mechanical");
    expect((await w.apply()).allLanded).toBe(true);
    expect(w.host.registry.stateOf(w.branch.modelId)).toBe("merged");
  });

  it("keeps what Main did to a landed wall since, when the branch left it alone", async () => {
    const w = await world();
    await w.onBranch(thickness("w0", 200), airflow(420));
    await w.landArchitecture();
    await w.onMain(thickness("w0", 300));
    const preview = await w.preview();
    expect(preview.conflicts).toEqual([]);
    expect(preview.parts.map((p) => p.discipline)).toEqual(["mechanical"]);
    expect((await w.rebase()).status).toBe("rebased");
    expect(thick(await w.ours(), "w0")).toBe(300);
  });

  it("does the same for a branch whose parent already merged into Main", async () => {
    const w = await world(true);
    await w.onBranch(thickness("w0", 200), wall("w-new", 6000), airflow(420));
    await w.landArchitecture();
    await w.onBranch(thickness("w0", 250), remove("w-new"));
    const preview = await w.preview();
    expect(preview.conflicts).toEqual([]);
    expect(preview.parts.find((p) => p.discipline === "architecture")?.elementIds.toSorted()).toEqual(["w-new", "w0"]);
    expect((await w.rebase()).status).toBe("rebased");
    await w.landArchitecture();
    expect(thick(await w.main(), "w0")).toBe(250);
    expect((await w.main()).elements["w-new"]).toBeUndefined();
    expect((await w.main()).elements["w-main"]).toBeDefined();
  });

  it("an earlier approval never lands the same content again", async () => {
    const w = await world();
    await w.onBranch(thickness("w0", 200), airflow(420));
    const waiting = (await w.part("mechanical"))?.deltaDigest;
    await w.landArchitecture();
    await w.onBranch(thickness("w0", 250));
    await w.landArchitecture();
    for (const again of [200, 250]) {
      await w.onBranch(thickness("w0", again));
      expect((await w.apply()).landed).toEqual([]);
      await w.landArchitecture();
      expect(thick(await w.main(), "w0")).toBe(again);
    }
    // A deletion has no record left to tell two of them apart: the second one asks again too.
    await w.onBranch(remove("w1"));
    const deletedAt = (await w.ours()).revision;
    await w.landArchitecture();
    await w.onBranch({ type: "undo", revision: deletedAt } as Command);
    await w.landArchitecture();
    expect((await w.main()).elements["w1"]).toBeDefined();
    await w.onBranch(remove("w1"));
    expect((await w.apply()).landed).toEqual([]);
    expect((await w.main()).elements["w1"]).toBeDefined();
    // The part that never landed keeps its digest, so its approval would still count.
    expect((await w.part("mechanical"))?.deltaDigest).toBe(waiting);
  });

  it("keeps an independent edit on Main when both sides changed different fields of the landed wall", async () => {
    const w = await world();
    await w.onMain(move("w0", 900));
    await w.onBranch(thickness("w0", 200), airflow(420));
    await w.landArchitecture();
    expect([thick(await w.main(), "w0"), alongY(await w.main(), "w0")]).toEqual([200, 900]);
    await w.onBranch(thickness("w0", 250));
    await w.landArchitecture();
    expect([thick(await w.main(), "w0"), alongY(await w.main(), "w0")]).toEqual([250, 900]);
    // Deleting it on the branch would discard Main's move: that needs a person.
    await w.onBranch(remove("w0"));
    expect((await w.preview()).conflicts).toMatchObject([{ elementId: "w0", kind: "deleted_on_branch" }]);
  });

  it("changes landed ductwork again while Main changes the airflow on the same trunk", async () => {
    const w = await world();
    await w.onBranch(airflow(420), thickness("w0", 200));
    await w.landMechanical();
    await w.onMain({ type: "set_terminal_cfm", terminalId: "sd-2", cfm: 390 } as Command);
    await w.onBranch(airflow(450));
    expect((await w.preview()).conflicts).toEqual([]);
    await w.landMechanical();
    const main = await w.main();
    expect([airflowOf(main.elements["sd-1"] as BimElement), airflowOf(main.elements["sd-2"] as BimElement)]).toEqual([450, 390]);
  });

  it("puts back a landed deletion with the connection it cut", async () => {
    const w = await world();
    const ends = (m: ModelState) => m.connections.filter((c) => [c.a.elementId, c.b.elementId].includes("sd-1" as ElementId)).map((c) => c.id);
    const before = ends(await w.main());
    expect(before).toHaveLength(1);
    await w.onBranch(remove("sd-1"), thickness("w0", 200));
    const deletedAt = (await w.ours()).revision - 1;
    await w.landMechanical();
    expect(ends(await w.main())).toEqual([]);
    await w.onBranch({ type: "undo", revision: deletedAt } as Command);
    expect(ends(await w.ours())).toEqual(before);
    expect((await w.preview()).conflicts).toEqual([]);
    await w.landMechanical();
    expect((await w.main()).elements["sd-1"]).toBeDefined();
    expect(ends(await w.main())).toEqual(before);
  });

  it("model settings that landed can change again", async () => {
    const w = await world();
    const units = (from: "imperial" | "metric", to: "imperial" | "metric") => ({ type: "set_model_unit_system", expected: from, unitSystem: to } as Command);
    await w.onBranch(units("imperial", "metric"), airflow(420));
    await w.approve(null, "model_settings");
    expect((await w.apply()).landed.map((l) => l.discipline)).toEqual(["model_settings"]);
    await w.onBranch(units("metric", "imperial"));
    const preview = await w.preview();
    expect(preview.conflicts).toEqual([]);
    expect(preview.settingsChange?.changedKeys).toEqual(["unitSystem"]);
    await w.approve(null, "model_settings");
    expect((await w.apply()).landed.map((l) => l.discipline)).toEqual(["model_settings"]);
    expect((await w.main()).settings.unitSystem ?? "imperial").toBe("imperial");
    // Back to metric: the first approval was for the first landing only.
    await w.onBranch(units("imperial", "metric"));
    expect((await w.apply()).landed).toEqual([]);
  });

  it.each([-5, 0, 60_000])("reads a legacy landing with follow-up edits saved %d ms after it", async (delay) => {
    const w = await world();
    await w.onBranch(thickness("w0", 200), wall("w-new", 6000), airflow(420));
    await w.landArchitecture();
    const landedFrom = (await w.ours()).revision;
    await w.onBranch(thickness("w0", 250), remove("w-new"));
    const older = (history: HistoryReader): HistoryReader => ({
      ...history,
      changesBetween: async (from, to) => (await history.changesBetween(from, to)).map((cs): Changeset => {
        if (cs.command.type !== "merge_branch_part") return cs;
        const { sourceRevision, ...command } = cs.command;
        expect(sourceRevision).toBeDefined();
        return { ...cs, command, committedAt: new Date(0).toISOString() };
      }),
    });
    // Vary when the follow-up edits were saved: before the landing was (it had read the branch by then), in its millisecond or later.
    const timed = (history: HistoryReader): HistoryReader => ({
      ...history,
      changesBetween: async (from, to) => (await history.changesBetween(from, to)).map((cs): Changeset =>
        ({ ...cs, committedAt: new Date(cs.revision > landedFrom ? delay : Math.min(0, delay)).toISOString() })),
    });
    const mainHistory = older(storeHistory(w.host.main.store)), branchHistory = timed(storeHistory(w.served.store));
    const computed = await computeMerge({ branch: w.branch, branchHead: await w.ours(), mainHistory, branchHistory }, w.snapshot());
    expect(computed.preview.conflicts).toEqual([]);
    expect([...computed.writes.keys()]).toEqual(expect.arrayContaining(["w0", "w-new"]));
    const rebased = await computeBranchRebase({ branch: w.branch, mainHeadModel: await w.main(), branchHeadModel: await w.ours(), mainHistory, branchHistory, actor: avery });
    if (rebased.status !== "rebased") throw new Error(`the rebase ended as ${rebased.status}`);
    expect([thick(rebased.model, "w0"), rebased.model.elements["w-new"]]).toEqual([250, undefined]);
  });

  describe("after someone undoes a landing on Main", () => {
    it("offers the undone work again, asks for a new approval, and finishes the merge with it", async () => {
      const w = await world();
      await w.onBranch(thickness("w0", 200), wall("w-new", 6000), remove("w1"), airflow(420));
      await w.landArchitecture();
      await w.undoOnMain();
      expect([thick(await w.main(), "w0"), (await w.main()).elements["w-new"], thick(await w.main(), "w1")]).toEqual([150, undefined, 150]);
      expect((await w.preview()).conflicts).toEqual([]);
      expect((await w.part("architecture"))?.elementIds.toSorted()).toEqual(["w-new", "w0", "w1"]);
      // Approving the other part must not close the branch over the undone work, and the first approval was for the landing that was undone.
      await w.landMechanical();
      expect(thick(await w.main(), "w0")).toBe(150);
      await w.approve(doe, "architecture");
      expect((await w.apply()).allLanded).toBe(true);
      const main = await w.main();
      expect([thick(main, "w0"), thick(main, "w-new"), main.elements["w1"]]).toEqual([200, 150, undefined]);
    });

    it("a rebase keeps the undone work on the branch", async () => {
      const w = await world();
      await w.onBranch(thickness("w0", 200), wall("w-new", 6000), remove("w1"), airflow(420));
      await w.landArchitecture();
      await w.undoOnMain();
      expect(await w.rebase()).toMatchObject({ status: "rebased", conflicts: [] });
      const ours = await w.ours();
      expect([thick(ours, "w0"), thick(ours, "w-new"), ours.elements["w1"]]).toEqual([200, 150, undefined]);
      expect((await w.part("architecture"))?.elementIds.toSorted()).toEqual(["w-new", "w0", "w1"]);
    });

    it("goes back to the landing before it, and counts the landing again once the undo is undone", async () => {
      const w = await world();
      await w.onBranch(thickness("w0", 200), airflow(420));
      await w.landArchitecture();
      await w.onBranch(thickness("w0", 250));
      await w.landArchitecture();
      const undo = await w.undoOnMain();
      await w.onBranch(thickness("w0", 300));
      const again = await w.preview();
      expect(again.conflicts).toEqual([]);
      expect(again.parts.find((p) => p.discipline === "architecture")?.elementIds).toEqual(["w0"]);
      await w.undoOnMain(undo);
      expect(thick(await w.main(), "w0")).toBe(250);
      expect((await w.preview()).conflicts).toEqual([]);
      await w.landArchitecture();
      expect(thick(await w.main(), "w0")).toBe(300);
    });

    it("offers undone model settings again", async () => {
      const w = await world();
      await w.onBranch({ type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" } as Command, airflow(420));
      await w.approve(null, "model_settings");
      expect((await w.apply()).landed.map((l) => l.discipline)).toEqual(["model_settings"]);
      await w.undoOnMain();
      const preview = await w.preview();
      expect(preview.conflicts).toEqual([]);
      expect(preview.settingsChange?.changedKeys).toEqual(["unitSystem"]);
      expect((await w.apply()).landed).toEqual([]);
      expect((await w.rebase()).status).toBe("rebased");
      expect((await w.ours()).settings.unitSystem).toBe("metric");
    });

    it("cuts an undone connection again when the deletion lands again", async () => {
      const w = await world();
      const ends = (m: ModelState) => m.connections.filter((c) => [c.a.elementId, c.b.elementId].includes("sd-1" as ElementId));
      await w.onBranch(remove("sd-1"), thickness("w0", 200));
      await w.landMechanical();
      await w.undoOnMain();
      expect(ends(await w.main())).toHaveLength(1);
      await w.landMechanical();
      expect(ends(await w.main())).toEqual([]);
      expect((await w.main()).elements["sd-1"]).toBeUndefined();
    });
  });

  it("asks everyone who covers the wall as it landed to approve deleting it, not only those who covered it before", async () => {
    const forClass = (id: string, ref: string, classId: string) => covering(id, ref, "architecture", { classes: [classId] });
    const architect = forClass("55555555-5555-4555-8555-555555555551", "user-arch", "arch.wall");
    const engineer = forClass("55555555-5555-4555-8555-555555555552", "user-struct", "struct.wall");
    const w = await world(false, [architect, engineer, rao]);
    await w.onBranch({ type: "set_element_class", elementIds: ["w0"], classId: "struct.wall" } as Command, airflow(420));
    expect((await w.part("architecture"))?.responsibilityIds.toSorted()).toEqual([architect.id, engineer.id]);
    await w.approve(architect, "architecture");
    await w.approve(engineer, "architecture");
    expect((await w.apply()).landed).toHaveLength(1);
    await w.onBranch(remove("w0"));
    expect((await w.part("architecture"))?.responsibilityIds.toSorted()).toEqual([architect.id, engineer.id]);
  });
});
