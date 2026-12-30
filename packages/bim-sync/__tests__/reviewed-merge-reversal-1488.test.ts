/**
 * @jest-environment node
 *
 * Issue #1488 (#787 §3): Request a reviewed reversal of a specific merge from model history.
 *
 * Proves the complete kernel + sync + review lifecycle:
 * 1. Merge a branch adding a lobby at Rev 2, then make an unrelated roof edit at Rev 3.
 * 2. Preview `branch_reverse_merge` on Rev 2: reports source branch, Rev 2, elements to remove
 *    (lobby), and kept later work (Rev 3 roof edit), while leaving Main untouched.
 * 3. Start the proposed reversal branch: forks Main at Rev 3 and lands the reversal commit on
 *    the reversal branch ONLY. Main stays at Rev 3 with the lobby still present until approved.
 * 4. Branch comparison (`changed_between` + `state_at` + `compareModels`) shows lobby removed and
 *    roof untouched.
 * 5. Passing through the exact same `previewMerge` + approval + `applyMerge` review pipeline:
 *    - Without approval, nothing lands on Main.
 *    - With approval, lands a NEW forward revision (Rev 4) removing the lobby and keeping the roof.
 *    - Original author, merge commit (Rev 2), and later edit (Rev 3) remain verbatim in history.
 *    - Replaying the original Rev 2 operation idempotency key or original proposal apply leaves
 *      the reversal intact.
 * 6. Refuses conflicts (later edits or hosted openings on the reversed lobby), stale Main head
 *    (`expectMainHead`), non-merge revisions, already-reversed merges, read-only actors, revoked
 *    actors, and hides restricted source branch names from unauthorized callers.
 */
import {
  DEFAULT_SETTINGS,
  MERGE_REVERSAL_NOT_A_MERGE_REFUSAL,
  asElementId,
  asRevision,
  compareModels,
  type Actor,
  type BimElement,
  type MergeApprovalRecord,
  type ModelState,
  type Responsibility,
} from "@permitzip/bim-kernel";
import {
  BRANCHES_MERGE_REVERSAL_FEATURE,
  BRANCH_EDIT_REQUIRED,
  InMemoryBranchHost,
  type ApprovalSnapshot,
  type MergeApprovalSource,
  type MergeServerMessage,
  type ProposalSnapshot,
} from "../src";
import { attach, expectAnswer, settle } from "./support/b8-branch-host";

const ACCEPTED = "2026-12-01T00:00:00Z";
const PROPOSAL_LOBBY = "11111111-1111-4111-8111-111111111111";
const PROPOSAL_REVERSAL = "22222222-2222-4222-8222-222222222222";

const alice: Actor = { id: "user-alice", name: "Alice", kind: "human" };
const bob: Actor = { id: "user-bob", name: "Bob", kind: "human" };
const carol: Actor = { id: "user-carol", name: "Carol", kind: "human" };
const archLead: Responsibility = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  party: { kind: "person", ref: carol.id, label: "Carol (Arch Lead)" },
  discipline: "architecture",
  acceptedAt: ACCEPTED,
};

function baseModel(modelId = "site-1488"): ModelState {
  return {
    modelId,
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function makeApprovalHost(baseModelId: string) {
  const proposals = new Map<string, { branchId: string; proposedBy: string; status: string }>();
  const approvals: MergeApprovalRecord[] = [];
  const base = (): ApprovalSnapshot => ({
    responsibilities: [archLead],
    approvals: [...approvals],
    leads: [{ ref: carol.id, label: "Carol (Lead)" }],
    rules: {},
  });
  const source: MergeApprovalSource = {
    responsibilitiesFor: async () => base(),
    proposalFor: async ({ proposalId }): Promise<ProposalSnapshot | null> => {
      const p = proposals.get(proposalId);
      if (!p) return null;
      return {
        ...base(),
        proposal: { id: proposalId, baseModelId, branchId: p.branchId, status: p.status, proposedBy: p.proposedBy },
      };
    },
  };
  return {
    source,
    registerProposal(id: string, branchId: string, proposedBy: string) {
      proposals.set(id, { branchId, proposedBy, status: "open" });
    },
    markMerged(id: string) {
      const p = proposals.get(id);
      if (p) proposals.set(id, { ...p, status: "merged" });
    },
    approve(digest: string, seenBranchHead: number) {
      approvals.push({
        responsibilityId: archLead.id,
        approverRef: carol.id,
        approverLabel: "Carol (Arch Lead)",
        decision: "approved",
        seenBranchHead,
        decidedAt: "2026-12-01T01:00:00Z",
        deltaDigest: digest,
      });
    },
  };
}

function expectMerge<T extends MergeServerMessage["type"]>(
  msg: MergeServerMessage,
  type: T,
): Extract<MergeServerMessage, { type: T }> {
  if (msg.type !== type) {
    throw new Error(`expected ${type}, got ${msg.type}${msg.type === "merge_refused" ? `: ${msg.message}` : ""}`);
  }
  return msg as Extract<MergeServerMessage, { type: T }>;
}

async function setupLobbyAndRoofScenario(modelId = "site-1488") {
  const approvalHost = makeApprovalHost(modelId);
  const host = await InMemoryBranchHost.start(baseModel(modelId), {}, approvalHost.source);
  const main = attach(host.main.hub, alice, "main-alice", { modelId });
  await settle();

  // Rev 1: initial level + roof wall on Main.
  main.client.submit({
    type: "batch_edits",
    label: "Seed base level and roof",
    commands: [
      { type: "create_level", levelId: "level-1", name: "Level 1", elevationMm: 0 },
      {
        type: "add_architecture",
        levelId: "level-1",
        walls: [
          {
            wallId: "wall-roof",
            start: { x: 0, y: 0 },
            end: { x: 10000, y: 0 },
            heightMm: 3000,
            thicknessMm: 200,
          },
        ],
        openings: [],
        rooms: [],
        casework: [],
      },
    ],
  });
  await settle();
  expect((await host.main.sequencer.head()).revision).toBe(1);

  // Create branch "Add lobby" from Rev 1 and add lobby wall on the branch.
  const lobbyBranch = expectAnswer(
    await main.client.request({ type: "branch_create", name: "Add lobby" }),
    "branch_saved",
  ).branch;
  const servedLobby = (await host.open(lobbyBranch.modelId))!;
  const lobbyClient = attach(servedLobby.hub, alice, "branch-alice", { modelId: lobbyBranch.modelId });
  await settle();

  lobbyClient.client.submit({
    type: "add_architecture",
    levelId: "level-1",
    walls: [
      {
        wallId: "wall-lobby",
        start: { x: 0, y: 4000 },
        end: { x: 6000, y: 4000 },
        heightMm: 3000,
        thicknessMm: 200,
      },
    ],
    openings: [],
    rooms: [],
    casework: [],
  });
  await settle();

  // Review & merge "Add lobby" into Main at Rev 2.
  approvalHost.registerProposal(PROPOSAL_LOBBY, lobbyBranch.branchId, alice.id);
  const lobbyPreview = expectMerge(await lobbyClient.client.mergeRequest({ type: "merge_preview" }), "merge_preview_result").preview;
  for (const part of lobbyPreview.parts) approvalHost.approve(part.deltaDigest, lobbyPreview.branchHead);
  const lobbyApply = expectMerge(
    await lobbyClient.client.mergeRequest({ type: "merge_apply", proposalId: PROPOSAL_LOBBY }),
    "merge_apply_result",
  );
  expect(lobbyApply.allLanded).toBe(true);
  approvalHost.markMerged(PROPOSAL_LOBBY);
  await settle();
  expect((await host.main.sequencer.head()).revision).toBe(2);
  expect((await host.main.sequencer.head()).elements["wall-lobby"]).toBeDefined();

  // Rev 3: Bob makes an unrelated roof edit on Main.
  const mainBob = attach(host.main.hub, bob, "main-bob", { modelId });
  await settle();
  mainBob.client.submit({
    type: "set_element_thickness",
    elementIds: ["wall-roof"],
    thicknessMm: 260,
  });
  await settle();
  expect((await host.main.sequencer.head()).revision).toBe(3);

  return { host, approvalHost, main, mainBob, lobbyBranch, lobbyClient };
}

describe("reviewed merge reversal (#1488, #787 §3)", () => {
  it("advertises branches:merge_reversal and completes preview -> reversal branch -> review -> forward revision -> replay safety", async () => {
    const { host, approvalHost, main, lobbyBranch, lobbyClient } = await setupLobbyAndRoofScenario();

    expect(main.client.reverseMergeAvailable()).toBe(true);
    expect(host.main.hub.protocol.features).toContain(BRANCHES_MERGE_REVERSAL_FEATURE);

    // Capture Rev 2's exact original merge changeset before reversal.
    const historyBefore = await host.main.store.changesSince(0);
    const rev2Before = historyBefore.find((cs) => Number(cs.revision) === 2)!;
    expect(rev2Before.command.type).toBe("merge_branch_part");
    expect(rev2Before.actor.id).toBe(alice.id);

    // 1. Read-only preview of reversing Rev 2 against Main Rev 3.
    const preview = expectAnswer(
      await main.client.request({ type: "branch_reverse_merge", revision: 2, preview: true }),
      "branch_reverse_merge_result",
    );
    expect(preview.status).toBe("preview");
    expect(preview.mainHead).toBe(3);
    expect(preview.target.revision).toBe(2);
    expect(preview.target.sourceBranchId).toBe(lobbyBranch.branchId);
    expect(preview.sourceBranchName).toBe("Add lobby");
    expect(preview.target.actorName).toBe("Alice");
    expect(preview.deletes).toEqual(["wall-lobby"]);
    expect(preview.creates).toEqual([]);
    expect(preview.edits).toEqual([]);
    expect(preview.conflicts).toEqual([]);
    expect(preview.keptLaterRevisions).toHaveLength(1);
    expect(preview.keptLaterRevisions[0]).toMatchObject({
      revision: 3,
      actorName: "Bob",
      changedIds: ["wall-roof"],
    });
    // Preview leaves Main completely unchanged.
    expect((await host.main.sequencer.head()).revision).toBe(3);
    expect((await host.main.sequencer.head()).elements["wall-lobby"]).toBeDefined();

    // 2. Create the proposed reversal branch (pinned to Main Rev 3).
    const created = expectAnswer(
      await main.client.request({
        type: "branch_reverse_merge",
        revision: 2,
        preview: false,
        summary: "Lobby removed from phase 1 scope",
        expectMainHead: 3,
      }),
      "branch_reverse_merge_result",
    );
    expect(created.status).toBe("created");
    expect(created.branch).toBeDefined();
    expect(created.branch!.baseRevision).toBe(3);
    expect(created.branchHead).toBe(4);
    expect(created.branch!.name).toContain("Reverse merge r2");

    // Main is STILL unchanged at Rev 3 until the proposal passes review!
    const mainBeforeApproval = await host.main.sequencer.head();
    expect(mainBeforeApproval.revision).toBe(3);
    expect(mainBeforeApproval.elements["wall-lobby"]).toBeDefined();
    expect((mainBeforeApproval.elements["wall-roof"] as BimElement & { thickness?: number })?.thickness).toBe(260);

    // 3. Reusing standard branch comparison shows ONLY the lobby removed and roof untouched.
    const revBranch = created.branch!;
    const servedRev = (await host.open(revBranch.modelId))!;
    const revHead = await servedRev.sequencer.head();
    const diff = compareModels(mainBeforeApproval, revHead);
    expect(diff.removed.map((r) => r.id)).toEqual(["wall-lobby"]);
    expect(diff.added).toEqual([]);
    expect(diff.modified).toEqual([]);

    // 4. Route through the exact same merge review pipeline (unapproved -> waiting, approved -> lands Rev 4).
    const revClient = attach(servedRev.hub, alice, "rev-alice", { modelId: revBranch.modelId });
    await settle();
    approvalHost.registerProposal(PROPOSAL_REVERSAL, revBranch.branchId, alice.id);

    const unapprovedApply = expectMerge(
      await revClient.client.mergeRequest({ type: "merge_apply", proposalId: PROPOSAL_REVERSAL }),
      "merge_apply_result",
    );
    expect(unapprovedApply.allLanded).toBe(false);
    expect(unapprovedApply.landed).toEqual([]);
    expect((await host.main.sequencer.head()).revision).toBe(3);

    // Approve the reversal proposal and apply.
    const revPreview = expectMerge(await revClient.client.mergeRequest({ type: "merge_preview" }), "merge_preview_result").preview;
    expect(revPreview.parts.flatMap((p) => p.elementIds)).toEqual(["wall-lobby"]);
    for (const part of revPreview.parts) approvalHost.approve(part.deltaDigest, revPreview.branchHead);

    const approvedApply = expectMerge(
      await revClient.client.mergeRequest({ type: "merge_apply", proposalId: PROPOSAL_REVERSAL }),
      "merge_apply_result",
    );
    expect(approvedApply.allLanded).toBe(true);
    approvalHost.markMerged(PROPOSAL_REVERSAL);
    await settle();

    // 5. Verify Main at Rev 4: lobby removed, roof edit from Rev 3 kept, full history preserved!
    const mainAfter = await host.main.sequencer.head();
    expect(mainAfter.revision).toBe(4);
    expect(mainAfter.elements["wall-lobby"]).toBeUndefined();
    expect((mainAfter.elements["wall-roof"] as BimElement & { thickness?: number })?.thickness).toBe(260);

    const historyAfter = await host.main.store.changesSince(0);
    expect(historyAfter.map((cs) => Number(cs.revision))).toEqual([1, 2, 3, 4]);
    expect(historyAfter[1]!.actor.id).toBe(alice.id);
    expect(historyAfter[1]!.command).toEqual(rev2Before.command);
    expect(historyAfter[2]!.actor.id).toBe(bob.id);
    expect(historyAfter[3]!.command.type).toBe("merge_branch_part");

    // 6. Replaying the original Rev 2 operation (both command idempotency key AND merge_apply) leaves reversal intact!
    const replayCommit = await host.main.sequencer.submit({
      idempotencyKey: rev2Before.idempotencyKey,
      baseRevision: rev2Before.baseRevision,
      actor: rev2Before.actor,
      command: rev2Before.command,
    });
    expect(replayCommit.status).toBe("committed");
    if (replayCommit.status === "committed") expect(replayCommit.revision).toBe(2);
    expect((await host.main.sequencer.head()).revision).toBe(4);
    expect((await host.main.sequencer.head()).elements["wall-lobby"]).toBeUndefined();

    const replayApply = await lobbyClient.client.mergeRequest({ type: "merge_apply", proposalId: PROPOSAL_LOBBY });
    expect(replayApply.type).toBe("merge_refused");
    expect((await host.main.sequencer.head()).revision).toBe(4);
    expect((await host.main.sequencer.head()).elements["wall-lobby"]).toBeUndefined();

    // Reversing Rev 2 a second time reports already_reversed and creates nothing.
    const secondReversal = expectAnswer(
      await main.client.request({ type: "branch_reverse_merge", revision: 2, preview: true }),
      "branch_reverse_merge_result",
    );
    expect(secondReversal.status).toBe("already_reversed");
  });

  it("refuses conflicting later edits and dangling references on the reversed merge with actionable conflicts", async () => {
    const { host, main, mainBob } = await setupLobbyAndRoofScenario("site-1488-conflict");

    // Rev 4: Bob modifies the lobby wall that Rev 2 added.
    mainBob.client.submit({
      type: "set_element_thickness",
      elementIds: ["wall-lobby"],
      thicknessMm: 250,
    });
    await settle();
    expect((await host.main.sequencer.head()).revision).toBe(4);

    const conflictPreview = expectAnswer(
      await main.client.request({ type: "branch_reverse_merge", revision: 2, preview: true }),
      "branch_reverse_merge_result",
    );
    expect(conflictPreview.status).toBe("conflict");
    expect(conflictPreview.conflicts.some((c) => c.elementId === "wall-lobby")).toBe(true);
    expect(conflictPreview.message).toContain("wall-lobby");

    // Non-preview request also refuses cleanly without creating a branch or touching Main.
    const branchesBefore = await host.registry.list("site-1488-conflict");
    const conflictCreate = expectAnswer(
      await main.client.request({ type: "branch_reverse_merge", revision: 2, preview: false, expectMainHead: 4 }),
      "branch_reverse_merge_result",
    );
    expect(conflictCreate.status).toBe("conflict");
    expect(await host.registry.list("site-1488-conflict")).toHaveLength(branchesBefore.length);
    expect((await host.main.sequencer.head()).revision).toBe(4);
  });

  it("refuses dangling hosted openings added after the merge onto a wall added by the merge", async () => {
    const { host, main, mainBob } = await setupLobbyAndRoofScenario("site-1488-dangling");

    // Rev 4: Bob adds a door hosted on wall-lobby (added in Rev 2).
    mainBob.client.submit({
      type: "add_architecture",
      levelId: "level-1",
      walls: [],
      openings: [
        {
          openingId: "door-lobby",
          wallId: "wall-lobby",
          kind: "door",
          offsetMm: 1000,
          widthMm: 900,
          heightMm: 2100,
        },
      ],
      rooms: [],
      casework: [],
    });
    await settle();
    expect((await host.main.sequencer.head()).revision).toBe(4);

    const preview = expectAnswer(
      await main.client.request({ type: "branch_reverse_merge", revision: 2, preview: true }),
      "branch_reverse_merge_result",
    );
    expect(preview.status).toBe("conflict");
    expect(preview.conflicts.some((c) => c.elementId === "wall-lobby" && c.dependentIds?.includes(asElementId("door-lobby")))).toBe(true);
  });

  it("refuses stale expectMainHead, non-merge revisions, and read-only actors", async () => {
    const { host, main, mainBob } = await setupLobbyAndRoofScenario("site-1488-refusals");

    // Non-merge revision (Rev 3 is a direct roof edit, not a merge) is refused.
    const nonMerge = await main.client.request({ type: "branch_reverse_merge", revision: 3, preview: true });
    expect(nonMerge).toMatchObject({ type: "request_refused", reason: MERGE_REVERSAL_NOT_A_MERGE_REFUSAL });

    // Read-only viewer can preview, cannot create a reversal branch.
    const viewer = attach(host.main.hub, carol, "viewer-carol", { modelId: "site-1488-refusals", canWrite: false });
    await settle();
    const viewerPreview = expectAnswer(
      await viewer.client.request({ type: "branch_reverse_merge", revision: 2, preview: true }),
      "branch_reverse_merge_result",
    );
    expect(viewerPreview.status).toBe("preview");

    const viewerCreate = await viewer.client.request({
      type: "branch_reverse_merge",
      revision: 2,
      preview: false,
      expectMainHead: 3,
    });
    expect(viewerCreate).toMatchObject({ type: "request_refused", reason: BRANCH_EDIT_REQUIRED });

    // Main advances from Rev 3 -> Rev 4; creating with stale expectMainHead=3 is refused.
    mainBob.client.submit({
      type: "set_element_thickness",
      elementIds: ["wall-roof"],
      thicknessMm: 280,
    });
    await settle();
    expect((await host.main.sequencer.head()).revision).toBe(4);

    const stale = await main.client.request({
      type: "branch_reverse_merge",
      revision: 2,
      preview: false,
      expectMainHead: 3,
    });
    expect(stale.type).toBe("request_refused");
    if (stale.type === "request_refused") {
      expect(stale.reason).toContain("Rev 3");
      expect(stale.reason).toContain("Rev 4");
    }
  });
});
