/**
 * @jest-environment node
 *
 * Merging X into B when B already has X's work through other branches: X into
 * A, then A into B, or A into Main before B started. Compared with the fork,
 * X deleting one of those records read as no change at all, so B kept it and
 * the answer said B had everything. X or B changing one read as two separate
 * additions.
 */
import type { BimElement, BranchRef, Changeset, Command, ModelState } from "@permitzip/bim-kernel";
import { computeBranchMergeInto, MAX_CARRYING_BRANCHES } from "../src";
import { expectAnswer } from "./support/b8-branch-host";
import { project, remove, rename, room, type Project } from "./support/merge-project";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";

const preview = (p: Project, x: Parameters<Project["ask"]>[0], b: Parameters<Project["ask"]>[1]) => p.ask(x, b, { preview: true });

/** X makes three rooms. They reach B through A. */
async function through(via: "a branch" | "Main") {
  const p = await project();
  const x = await p.fork("X");
  const a = await p.fork("A");
  const early = via === "a branch" ? await p.fork("B") : null;
  await p.send(x.at, room("101"), room("102"), room("103"));
  await p.merge(x, a);
  if (early) await p.merge(a, early);
  else await p.toMain(a);
  const b = early ?? (await p.fork("B"));
  expect(await b.record("101")).toBeDefined();
  return { ...p, x, a, b };
}

describe.each(["a branch", "Main"] as const)("X's work came to B through %s", (via) => {
  it("X deleted a record: the merge deletes it, and one undo brings it back", async () => {
    const p = await through(via);
    await p.send(p.x.at, remove("101", "102"));
    expect(await preview(p, p.x, p.b)).toMatchObject({ status: "preview", creates: [], edits: [], deletes: ["101", "102"], conflicts: [] });
    const landed = await p.merge(p.x, p.b);
    expect(landed).toMatchObject({ status: "merged", deletes: ["101", "102"] });
    expect(landed.notDeleted).toBeUndefined();
    expect(await p.b.record("101")).toBeUndefined();
    expect(await p.b.record("103")).toBeDefined();
    if (landed.revision === undefined) throw new Error("no revision");
    await p.send(p.b.at, { type: "undo", revision: landed.revision } as Command);
    expect(await p.b.record("101")).toBeDefined();
    expect(await p.b.record("102")).toBeDefined();
  });

  it("B changed it, then X deleted it: a conflict a person decides", async () => {
    const p = await through(via);
    await p.send(p.b.at, rename("101", "Lab"));
    await p.send(p.x.at, remove("101"));
    const seen = await preview(p, p.x, p.b);
    expect(seen).toMatchObject({ status: "conflict", deletes: [], conflicts: [{ elementId: "101", kind: "deleted_on_branch" }] });
  });

  it("X changed it and B didn't: a plain change, no conflict", async () => {
    const p = await through(via);
    await p.send(p.x.at, rename("102", "Lab"));
    expect(await preview(p, p.x, p.b)).toMatchObject({ status: "preview", creates: [], edits: ["102"], conflicts: [] });
  });

  it("B deleted it and X didn't touch it since: it stays deleted", async () => {
    const p = await through(via);
    await p.send(p.b.at, remove("103"));
    expect(await preview(p, p.x, p.b)).toMatchObject({ status: "up_to_date", creates: [], message: 'There are no pending changes from "X" to "B". The branches can still differ. Compare the records you need on both branches.' });
  });

  it("X deleted it and made it again with the same id: a change, not a second record", async () => {
    const p = await through(via);
    await p.send(p.x.at, remove("101"), room("101"), rename("101", "Lab"));
    expect(await preview(p, p.x, p.b)).toMatchObject({ status: "preview", creates: [], edits: ["101"], deletes: [], conflicts: [] });
  });
});

it("refuses to restore a deleted room after a carrying branch rebased between preview and apply", async () => {
  const p = await through("a branch");
  await p.send(p.b.at, remove("101"));
  await p.send(p.x.at, room("301"));
  const seen = await preview(p, p.x, p.b);
  expect(seen).toMatchObject({ status: "preview", creates: ["301"], edits: [], deletes: [] });
  await p.send(p.main, room("201"));
  expect(expectAnswer(await p.a.at.client.request({ type: "branch_rebase" }), "branch_rebase_result").status).toBe("rebased");
  expect(JSON.stringify(seen)).not.toContain(p.a.id);
  const { sourceHead, targetHead, sourceStart, targetStart } = seen;
  const reply = await p.main.client.request({ type: "branch_merge_into", source: p.x.id, target: p.b.id, expect: { sourceHead, targetHead, sourceStart, targetStart } });
  expect(reply).toMatchObject({ type: "request_refused", reason: expect.stringContaining("Preview") });
  expect(await p.b.record("101")).toBeUndefined();
  expect(await p.b.record("301")).toBeUndefined();
});

it("follows work through two branches in a row", async () => {
  const p = await project();
  const [x, a, c, b] = [await p.fork("X"), await p.fork("A"), await p.fork("C"), await p.fork("B")];
  await p.send(x.at, room("101"), room("102"));
  await p.merge(x, a);
  await p.merge(a, c);
  await p.merge(c, b);
  await p.send(x.at, remove("101"));
  expect(await preview(p, x, b)).toMatchObject({ status: "preview", deletes: ["101"], conflicts: [] });
});

describe("X started from A", () => {
  it("after A was merged into B: B is not taken to have what A did in between", async () => {
    const p = await project();
    const [a, b] = [await p.fork("A"), await p.fork("B")];
    await p.send(a.at, room("101"), room("102"));
    await p.merge(a, b);
    await p.send(a.at, rename("101", "Lab"));
    const x = await p.fork("X", a.at);
    await p.send(x.at, remove("102"));
    // A's later rename is new to B, and X's deletion of what B has carries.
    expect(await preview(p, x, b)).toMatchObject({ status: "preview", creates: [], edits: ["101"], deletes: ["102"], conflicts: [] });
  });

  it("before A was merged into B: the same as if X's own work had come", async () => {
    const p = await project();
    const [a, b] = [await p.fork("A"), await p.fork("B")];
    await p.send(a.at, room("101"), room("102"));
    const x = await p.fork("X", a.at);
    await p.send(a.at, rename("101", "Lab"));
    await p.merge(a, b);
    await p.send(x.at, remove("102"));
    expect(await preview(p, x, b)).toMatchObject({ status: "preview", creates: [], edits: [], deletes: ["102"], conflicts: [] });
  });

  it("through C, after A was merged into B: A's later work is still new to B", async () => {
    const p = await project();
    const [a, b] = [await p.fork("A"), await p.fork("B")];
    await p.send(a.at, room("101"), room("102"));
    await p.merge(a, b);
    await p.send(a.at, rename("101", "Lab"));
    const c = await p.fork("C", a.at);
    await p.send(c.at, room("103"));
    const x = await p.fork("X", c.at);
    await p.send(x.at, remove("102"));
    expect(await preview(p, x, b)).toMatchObject({ status: "preview", creates: ["103"], edits: ["101"], deletes: ["102"], conflicts: [] });
  });

  it("and deletes a record B changed, after A changed it too: a conflict", async () => {
    const p = await project();
    const [a, b] = [await p.fork("A"), await p.fork("B")];
    await p.send(a.at, room("101"));
    await p.merge(a, b);
    await p.send(a.at, rename("101", "Lab"));
    await p.send(b.at, rename("101", "Store"));
    const x = await p.fork("X", a.at);
    await p.send(x.at, remove("101"));
    expect(await preview(p, x, b)).toMatchObject({ status: "conflict", deletes: [], conflicts: [{ elementId: "101" }] });
  });

  it("and A merged into Main before B started: X's deletion carries", async () => {
    const p = await project();
    const a = await p.fork("A");
    await p.send(a.at, room("101"), room("102"));
    const x = await p.fork("X", a.at);
    await p.toMain(a);
    const b = await p.fork("B");
    await p.send(x.at, remove("101"));
    expect(await preview(p, x, b)).toMatchObject({ status: "preview", creates: [], deletes: ["101"], conflicts: [] });
  });
});

it("X started from A, and A took the work back before its merge into B: B never had it, so it is a conflict", async () => {
  const p = await project();
  const [a, b] = [await p.fork("A"), await p.fork("B")];
  await p.send(a.at, room("101"));
  await p.send(a.at, rename("101", "Lab"));
  const renamed = await a.head();
  const x = await p.fork("X", a.at);
  await p.send(a.at, { type: "undo", revision: renamed } as Command);
  await p.merge(a, b);
  await p.send(x.at, room("102"));
  expect(await preview(p, x, b)).toMatchObject({ status: "conflict", conflicts: [{ elementId: "101" }] });
});

it("A started from X: X deleting what A took along carries", async () => {
  const p = await project();
  const [x, b] = [await p.fork("X"), await p.fork("B")];
  await p.send(x.at, room("101"), room("102"));
  const a = await p.fork("A", x.at);
  await p.send(x.at, rename("102", "Lab"));
  await p.merge(a, b);
  await p.send(x.at, remove("101"));
  expect(await preview(p, x, b)).toMatchObject({ status: "preview", creates: [], edits: ["102"], deletes: ["101"], conflicts: [] });
});

describe("A changed the record X deleted", () => {
  it("before its merge into B: a conflict", async () => {
    const p = await project();
    const [x, a, b] = [await p.fork("X"), await p.fork("A"), await p.fork("B")];
    await p.send(x.at, room("101"));
    await p.merge(x, a);
    await p.send(a.at, rename("101", "Lab"));
    await p.merge(a, b);
    await p.send(x.at, remove("101"));
    expect(await preview(p, x, b)).toMatchObject({ status: "conflict", deletes: [], conflicts: [{ elementId: "101" }] });
  });

  it("after its merge into B: B's untouched copy goes, shown in the preview, and A's change is a conflict when A merges again", async () => {
    const p = await through("a branch");
    await p.send(p.a.at, rename("101", "Lab"));
    await p.send(p.x.at, remove("101"));
    expect(await preview(p, p.x, p.b)).toMatchObject({ status: "preview", deletes: ["101"], conflicts: [] });
    await p.merge(p.x, p.b);
    expect(await preview(p, p.a, p.b)).toMatchObject({ status: "conflict", conflicts: [{ elementId: "101", kind: "deleted_on_main" }] });
  });
});

describe("A started from P, and P is rebased once A is closed: A's start then names other work", () => {
  const nested = async () => {
    const p = await project();
    const [parent, x, b] = [await p.fork("P"), await p.fork("X"), await p.fork("B")];
    await p.send(parent.at, room("401"));
    const a = await p.fork("A", parent.at);
    await p.send(x.at, room("101"));
    await p.merge(x, a);
    await p.merge(a, b);
    await p.send(x.at, remove("101"));
    await p.send(p.main, room("201"));
    const move = async () => {
      expectAnswer(await a.at.client.request({ type: "branch_close", branchId: a.id }), "branch_saved");
      expect(expectAnswer(await parent.at.client.request({ type: "branch_rebase" }), "branch_rebase_result").status).toBe("rebased");
    };
    return { ...p, x, a, b, move };
  };

  it("before the preview: nothing is deleted, and it is listed", async () => {
    const p = await nested();
    await p.move();
    expect(await preview(p, p.x, p.b)).toMatchObject({ deletes: [], notDeleted: [{ elementId: "101" }] });
  });

  it("between the preview and the apply: refused", async () => {
    const p = await nested();
    const { status, deletes, sourceHead, targetHead, sourceStart, targetStart } = await preview(p, p.x, p.b);
    expect({ status, deletes }).toEqual({ status: "preview", deletes: ["101"] });
    await p.move();
    const reply = await p.main.client.request({ type: "branch_merge_into", source: p.x.id, target: p.b.id, expect: { sourceHead, targetHead, sourceStart, targetStart } });
    expect(reply).toMatchObject({ type: "request_refused", reason: expect.stringContaining("Preview") });
    expect(await p.b.record("101")).toBeDefined();
  });

  it("while the merge is being worked out: refused", async () => {
    const p = await nested();
    const line = p.host.line.bind(p.host);
    jest.spyOn(p.host, "line").mockImplementation(async (id) => {
      if (id === p.a.id) await p.move();
      return line(id);
    });
    const reply = await p.main.client.request({ type: "branch_merge_into", source: p.x.id, target: p.b.id, preview: true });
    expect(reply).toMatchObject({ type: "request_refused", reason: expect.stringContaining("Preview") });
  });
});

describe("the target deleted a record in a merge from A, numbered before A moved to B", () => {
  const el = (mark: string): BimElement => ({ id: "p1", kind: "space", name: mark, number: "p1", version: 1, authoredRev: {} }) as unknown as BimElement;
  const at = (revision: number, was: string | null, now: string | null, command: object = { type: "edit_space" }): Changeset =>
    ({ revision, committedAt: "2026-11-01T06:00:00Z", command, elements: now ? [el(now)] : [], removedIds: now ? [] : ["p1"], before: { p1: was ? el(was) : null } }) as unknown as Changeset;
  const line = (changes: Changeset[], head: number, now: string | null) => {
    const seed = createDemoModel("site-1");
    const { p1: _, ...others } = { ...seed.elements, p1: null };
    const model = { ...seed, revision: head, elements: now ? { ...others, p1: el(now) } : others } as unknown as ModelState;
    return { head: async () => model, history: { headRevision: async () => head, elementsAt: async () => ({}), settingsAt: async () => model.settings, changesBetween: async (from: number, to: number) => changes.filter((c) => c.revision > from && c.revision <= to) } };
  };
  const branch = (id: string, over: object) => ({ branchId: id, modelId: `site-1~${id}`, baseModelId: "site-1", name: id, state: "open", createdBy: "avery", createdAt: "", ...over }) as unknown as BranchRef;

  // B's own work deleted the same record. X and A both start from B now, and X made it again.
  it.each([["below A's start", 11], ["at A's start", 12], ["above A's head", 14]])("%s: X making it again is a conflict, not a new record", async (_, sourceRevision) => {
    const landed = at(11, "Office", null, { type: "merge_branch_part", branchModelId: "site-1~a", discipline: "branch", label: "Merge", sourceRevision });
    const { plan } = await computeBranchMergeInto({
      source: branch("x", { baseRevision: 12, parentBranchId: "b" }), target: branch("t", { baseRevision: 11 }), ancestorRevision: 10,
      sourceLine: line([at(11, "Office", null), { ...at(12, null, null), removedIds: [], before: {} }, at(13, null, "Lab")], 13, "Lab"),
      targetLine: line([landed], 11, null),
      carrying: async () => ({ start: { baseRevision: 12, parentBranchId: "b" }, sharedRevision: 12, history: line([], 12, null).history }),
    });
    expect(plan.creates).toEqual([]);
    expect(plan.conflicts).toMatchObject([{ elementId: "p1" }]);
  });
});

it("carries X going back to an earlier version of a record B got changed", async () => {
  const p = await project();
  await p.send(p.main, room("101"));
  const [x, a, b] = [await p.fork("X"), await p.fork("A"), await p.fork("B")];
  await p.send(x.at, rename("101", "Lab"));
  await p.merge(x, a);
  await p.merge(a, b);
  await p.send(x.at, rename("101", "Office"));
  expect(await preview(p, x, b)).toMatchObject({ status: "preview", edits: ["101"], conflicts: [] });
});

it("leaves a record A chose to keep after X deleted it, and doesn't ask again", async () => {
  const p = await project();
  const [x, a, b] = [await p.fork("X"), await p.fork("A"), await p.fork("B")];
  await p.send(x.at, room("101"), room("102"));
  await p.merge(x, a);
  await p.send(x.at, remove("101"), rename("102", "Lab"));
  const keep = { resolutions: [{ elementId: "101", choose: "ours" }] };
  const seen = await p.ask(x, a, { preview: true, ...keep });
  await p.ask(x, a, { ...keep, expect: { sourceHead: seen.sourceHead, targetHead: seen.targetHead } });
  expect(await a.record("101")).toBeDefined();
  await p.merge(a, b);
  const answer = await preview(p, x, b);
  expect(answer).toMatchObject({ status: "up_to_date", deletes: [], conflicts: [] });
  expect(answer.notDeleted).toBeUndefined();
});

describe("when the history can't prove it, the merge deletes nothing and says what is left", () => {
  const left = { status: "up_to_date", deletes: [], conflicts: [], notDeleted: [{ elementId: "101", name: "Office" }] };

  it("A carried picked records only", async () => {
    const p = await project();
    const [x, a, b] = [await p.fork("X"), await p.fork("A"), await p.fork("B")];
    await p.send(x.at, room("101"), room("102"));
    await p.ask(x, a, { includeIds: ["101"] });
    await p.merge(a, b);
    await p.send(x.at, remove("101", "102"));
    const answer = await preview(p, x, b);
    expect(answer).toMatchObject(left);
    expect(answer.message).not.toContain("already has everything");
    expect(answer.message).toContain('"X" deleted 1 record that "B" still has: Office (101).');
    expect(answer.message).toContain('Delete it on "B" if it should go.');
  });

  it("picked records came straight from X", async () => {
    const p = await project();
    const [x, b] = [await p.fork("X"), await p.fork("B")];
    await p.send(x.at, room("101"), room("102"));
    await p.ask(x, b, { includeIds: ["101"] });
    await p.send(x.at, remove("101", "102"));
    expect(await preview(p, x, b)).toMatchObject(left);
  });

  it("A moved to a new start after it was merged", async () => {
    const p = await project();
    const [x, a, b] = [await p.fork("X"), await p.fork("A"), await p.fork("B")];
    await p.send(x.at, room("101"), room("102"));
    await p.merge(x, a);
    await p.merge(a, b);
    await p.send(p.main, room("201"));
    expect(expectAnswer(await a.at.client.request({ type: "branch_rebase" }), "branch_rebase_result").status).toBe("rebased");
    await p.send(x.at, remove("101"));
    expect(await preview(p, x, b)).toMatchObject(left);
  });

  it("the list comes with what the merge does change", async () => {
    const p = await project();
    const [x, b] = [await p.fork("X"), await p.fork("B")];
    await p.send(x.at, room("101"));
    await p.ask(x, b, { includeIds: ["101"] });
    await p.send(x.at, remove("101"), room("301"));
    expect(await preview(p, x, b)).toMatchObject({ ...left, status: "preview", creates: ["301"] });
    expect(await p.merge(x, b)).toMatchObject({ ...left, status: "merged" });
    expect(await b.record("101")).toBeDefined();
  });

  it("follows eight branches, then says the check was cut short", async () => {
    const p = await project();
    const x = await p.fork("X");
    const b = await p.fork("B");
    const ids = Array.from({ length: MAX_CARRYING_BRANCHES + 1 }, (_, i) => `${501 + i}`);
    for (const id of ids) {
      await p.send(x.at, room(id));
      const a = await p.fork(`A${id}`);
      // Each brings one new room: the rooms before it are on B already.
      await p.merge(x, a);
      await p.merge(a, b);
    }
    await p.send(x.at, remove(...ids));
    const answer = await preview(p, x, b);
    expect(answer.checkCutShort).toBe(true);
    expect(answer.message).toContain("stopped early");
    expect(answer.deletes).toEqual(ids.slice(0, MAX_CARRYING_BRANCHES));
    expect(answer.notDeleted).toEqual([{ elementId: ids.at(-1), name: "Office" }]);
  }, 60_000);
});

it("reads no other branch when nothing X changed came through one", async () => {
  const p = await project();
  const [x, a, b] = [await p.fork("X"), await p.fork("A"), await p.fork("B")];
  await p.send(a.at, room("201"));
  await p.merge(a, b);
  await p.send(x.at, room("101"));
  const line = jest.spyOn(p.host, "line");
  expect(await preview(p, x, b)).toMatchObject({ status: "preview", creates: ["101"] });
  expect(line.mock.calls.map(([id]) => id).sort()).toEqual([x.id, b.id].sort());
});
