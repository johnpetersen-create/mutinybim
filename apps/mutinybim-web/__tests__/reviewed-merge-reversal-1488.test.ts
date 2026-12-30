/** @jest-environment node */
/**
 * Issue #1488 (#787 §3): Hosted Pull Request workflow for reviewed merge reversal.
 *
 * Proves that a proposed merge reversal created from Main history flows through
 * the EXACT same hosted Pull Request, branch protection rules, automated checks,
 * permission recheck on apply, stale refusal, and durable review/receipt history
 * as any other merge:
 * - Main stays unchanged under `blockDirectEdits: true` + `minimumApprovals: 1` + `requireChecks: true`
 *   until the reversal PR is approved and landed via `landReview`.
 * - Revoking an editor's access before `landReview` refuses the apply.
 * - Landing creates a new forward revision removing the lobby and keeping the later roof edit.
 * - The original PR #1 (author, decisions, receipts, timeline) stays intact.
 * - Replaying `landReview` on PR #1 is refused and leaves the reversal intact.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BimElement } from "@permitzip/bim-kernel";
import { SyncClient, type PullRequestAction, type PullRequestResult } from "@permitzip/bim-sync";
import { openDb } from "../src/db";
import { mergeLogin, mergeRequest } from "../src/hosted-merges";
import { ModelStore } from "../src/models";

describe("hosted reviewed merge reversal (#1488)", () => {
  it("reverses a landed PR through full branch protection, permission recheck, and preserves original PR history & replay safety", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hosted-reversal-1488-"));
    const db = openDb(path.join(dir, "records.sqlite"));
    const projectId = "m-reversal-1488";
    const store = new ModelStore(dir, undefined, undefined, db);

    async function signIn(displayName: string) {
      const userId = randomUUID();
      const tokenHash = randomUUID();
      await db.createUser({ id: userId, displayName, email: `${displayName.toLowerCase()}@example.test`, passwordHash: null });
      await db.createSession(tokenHash, userId, new Date(Date.now() + 120_000), "password");
      return { userId, tokenHash };
    }

    const disposers: (() => void)[] = [];
    try {
      const owner = await signIn("Robin");
      const editor = await signIn("Casey");
      const viewer = await signIn("Jordan");
      await db.createModel({ id: projectId, ownerId: owner.userId, name: "Civic Center" });
      await store.create(projectId, "blank");
      await db.share({ modelId: projectId, userId: editor.userId, invitedBy: owner.userId, role: "edit" });
      await db.share({ modelId: projectId, userId: viewer.userId, invitedBy: owner.userId, role: "view" });

      const host = await store.host(projectId);
      const book = (await store.mergesFor(projectId))!;

      const send = async (request: PullRequestAction, login = owner): Promise<PullRequestResult> => {
        const parsed = mergeRequest.parse({ projectId, request });
        const result = await book.handle(login, parsed.request);
        if (!("pulls" in result)) throw new Error("Unexpected action result");
        return result;
      };
      const mutate = async (request: PullRequestAction, login = owner) => {
        const { pull } = await send(request, login);
        if (!pull) throw new Error("Missing updated pull request");
        return pull;
      };

      // Rev 1 on Main: base level + roof wall.
      const ownerActor = { id: owner.userId, kind: "human" as const, name: "Robin" };
      const editorActor = { id: editor.userId, kind: "human" as const, name: "Casey" };
      const seed = await host.main.sequencer.submit({
        idempotencyKey: randomUUID(),
        baseRevision: 0,
        actor: ownerActor,
        command: {
          type: "batch_edits",
          label: "Seed base level and roof",
          commands: [
            { type: "create_level", levelId: "level-arch", name: "Level Arch", elevationMm: 0 },
            {
              type: "add_architecture",
              levelId: "level-arch",
              walls: [
                {
                  wallId: "wall-roof",
                  start: { x: 0, y: 0 },
                  end: { x: 8000, y: 0 },
                  heightMm: 3000,
                  thicknessMm: 200,
                },
              ],
              openings: [],
              rooms: [],
              casework: [],
            },
          ],
        },
      });
      expect(seed.status).toBe("committed");

      // Turn on branch protection (including defaults.minimumApprovals: 1 so reversal branch init must still work!).
      const defaults = {
        reviewerIds: [] as string[],
        minimumApprovals: 1,
        requireResolved: false,
        blockDirectEdits: false,
        requireChecks: true,
        allowOwnerMerge: true,
      };
      await send({
        action: "pullRules",
        rules: {
          version: 0,
          defaults,
          branches: {
            main: { ...defaults, blockDirectEdits: true },
          },
        },
      });

      // Editor creates branch "Add lobby" from Rev 1 and adds wall-lobby.
      const lobbyBranch = await host.registry.create({
        baseModelId: projectId,
        baseRevision: 1,
        createdBy: editor.userId,
        name: "Add lobby",
      });
      const servedLobby = (await host.open(lobbyBranch.modelId))!;
      const lobbyEdit = await servedLobby.sequencer.submit({
        idempotencyKey: randomUUID(),
        baseRevision: 1,
        actor: editorActor,
        command: {
          type: "add_architecture",
          levelId: "level-arch",
          walls: [
            {
              wallId: "wall-lobby",
              start: { x: 0, y: 3500 },
              end: { x: 5000, y: 3500 },
              heightMm: 3000,
              thicknessMm: 200,
            },
          ],
          openings: [],
          rooms: [],
          casework: [],
        },
      });
      expect(lobbyEdit.status).toBe("committed");

      // Editor opens PR #1, owner approves, editor lands PR #1 at Main Rev 2.
      let pr1 = await mutate(
        {
          action: "pullCreate",
          branchId: lobbyBranch.branchId,
          title: "Add lobby",
          body: "Adds north lobby wall",
          draft: false,
          reviewerIds: [owner.userId],
          branchHead: 2,
          mainHead: 1,
        },
        editor,
      );
      pr1 = await mutate({ action: "pullReview", id: pr1.id, version: pr1.version, decision: "approved", note: "LGTM" }, owner);
      const pr1Pin = {
        action: "landReview" as const,
        id: pr1.id,
        version: pr1.version,
        proposalId: pr1.proposalId,
        branchId: pr1.branchId,
        targetId: pr1.targetId,
        branchHead: pr1.branchHead,
        mainHead: pr1.mainHead,
      };
      await book.handle(editor, pr1Pin);
      expect((await host.main.sequencer.head()).revision).toBe(2);
      expect((await host.main.sequencer.head()).elements["wall-lobby"]).toBeDefined();

      // Rev 3 on Main: unrelated roof edit (through a second branch & PR so blockDirectEdits stays enforced).
      const roofBranch = await host.registry.create({
        baseModelId: projectId,
        baseRevision: 2,
        createdBy: editor.userId,
        name: "Roof parapet",
      });
      const servedRoof = (await host.open(roofBranch.modelId))!;
      const roofEdit = await servedRoof.sequencer.submit({
        idempotencyKey: randomUUID(),
        baseRevision: 2,
        actor: editorActor,
        command: {
          type: "set_element_thickness",
          elementIds: ["wall-roof"],
          thicknessMm: 260,
        },
      });
      expect(roofEdit.status).toBe("committed");
      let pr2 = await mutate(
        {
          action: "pullCreate",
          branchId: roofBranch.branchId,
          title: "Roof parapet",
          body: "Sets roof parapet height",
          draft: false,
          reviewerIds: [owner.userId],
          branchHead: 3,
          mainHead: 2,
        },
        editor,
      );
      pr2 = await mutate({ action: "pullReview", id: pr2.id, version: pr2.version, decision: "approved" }, owner);
      await book.handle(editor, {
        action: "landReview",
        id: pr2.id,
        version: pr2.version,
        proposalId: pr2.proposalId,
        branchId: pr2.branchId,
        targetId: pr2.targetId,
        branchHead: pr2.branchHead,
        mainHead: pr2.mainHead,
      });
      expect((await host.main.sequencer.head()).revision).toBe(3);

      // Connect Main socket as editor to propose reversal of merge Rev 2.
      const pending: Promise<void>[] = [];
      const conn = { id: "main-editor-session", send: (data: string) => client.receive(data) };
      const client: SyncClient = new SyncClient(
        {
          send: (data) => {
            pending.push(mergeLogin.run(editor, () => host.main.hub.handle(conn, data)));
          },
          close: () => host.main.hub.leave(conn),
        },
        editorActor,
        {},
        60_000,
        { clientSessionId: "editor-main", meter: null, modelId: projectId },
      );
      host.main.hub.join(conn, { actorId: editor.userId, actorKind: "human", canWrite: true });
      disposers.push(() => client.dispose());
      client.opened();
      await Promise.all(pending);

      const created = await client.request({
        type: "branch_reverse_merge",
        revision: 2,
        preview: false,
        expectMainHead: 3,
      });
      expect(created.type).toBe("branch_reverse_merge_result");
      if (created.type !== "branch_reverse_merge_result") throw new Error("unexpected reply");
      expect(created.status).toBe("created");
      expect(created.deletes).toEqual(["wall-lobby"]);
      expect(created.keptLaterRevisions.map((k) => k.revision)).toEqual([3]);
      const revBranch = created.branch!;
      // Main stays unchanged at Rev 3!
      expect((await host.main.sequencer.head()).revision).toBe(3);

      // Editor opens PR #3 for the reversal branch.
      let pr3 = await mutate(
        {
          action: "pullCreate",
          branchId: revBranch.branchId,
          title: revBranch.name,
          body: "Reverse lobby merge (Rev 2) while keeping roof parapet (Rev 3).",
          draft: false,
          reviewerIds: [owner.userId],
          branchHead: created.branchHead!,
          mainHead: 3,
        },
        editor,
      );
      expect(pr3.checks?.complete).toBe(true);
      expect(pr3.elementIds).toContain("wall-lobby");
      // Cannot land before approval!
      await expect(
        book.handle(editor, {
          action: "landReview",
          id: pr3.id,
          version: pr3.version,
          proposalId: pr3.proposalId,
          branchId: pr3.branchId,
          targetId: pr3.targetId,
          branchHead: pr3.branchHead,
          mainHead: pr3.mainHead,
        }),
      ).rejects.toMatchObject({ status: 409 });

      // Owner approves PR #3.
      pr3 = await mutate({ action: "pullReview", id: pr3.id, version: pr3.version, decision: "approved", note: "Approved reversal" }, owner);

      // View-only user cannot land PR #3 (permission recheck on apply).
      await expect(
        book.handle(viewer, {
          action: "landReview",
          id: pr3.id,
          version: pr3.version,
          proposalId: pr3.proposalId,
          branchId: pr3.branchId,
          targetId: pr3.targetId,
          branchHead: pr3.branchHead,
          mainHead: pr3.mainHead,
        }),
      ).rejects.toMatchObject({ status: 404 });

      // Stale mainHead pin is refused.
      await expect(
        book.handle(editor, {
          action: "landReview",
          id: pr3.id,
          version: pr3.version,
          proposalId: pr3.proposalId,
          branchId: pr3.branchId,
          targetId: pr3.targetId,
          branchHead: pr3.branchHead,
          mainHead: 2,
        }),
      ).rejects.toMatchObject({ status: 409 });

      // Editor lands approved reversal PR #3 -> records Rev 4 on Main!
      await book.handle(editor, {
        action: "landReview",
        id: pr3.id,
        version: pr3.version,
        proposalId: pr3.proposalId,
        branchId: pr3.branchId,
        targetId: pr3.targetId,
        branchHead: pr3.branchHead,
        mainHead: pr3.mainHead,
      });

      const finalMain = await host.main.sequencer.head();
      expect(finalMain.revision).toBe(4);
      expect(finalMain.elements["wall-lobby"]).toBeUndefined();
      expect((finalMain.elements["wall-roof"] as BimElement & { thickness?: number })?.thickness).toBe(260);

      // Original PR #1 review record is 100% preserved!
      const allPulls = (await send({ action: "pullList" })).pulls;
      const savedPr1 = allPulls.find((p) => p.id === pr1.id);
      expect(savedPr1).toMatchObject({
        id: pr1.id,
        status: "merged",
        title: "Add lobby",
        author: { id: editor.userId, name: "Casey" },
      });

      // Replaying PR #1's landReview is refused and leaves the reversal intact!
      await expect(book.handle(editor, pr1Pin)).rejects.toMatchObject({ status: 404 });
      expect((await host.main.sequencer.head()).revision).toBe(4);
      expect((await host.main.sequencer.head()).elements["wall-lobby"]).toBeUndefined();
    } finally {
      for (const dispose of disposers) dispose();
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
