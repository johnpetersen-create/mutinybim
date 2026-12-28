/**
 * @jest-environment node
 *
 * Merges, rebases and branch-to-branch merges read what names a catalog record with the model's own add-ons in force,
 * as deleting one does. Without them an add-on that is on for one model only had its records taken from under use.
 */
import { asElementId, catalogKey, CATALOG_ENTRY_POINT, commandSchema, DEFAULT_SETTINGS, type BimElement, type CatalogEntryTypeRow, type Command, type MergeResolution, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { acceptBack, forkLineage, lineageLookup, rootLineageOf } from "@permitzip/bim-kernel/lineages";
import { bindModelPacks, contribute, definePack, PackSet, unbindModelPacks, withPackSet } from "@permitzip/bim-kernel/packs";
import { z } from "zod";
import { computeMerge, InMemoryBranchHost, type MergeSides } from "../src";
import { attach, avery, expectAnswer, settle, type Attached } from "./support/b8-branch-host";

const textOf = (from: object, name: string): string => {
  const value: unknown = Reflect.get(from, name);
  return typeof value === "string" ? value : "";
};
const colorOf = (el: BimElement): string => (el.kind === "wall" ? textOf(el.values ?? {}, "zz_color") : "");
/** A made-up add-on's record type, named by a wall's value. */
const COLOR: CatalogEntryTypeRow = {
  type: "zz.color", idPrefix: "zz_color", label: "Color",
  schema: z.looseObject({ type: z.literal("zz.color"), name: z.string() }),
  nameOf: (entry) => textOf(entry, "name"),
  references: {
    plural: "walls",
    find: (elements, key) => Object.values(elements).filter((el) => colorOf(el) !== "" && catalogKey(colorOf(el)) === key).map((el) => ({ id: el.id, name: el.id })),
    rename: () => null,
  },
};
const COLORS = PackSet.create([definePack({ id: "zz", name: "Colors (test)", version: "1.0.0", kernel: "^1.0.0" }, [contribute(CATALOG_ENTRY_POINT, [COLOR])])]);

const bound: string[] = [];
const switchOn = (modelId: string) => {
  bindModelPacks(modelId, COLORS);
  bound.push(modelId);
};
afterEach(() => {
  for (const id of bound.splice(0)) unbindModelPacks(id);
});

const RED = "etype:zz_color:RED";
const WALL = asElementId("w-1");
const paint: Command = { type: "set_element_values", elementIds: [WALL], values: { zz_color: "Red" } };
const strip: Command = { type: "set_element_values", elementIds: [WALL], values: { zz_color: null } };
const remove: Command = { type: "delete_catalog_entry", entryType: "zz.color", name: "Red" };

/** Main with a wall and the color red, and as many branches as asked, each with the add-on on. */
async function project(branches: number, before: readonly Command[] = []) {
  switchOn("site-1");
  let sidesNow: (() => Promise<MergeSides>) | undefined;
  const empty: ModelState = { modelId: "site-1", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const host = await InMemoryBranchHost.start(empty, {}, (session) => {
    sidesNow = session.sides;
    return async (msg) => ({ type: "merge_refused", requestId: msg.requestId, message: "unused" });
  });
  const main = attach(host.main.hub, avery, "main", { modelId: "site-1" });
  await settle();
  const send = async (to: Attached, command: Command) => {
    expect(to.client.submit(command)).toMatchObject({ ok: true });
    await settle();
    expect(to.outcomes.at(-1)).toMatchObject({ status: "committed" });
  };
  const start: readonly Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }], closed: false, size: { thicknessMm: 200, heightMm: 3000 } },
    withPackSet(COLORS, () => commandSchema.parse({ type: "save_catalog_entry", entry: { type: "zz.color", name: "Red" } })),
    ...before,
  ];
  for (const command of start) await send(main, command);
  const lines: { readonly id: string; readonly at: Attached }[] = [];
  for (let i = 0; i < branches; i++) {
    const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name: `Option ${i + 1}` }), "branch_saved");
    switchOn(branch.modelId);
    const served = await host.open(branch.modelId);
    if (!served) throw new Error("branch not served");
    lines.push({ id: branch.branchId, at: attach(served.hub, avery, `branch-${i}`, { modelId: branch.modelId }) });
    await settle();
  }
  return { host, main, lines, send, sides: () => sidesNow?.() };
}

it("a rebase stops a change that names a record Main deleted, and lands once it is dropped", async () => {
  const { main, lines: [a], send } = await project(1);
  if (!a) throw new Error("no branch");
  await send(a.at, paint);
  await send(main, remove);
  const rebase = async (resolutions: MergeResolution[] = []) => expectAnswer(await a.at.client.request({ type: "branch_rebase", resolutions }), "branch_rebase_result");
  expect(await rebase()).toMatchObject({ status: "conflict", conflicts: [{ elementId: WALL, kind: "deleted_on_main", dependentIds: [RED] }] });
  expect(await rebase([{ elementId: WALL, choose: "ours" }])).toMatchObject({ status: "rebased", conflicts: [] });
});

it("a branch-to-branch merge keeps a record the target now names", async () => {
  const { main, lines: [a, b], send } = await project(2);
  if (!a || !b) throw new Error("no branches");
  await send(a.at, remove);
  await send(b.at, paint);
  const preview = expectAnswer(await main.client.request({ type: "branch_merge_into", source: a.id, target: b.id, preview: true }), "branch_merge_into_result");
  expect(preview.conflicts).toMatchObject([{ elementId: RED, kind: "deleted_on_branch", dependentIds: [WALL] }]);
});

it("a merge into Main removes a record no earlier than the change that lets it go, and not at all while Main names it", async () => {
  const snapshot = { responsibilities: [], approvals: [], leads: [], rules: {} };
  const freed = await project(1, [paint]);
  if (!freed.lines[0]) throw new Error("no branch");
  await freed.send(freed.lines[0].at, strip);
  await freed.send(freed.lines[0].at, remove);
  const sides = await freed.sides();
  if (!sides) throw new Error("no merge session");
  expect((await computeMerge(sides, snapshot)).deps.get(asElementId(RED))).toEqual([WALL]);

  const used = await project(1);
  if (!used.lines[0]) throw new Error("no branch");
  await used.send(used.lines[0].at, remove);
  await used.send(used.main, paint);
  const held = await used.sides();
  if (!held) throw new Error("no merge session");
  expect((await computeMerge(held, snapshot)).conflicts).toMatchObject([{ elementId: RED, kind: "deleted_on_branch", dependentIds: [WALL] }]);
});

/** Read the two histories from the same host as the branch merge tests. */
async function acceptFromCopy(p: Awaited<ReturnType<typeof project>>, recordIds: readonly string[]) {
  const sides = await p.sides();
  const head = p.main.client.confirmedModel();
  if (!sides || !head) throw new Error("Missing branch or parent");
  const { branch, branchHead, branchHistory, mainHistory } = sides;
  const revision = branch.baseRevision;
  const created = { createdBy: { provider: "unsigned", subject: avery.id, kind: "person" } as const, createdAt: "2026-01-01T00:00:00Z" };
  const parent = rootLineageOf({ name: "Design", ...created });
  const copy = forkLineage({ id: branch.branchId, parent, revision, parentHead: head.revision, role: "proposal", name: branch.name, ...created });
  return acceptBack({
    lookup: lineageLookup([parent, copy]),
    child: { lineageId: copy.id, head: branchHead, changes: await branchHistory.changesBetween(revision, branchHead.revision) },
    target: { lineageId: parent.id, head, changes: await mainHistory.changesBetween(revision, head.revision) },
    recordIds,
  });
}

it("refuses to accept a wall that names a color the parent removed after the fork", async () => {
  const p = await project(1);
  const [copy] = p.lines;
  if (!copy) throw new Error("no branch");
  await p.send(copy.at, paint);
  await p.send(p.main, remove);
  expect(await acceptFromCopy(p, [WALL])).toMatchObject({
    ok: false, conflicts: [{ elementId: WALL, kind: "deleted_on_main", dependentIds: [RED] }],
    words: "wall w-1 uses Red, which was deleted on Design after this copy was made. Put it back there, change wall w-1 on the copy, or leave wall w-1 out.",
  });
});

it("accepts removal of a color only together with the change that releases it on the parent", async () => {
  const p = await project(1, [paint]);
  const [copy] = p.lines;
  if (!copy) throw new Error("no branch");
  await p.send(copy.at, strip);
  await p.send(copy.at, remove);
  expect(await acceptFromCopy(p, [RED])).toMatchObject({
    ok: false, conflicts: [{ elementId: RED, kind: "deleted_on_branch", dependentIds: [WALL] }],
    words: "Red can't be deleted on Design yet: wall w-1 still uses it there. Pick wall w-1 as well, then accept again.",
  });
  expect(await acceptFromCopy(p, [RED, WALL])).toMatchObject({ ok: true, landing: { ok: true, removedIds: [RED] } });
});

it("requires a new color only when a chosen wall uses it", async () => {
  const p = await project(1);
  const [copy] = p.lines;
  if (!copy) throw new Error("no branch");
  const green = "etype:zz_color:GREEN";
  await p.send(copy.at, withPackSet(COLORS, () => commandSchema.parse({ type: "save_catalog_entry", entry: { type: "zz.color", name: "Green" } })));
  await p.send(copy.at, paint);
  const red = await acceptFromCopy(p, [WALL]);
  expect(red).toMatchObject({ ok: true, landing: { ok: true } });
  if (red.ok && red.landing.ok) expect(red.landing.model.elements[green]).toBeUndefined();
  await p.send(copy.at, { type: "set_element_values", elementIds: [WALL], values: { zz_color: "Green" } });
  await expect(acceptFromCopy(p, [WALL])).rejects.toThrow("wall w-1 uses Green, which is new on this copy. Pick Green as well, then accept again.");
  expect(await acceptFromCopy(p, [WALL, green])).toMatchObject({ ok: true, landing: { ok: true } });
});

it("says to change a use the parent added itself, which the copy can't bring along", async () => {
  const p = await project(1);
  const [copy] = p.lines;
  if (!copy) throw new Error("no branch");
  await p.send(copy.at, remove);
  await p.send(p.main, paint);
  expect(await acceptFromCopy(p, [RED])).toMatchObject({
    ok: false, words: "Red can't be deleted on Design yet: wall w-1 still uses it there. Change wall w-1 on Design first, or leave Red out.",
  });
});

it("names a record both sides changed", async () => {
  const p = await project(1);
  const [copy] = p.lines;
  if (!copy) throw new Error("no branch");
  await p.send(copy.at, { type: "set_element_values", elementIds: [WALL], values: { note: "copy" } });
  await p.send(p.main, { type: "set_element_values", elementIds: [WALL], values: { note: "design" } });
  expect(await acceptFromCopy(p, [WALL])).toMatchObject({
    ok: false, words: "wall w-1 also changed on Design after this copy was made. Compare the two, then leave it out.",
  });
});

it("does not recommend picking a note edit that leaves the target color in use", async () => {
  const note = (value: string): Command => ({ type: "set_element_values", elementIds: [WALL], values: { note: value } });
  const p = await project(1, [note("base")]);
  const [copy] = p.lines;
  if (!copy) throw new Error("no branch");
  await p.send(copy.at, note("copy"));
  await p.send(copy.at, remove);
  await p.send(p.main, paint);
  for (const ids of [[RED], [RED, WALL]]) {
    expect(await acceptFromCopy(p, ids)).toMatchObject({
      ok: false, words: "Red can't be deleted on Design yet: wall w-1 still uses it there. Change wall w-1 on Design first, or leave Red out.",
    });
  }
});
