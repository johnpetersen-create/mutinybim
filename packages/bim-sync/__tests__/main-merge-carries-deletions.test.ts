/**
 * @jest-environment node
 *
 * X's work reached Main through A. Merging X into Main, or updating X from
 * Main, then has to know Main got those records from X: X deleting one read
 * as no change at all (it stayed on Main, and came back on X), and X or Main
 * changing one read as two separate additions.
 */
import { MODEL_SETTINGS_MERGE_ID, type Command, type Responsibility } from "@permitzip/bim-kernel";
import { MAX_CARRYING_BRANCHES } from "../src";
import { expectAnswer } from "./support/b8-branch-host";
import { project, remove, rename, room } from "./support/merge-project";

const doe: Responsibility = { id: "44444444-4444-4444-8444-444444444444", party: { kind: "person", ref: "user-doe", label: "R. Doe" }, discipline: "architecture", acceptedAt: "2026-11-01T05:00:00Z" };

/** X makes three rooms. A takes them to Main. */
async function throughA(responsibilities: readonly Responsibility[] = []) {
  const p = await project(responsibilities);
  const [x, a] = [await p.fork("X"), await p.fork("A")];
  await p.send(x.at, room("101"), room("102"), room("103"));
  await p.merge(x, a);
  const seen = await p.shown(a);
  for (const part of seen.parts) p.approve(part.deltaDigest, seen.branchHead, responsibilities[0] ?? null);
  expect(await p.apply(a)).toMatchObject({ allLanded: true });
  expect(await p.onMain("101")).toBeDefined();
  const update = async () => expectAnswer(await x.at.client.request({ type: "branch_rebase" }), "branch_rebase_result");
  return { ...p, x, a, update };
}

/** While set, the host reads as a server from before this rule did. */
let mockOlderServer = false;
jest.mock("../src/branches/received", () => {
  const actual = jest.requireActual<typeof import("../src/branches/received")>("../src/branches/received");
  const { NOTHING_RECEIVED } = jest.requireActual<typeof import("@permitzip/bim-kernel")>("@permitzip/bim-kernel");
  const receivedReader: typeof actual.receivedReader = (...args) => {
    const read = actual.receivedReader(...args);
    return async (sides) => (mockOlderServer ? { received: NOTHING_RECEIVED, cutShort: false } : read(sides));
  };
  return { ...actual, receivedReader };
});

describe("merging X into Main", () => {
  it("deletes what X deleted, shown before anyone approves, and one undo brings it back", async () => {
    const p = await throughA();
    await p.send(p.x.at, remove("101", "102"));
    const seen = await p.shown(p.x);
    expect(seen).toMatchObject({ conflicts: [], parts: [{ elementIds: ["101", "102"] }] });
    expect(seen.notDeleted).toBeUndefined();
    // Nobody approved it: nothing lands.
    expect(await p.apply(p.x)).toMatchObject({ landed: [], allLanded: false });
    expect(await p.onMain("101")).toBeDefined();
    const { landed } = await p.toMain(p.x);
    expect(await p.onMain("101")).toBeUndefined();
    expect(await p.onMain("103")).toBeDefined();
    await p.send(p.main, { type: "undo", revision: landed[0]?.revision ?? 0 } as Command);
    expect(await p.onMain("101")).toBeDefined();
    expect(await p.onMain("102")).toBeDefined();
  });

  it("is a conflict when Main changed the record", async () => {
    const p = await throughA();
    await p.send(p.main, rename("101", "Lab"));
    await p.send(p.x.at, remove("101"));
    expect((await p.shown(p.x)).conflicts).toMatchObject([{ elementId: "101", kind: "deleted_on_branch" }]);
  });

  it("brings X's later change as a plain change, and leaves what Main deleted deleted", async () => {
    const p = await throughA();
    await p.send(p.x.at, rename("102", "Lab"));
    await p.send(p.main, remove("103"));
    expect(await p.shown(p.x)).toMatchObject({ conflicts: [], parts: [{ elementIds: ["102"] }] });
  });

  it.each([["after it arrived", "Architecture has a conflict with Main to resolve on the branch first."], ["as it arrived", "Wall w1 is locked as existing conditions (Stays), so it can't be changed. Unlock it first"]])("doesn't delete a wall locked on Main %s, and says why", async (when, words) => {
    const p = await project();
    const [x, a] = [await p.fork("X"), await p.fork("A")];
    const lock = { type: "lock_elements", elementIds: ["w1"], state: "existing", reason: "Stays" } as Command;
    await p.send(x.at, { type: "create_level", levelId: "lvl-g", name: "Ground", elevationMm: 0 } as Command,
      { type: "create_element", kind: "wall", elementId: "w1", levelId: "lvl-g", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 150 } } as Command);
    if (when === "as it arrived") await p.send(x.at, lock);
    await p.merge(x, a);
    await p.toMain(a);
    if (when === "as it arrived") await p.send(x.at, { type: "unlock_elements", elementIds: ["w1"] } as Command);
    else await p.send(p.main, lock);
    await p.send(x.at, { type: "delete_elements", ids: ["w1"], policy: "refuse" } as Command);
    const seen = await p.shown(x);
    for (const part of seen.parts) p.approve(part.deltaDigest, seen.branchHead);
    const applied = await p.apply(x);
    expect(applied).toMatchObject({ landed: [], waiting: [{ words }], allLanded: false });
    expect(await p.onMain("w1")).toBeDefined();
  });

  it("waits for the person responsible for the deleted record's discipline", async () => {
    const p = await throughA([doe]);
    await p.send(p.x.at, remove("101"));
    const seen = await p.shown(p.x);
    expect(seen.parts).toMatchObject([{ discipline: "architecture", elementIds: ["101"], approvers: ["R. Doe"] }]);
    const digest = seen.parts[0]?.deltaDigest ?? "";
    // The model owner's approval doesn't stand in for theirs.
    p.approve(digest, seen.branchHead);
    expect(await p.apply(p.x)).toMatchObject({ landed: [], allLanded: false });
    p.approve(digest, seen.branchHead, doe);
    expect(await p.apply(p.x)).toMatchObject({ allLanded: true });
    expect(await p.onMain("101")).toBeUndefined();
  });

  it("an approval given on a preview that didn't show the deletion lands nothing", async () => {
    const p = await throughA();
    await p.send(p.x.at, room("301"), remove("101"));
    mockOlderServer = true;
    const old = await p.shown(p.x);
    mockOlderServer = false;
    // The same revisions, and it lists the deletion as left on Main.
    expect(old).toMatchObject({ parts: [{ elementIds: ["301"] }], notDeleted: [{ elementId: "101" }] });
    const now = await p.shown(p.x);
    expect([now.branchHead, now.mainHead]).toEqual([old.branchHead, old.mainHead]);
    expect(now.parts.flatMap((part) => part.elementIds).sort()).toEqual(["101", "301"]);
    p.approve(old.parts[0]?.deltaDigest ?? "", old.branchHead);
    expect(await p.apply(p.x)).toMatchObject({ landed: [], allLanded: false });
    expect([await p.onMain("101"), await p.onMain("301")].map(Boolean)).toEqual([true, false]);
  });

  it("lists what the history can't prove, and deletes nothing", async () => {
    const p = await project();
    const [x, a] = [await p.fork("X"), await p.fork("A")];
    await p.send(x.at, room("101"), room("102"));
    await p.ask(x, a, { includeIds: ["101"] });
    await p.toMain(a);
    await p.send(x.at, remove("101", "102"));
    // Neither side has 102. Main still has 101, so it isn't "already there".
    expect(await p.shown(x)).toMatchObject({ parts: [], conflicts: [], alreadyOnMain: 1, notDeleted: [{ elementId: "101", name: "Office" }] });
  });

  it("follows eight branches, then says the check was cut short", async () => {
    const p = await project();
    const x = await p.fork("X");
    const ids = Array.from({ length: MAX_CARRYING_BRANCHES + 1 }, (_, i) => `${501 + i}`);
    for (const id of ids) {
      await p.send(x.at, room(id));
      const a = await p.fork(`A${id}`);
      await p.merge(x, a);
      await p.toMain(a);
    }
    await p.send(x.at, remove(...ids));
    const seen = await p.shown(x);
    expect(seen).toMatchObject({ checkCutShort: true, parts: [{ elementIds: ids.slice(0, MAX_CARRYING_BRANCHES) }], notDeleted: [{ elementId: ids.at(-1) }] });
  }, 60_000);

  it("reads no other branch when nothing X changed came through one", async () => {
    const p = await project();
    const [x, a] = [await p.fork("X"), await p.fork("A")];
    await p.send(a.at, room("201"));
    await p.toMain(a);
    await p.send(x.at, room("101"));
    const line = jest.spyOn(p.host, "line");
    expect(await p.shown(x)).toMatchObject({ parts: [{ elementIds: ["101"] }] });
    expect(line.mock.calls.map(([id]) => id)).not.toContain(a.id);
  });
});

describe("updating X from Main", () => {
  it("doesn't bring back what X deleted, and X's merge then deletes it on Main", async () => {
    const p = await throughA();
    await p.send(p.x.at, remove("101"));
    expect(await p.update()).toMatchObject({ status: "rebased", conflicts: [] });
    expect(await p.x.record("101")).toBeUndefined();
    expect(await p.x.record("102")).toBeDefined();
    await p.toMain(p.x);
    expect(await p.onMain("101")).toBeUndefined();
  });

  it("is a conflict when Main changed what X deleted", async () => {
    const p = await throughA();
    await p.send(p.main, rename("101", "Lab"));
    await p.send(p.x.at, remove("101"));
    expect(await p.update()).toMatchObject({ status: "conflict", conflicts: [{ elementId: "101", kind: "deleted_on_branch" }] });
    expect(await p.x.record("101")).toBeUndefined();
  });

  it("takes Main's change to a record X didn't touch since, and keeps X's own", async () => {
    const p = await throughA();
    await p.send(p.main, rename("101", "Lab"));
    await p.send(p.x.at, rename("102", "Store"));
    expect(await p.update()).toMatchObject({ status: "rebased", conflicts: [] });
    expect(await p.x.record("101")).toMatchObject({ name: "Lab" });
    expect(await p.x.record("102")).toMatchObject({ name: "Store" });
  });

  it("says what came back when the history can't prove it", async () => {
    const p = await project();
    const [x, a] = [await p.fork("X"), await p.fork("A")];
    await p.send(x.at, room("101"));
    await p.ask(x, a, { includeIds: ["101"] });
    await p.toMain(a);
    await p.send(x.at, remove("101"));
    const answer = expectAnswer(await x.at.client.request({ type: "branch_rebase" }), "branch_rebase_result");
    expect(answer).toMatchObject({ status: "rebased", notDeleted: [{ elementId: "101", name: "Office" }] });
    expect(answer.message).toContain('"X" deleted 1 record that Main still has: Office (101).');
    expect(await x.record("101")).toBeDefined();
  });

  it("X and A updating at the same time both finish", async () => {
    const p = await project();
    const [x, a, c] = [await p.fork("X"), await p.fork("A"), await p.fork("C")];
    await p.send(x.at, room("101"));
    await p.send(a.at, room("201"));
    await p.merge(x, a);
    await p.merge(a, x);
    await p.merge(x, c);
    await p.merge(a, c);
    await p.toMain(c);
    await p.send(x.at, remove("101", "201"));
    await p.send(a.at, remove("101", "201"));
    const update = async (b: typeof x) => expectAnswer(await b.at.client.request({ type: "branch_rebase" }), "branch_rebase_result").status;
    expect(await Promise.all([update(x), update(a)])).toEqual(["rebased", "rebased"]);
  }, 20_000);
});

it("X merged one part into Main itself: its later change and deletion there are for B to decide", async () => {
  const p = await project([doe]);
  const x = await p.fork("X");
  await p.send(x.at, room("101"), room("102"), { type: "create_view", viewId: "v1", viewType: "floor_plan", name: "Plan", props: { discipline: "mechanical", level: "Level 1", scale: 48 } } as Command);
  const seen = await p.shown(x);
  const rooms = seen.parts.find((part) => part.elementIds.includes("101" as never));
  p.approve(rooms?.deltaDigest ?? "", seen.branchHead, doe);
  expect(await p.apply(x)).toMatchObject({ landed: [{ elementIds: ["101", "102"] }], allLanded: false });
  const b = await p.fork("B");
  await p.send(x.at, rename("101", "Lab"), remove("102"));
  const answer = await p.ask(x, b, { preview: true });
  expect(answer).toMatchObject({ status: "conflict", deletes: [] });
  expect(answer.conflicts.map((c) => c.elementId).filter((id) => id !== MODEL_SETTINGS_MERGE_ID).sort()).toEqual(["101", "102"]);
});

it.each(["Main", "P"])("after the parent P merged into Main, work that came through A, started from %s", async (startedFrom) => {
  const p = await project();
  const parent = await p.fork("P");
  await p.send(parent.at, room("301"));
  const [x, y] = [await p.fork("X", parent.at), await p.fork("Y", parent.at)];
  const a = await p.fork("A", startedFrom === "P" ? parent.at : undefined);
  await p.send(x.at, room("101"));
  await p.send(y.at, room("201"));
  await p.merge(x, a);
  await p.merge(y, a);
  await p.toMain(parent);
  await p.toMain(a);
  await p.send(x.at, remove("101"));
  await p.send(y.at, remove("201"));
  const updated = expectAnswer(await y.at.client.request({ type: "branch_rebase" }), "branch_rebase_result");
  expect(updated.status).toBe("rebased");
  const seen = await p.shown(x);
  if (startedFrom === "P") {
    // A is closed, so P could have been rebased since: A's start proves nothing. Both are listed, none is deleted.
    expect(updated.notDeleted).toEqual([{ elementId: "201", name: "Office" }]);
    expect(seen).toMatchObject({ parts: [], notDeleted: [{ elementId: "101", name: "Office" }] });
    return;
  }
  expect(updated).not.toHaveProperty("notDeleted");
  expect(await y.record("201")).toBeUndefined();
  expect(seen.parts.flatMap((part) => part.elementIds)).toEqual(["101"]);
  await p.toMain(x);
  expect([await p.onMain("101"), await p.onMain("201"), await p.onMain("301")].map(Boolean)).toEqual([false, true, true]);
});

it("a branch started from another one deletes there what came through a third, and gets nothing back when it updates", async () => {
  const p = await project();
  const parent = await p.fork("P");
  const [x, y, a] = [await p.fork("X", parent.at), await p.fork("Y", parent.at), await p.fork("A")];
  await p.send(x.at, room("101"));
  await p.send(y.at, room("201"));
  await p.merge(x, a);
  await p.merge(y, a);
  await p.merge(a, parent);
  await p.send(x.at, remove("101"));
  await p.send(y.at, remove("201"));
  expect(expectAnswer(await y.at.client.request({ type: "branch_rebase" }), "branch_rebase_result")).not.toHaveProperty("notDeleted");
  expect(await y.record("201")).toBeUndefined();
  await p.toMain(x);
  expect([await parent.record("101"), await parent.record("201")].map(Boolean)).toEqual([false, true]);
});
