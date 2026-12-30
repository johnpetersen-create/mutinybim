/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openDb } from "../src/db";
import { ModelStore } from "../src/models";

test("a project pull list reads editor grants once across reviews, then sees revocations on the next request", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hosted-pull-list-"));
  const db = openDb(path.join(dir, "records.sqlite"));
  const store = new ModelStore(dir, undefined, undefined, db);
  const modelId = "m-pull-list";
  const signIn = async (displayName: string) => {
    const userId = randomUUID(), tokenHash = randomUUID();
    await db.createUser({ id: userId, displayName, email: displayName + "@example.test", passwordHash: null });
    await db.createSession(tokenHash, userId, new Date(Date.now() + 120_000), "password");
    return { userId, tokenHash };
  };
  try {
    const owner = await signIn("Robin"), author = await signIn("Alex"), reviewer = await signIn("Sam");
    await db.createModel({ id: modelId, ownerId: owner.userId, name: "Library" });
    await store.create(modelId, "blank");
    for (const { userId } of [author, reviewer]) {
      await db.share({ userId, modelId, invitedBy: owner.userId, role: "edit" });
    }
    const host = await store.host(modelId);
    const book = (await store.mergesFor(modelId))!;
    const count = 8;
    for (let i = 0; i < count; i++) {
      const title = "Study " + i;
      const branch = await host.registry.create({ baseModelId: modelId, name: title, baseRevision: 0, createdBy: author.userId });
      await book.handle(author, { action: "pullCreate", branchId: branch.branchId, title, draft: true,
        mainHead: 0, branchHead: 0, body: "", reviewerIds: [reviewer.userId] });
    }
    const access = jest.spyOn(db, "accessTo");
    const editors = jest.spyOn(db, "modelEditors");
    const person = jest.spyOn(db, "userById");
    const agent = { userId: owner.userId, actorId: `agent:${owner.userId}:list`, actorName: "Assistant", mayComment: false, current: async () => true };
    const list = async (asAgent: boolean) => {
      access.mockClear();
      editors.mockClear();
      person.mockClear();
      const result = asAgent ? await book.forAgent(agent, { action: "pullList" }) : await book.handle(owner, { action: "pullList" });
      if (!("pulls" in result)) throw new Error("Missing review list");
      expect(result.pulls).toHaveLength(count);
      // The viewer is authenticated on entry and again before returning the list.
      expect(access.mock.calls).toEqual([[owner.userId, modelId], [owner.userId, modelId]]);
      expect(editors).toHaveBeenCalledTimes(1);
      if (asAgent) expect(result.candidates).toEqual([]);
      return result;
    };
    for (const asAgent of [false, true]) {
      const result = await list(asAgent);
      expect(person.mock.calls.filter(([id]) => id === reviewer.userId)).toHaveLength(0);
      for (const row of result.pulls) {
        expect(row.blockers).toContain("A required reviewer still needs to approve these changes.");
        expect(row.blockers).not.toContain("The author no longer has edit access.");
      }
    }
    await db.unshare(modelId, reviewer.userId, owner.userId);
    await db.unshare(modelId, author.userId, owner.userId);
    for (const asAgent of [false, true]) {
      const result = await list(asAgent);
      expect(person.mock.calls.filter(([id]) => id === reviewer.userId)).toHaveLength(1);
      expect(result.candidates.map(c => c.id)).not.toContain(reviewer.userId);
      for (const row of result.pulls) {
        expect(row.blockers).toContain("A required reviewer cannot independently review these changes.");
        expect(row.blockers).toContain("The author no longer has edit access.");
      }
    }
    await expect(book.handle(author, { action: "pullList" })).rejects.toMatchObject({ status: 404 });
  } finally {
    jest.restoreAllMocks();
    await store.flush();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
