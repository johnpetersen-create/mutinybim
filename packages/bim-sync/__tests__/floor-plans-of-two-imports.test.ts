/**
 * @jest-environment node
 *
 * Two files of one building are imported from one Main, and each import makes the plan of a floor they share: one id,
 * two boxes. The second branch still merges, and Main's plan stays, while nobody edited the branch's copy. An edited
 * copy, or any other record both sides added, conflicts as before. Fails without the rule: the plan holds back
 * everything filed with it.
 */
import { asElementId, levelFloorPlans, threeWayMerge, type BimElement, type Command, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { expectAnswer, settle } from "./support/b8-branch-host";
import { project, type Project } from "./support/merge-project";

const PLAN = "floor-plan-lvl-g";
const GROUND = { type: "create_level", levelId: "lvl-g", name: "Ground", elevationMm: 50_000 } as Command;
const wall = (elementId: string, length: number) => ({ type: "create_element", kind: "wall", elementId, levelId: "lvl-g", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: length, y: 0 } }, size: { thicknessMm: 150 } }) as Command;
const crop = (max: number) => ({ type: "set_view_crop", viewId: PLAN, crop: { min: { x: 0, y: 0 }, max: { x: max, y: max } } }) as Command;
const placed: readonly Command[] = [
  { type: "create_sheet", sheetId: "s-1", number: "A-901", name: "Ground" } as Command,
  { type: "place_viewport", viewportId: "vp-1", sheetId: "s-1", viewId: PLAN, center: { x: 200, y: 200 }, scale: 96 } as Command,
];

type Branch = Awaited<ReturnType<Project["fork"]>>;

/** What an import leaves on its branch: a wall of its own, and the plan of the floor. */
async function imported(p: Project, name: string, length: number): Promise<Branch> {
  const b = await p.fork(name);
  await p.send(b.at, wall(`wall-${name}`, length));
  const served = await p.host.open((await p.host.registry.list("site-1")).find((r) => r.branchId === b.id)?.modelId ?? "");
  if (!served) throw new Error("no branch");
  const { commands } = levelFloorPlans(await served.store.head(), { elementIds: [`wall-${name}`] });
  expect(commands.map((c) => c.viewId)).toEqual([PLAN]);
  await p.send(b.at, { type: "batch_documents", commands: [...commands] } as Command);
  return b;
}
async function two() {
  const p = await project();
  await p.send(p.main, GROUND);
  const a = await imported(p, "a", 30_000);
  const b = await imported(p, "b", 60_000);
  return { p, a, b };
}
const catchUp = async (b: Branch) => {
  const answer = expectAnswer(await b.at.client.request({ type: "branch_rebase" }), "branch_rebase_result");
  await settle();
  return answer;
};
const mainOf = async (p: Project): Promise<ModelState> => p.host.main.store.head();
/** Nothing live on Main points at a drawing that isn't. */
const dangling = (m: ModelState) => Object.values(m.elements).filter((e) => e.kind === "viewport" && !e.deleted && [e.viewId, e.sheetId].some((id) => {
  const at = m.elements[id] as { readonly deleted?: boolean } | undefined;
  return !at || at.deleted === true;
}));

it.each([["a", "b"], ["b", "a"]] as const)("both land, %s first, and the first one's plan stays", async (first, second) => {
  const { p, ...made } = await two();
  await p.toMain(made[first]);
  const before = await p.onMain(PLAN);
  expect((await p.shown(made[second])).conflicts).toEqual([]);
  await p.toMain(made[second]);
  expect(await p.onMain(`wall-${second}`)).toBeDefined();
  expect(await p.onMain(PLAN)).toEqual(before);
});

it("a branch that catches up with Main takes Main's plan, and then lands", async () => {
  const { p, a, b } = await two();
  await p.toMain(a);
  expect(await catchUp(b)).toMatchObject({ status: "rebased", conflicts: [] });
  expect(await b.record(PLAN)).toMatchObject({ cropMax: (await p.onMain(PLAN) as ViewElement).cropMax });
  await p.toMain(b);
  expect(await p.onMain("wall-b")).toBeDefined();
});

it.each([
  ["renamed", { type: "rename_view", viewId: PLAN, name: "Street floor" }],
  ["given another box", crop(9000)],
  ["deleted", { type: "delete_view", viewId: PLAN }],
] as [string, Command][])("Main's plan was since %s: it stays so", async (_how, edit) => {
  const { p, a, b } = await two();
  await p.toMain(a);
  await p.send(p.main, edit);
  const before = await p.onMain(PLAN);
  await p.toMain(b);
  expect(await p.onMain("wall-b")).toBeDefined();
  expect(await p.onMain(PLAN)).toEqual(before);
});

it("a sheet on the branch that places the plan lands with it", async () => {
  const { p, a, b } = await two();
  await p.send(b.at, ...placed);
  await p.toMain(a);
  await p.toMain(b);
  expect(await p.onMain("vp-1")).toMatchObject({ viewId: PLAN });
  expect(dangling(await mainOf(p))).toEqual([]);
});

it("the plan was deleted on Main while a sheet on the branch places it: a conflict, by merge and by catching up, and nothing dangles", async () => {
  const { p, a, b } = await two();
  await p.send(b.at, ...placed);
  await p.toMain(a);
  await p.send(p.main, { type: "delete_view", viewId: PLAN } as Command);
  expect((await p.shown(b)).conflicts.map((c) => c.elementId)).toEqual([PLAN]);
  expect(await catchUp(b)).toMatchObject({ status: "conflict" });
  await p.toMain(b).catch(() => undefined);
  expect(dangling(await mainOf(p))).toEqual([]);
});

it.each([
  ["cropped", [crop(9000)]],
  ["cropped, with the edit undone", [crop(9000), "undo"]],
  ["renamed", [{ type: "rename_view", viewId: PLAN, name: "Mine" }]],
  ["given a scale", [{ type: "set_view_properties", viewId: PLAN, props: { scale: 96 } }]],
  ["deleted", [{ type: "delete_view", viewId: PLAN }]],
] as [string, readonly (Command | "undo")[]][])("a copy someone %s on the branch conflicts as before", async (_how, edits) => {
  const { p, a, b } = await two();
  for (const edit of edits) {
    const change = b.at.outcomes.at(-1);
    await p.send(b.at, edit === "undo" ? ({ type: "undo", revision: change?.status === "committed" ? change.revision : -1 } as Command) : edit);
  }
  await p.toMain(a);
  expect((await p.shown(b)).conflicts.map((c) => [c.elementId, c.kind])).toEqual([[PLAN, "both_added"]]);
});

it("an edit made before catching up still counts, though the version count starts again", async () => {
  const { p, a, b } = await two();
  await p.send(b.at, crop(9000));
  await p.send(p.main, { type: "create_level", levelId: "lvl-x", name: "Attic", elevationMm: 90_000 } as Command);
  expect(await catchUp(b)).toMatchObject({ status: "rebased" });
  expect(await b.record(PLAN)).toMatchObject({ version: 1 });
  await p.toMain(a);
  expect((await p.shown(b)).conflicts.map((c) => c.elementId)).toEqual([PLAN]);
});

describe("what isn't such a plan", () => {
  const view = (over: Partial<ViewElement> = {}, props: object = {}): ViewElement => ({
    id: asElementId(PLAN), kind: "view", version: 1, authoredRev: {}, name: "Ground plan", viewType: "floor_plan", cropMin: { x: 0, y: 0 }, cropMax: { x: 1000, y: 1000 },
    partition: { level: "Ground", zone: "documents", discipline: "mechanical" },
    props: { scale: 48, cutHeightMm: 1219.2, viewDepthMm: 0, detailLevel: "medium", level: "Ground", levelElevationMm: 0, ...props }, ...over,
  } as ViewElement);
  const merged = (ours: BimElement, theirs: BimElement, base: BimElement | null = null) => threeWayMerge(() => base, () => ours, () => theirs, [theirs.id], [theirs.id]);
  const other = view({ cropMax: { x: 5000, y: 5000 } });

  it("the plain case keeps the receiving copy, as a check of the cases below", () => {
    expect(merged(other, view())).toMatchObject({ conflicts: [], writes: [], alreadyOnMain: [PLAN] });
  });

  it.each([
    ["another name", view({ name: "My ground floor" }), other],
    ["another floor height", view({}, { levelElevationMm: 3500 }), other],
    ["another scale", view({}, { scale: 96 }), other],
    ["one trade's plan", view({}, { discipline: "electrical" }), view({ cropMax: { x: 5000, y: 5000 } }, { discipline: "electrical" })],
    ["a setting the other copy hasn't", view({}, { hiddenIds: ["w1"] }), other],
    ["a field of its own", view({ phaseDemolished: "phase-2" }), other],
    ["another group", view({ groupId: "g-1" }), other],
    ["an id of its own", view({ id: asElementId("ground-plan") }), { ...other, id: asElementId("ground-plan") }],
    ["a ceiling plan", view({ viewType: "ceiling_plan" }), view({ viewType: "ceiling_plan", cropMax: { x: 5000, y: 5000 } })],
    ["the receiving one is of another level", view(), view({ cropMax: { x: 5000, y: 5000 } }, { level: "First" })],
    ["the receiving one is no plan", view(), view({ viewType: "detail" })],
  ] as [string, ViewElement, ViewElement][])("%s: a conflict, as before", (_what, theirs, ours) => {
    expect(merged(ours, theirs).conflicts.map((c) => c.kind)).toEqual(["both_added"]);
  });

  it("reads the branch's records once more when plans were deleted on Main, however many, and not at all otherwise", () => {
    const planOf = (i: number, over: Partial<ViewElement> = {}) => view({ id: asElementId(`floor-plan-l${i}`), name: `L${i} plan`, ...over }, { level: `L${i}` });
    const bystander = { id: asElementId("w-1"), kind: "grid", version: 1, authoredRev: {}, label: "A", start: { x: 0, y: 0 }, end: { x: 1, y: 0 }, partition: { level: "Ground", zone: "Z1", discipline: "architecture" } } as BimElement;
    const reads = (plans: number, deleted: boolean) => {
      const ours = new Map<string, BimElement>();
      const theirs = new Map<string, BimElement>([[bystander.id, bystander]]);
      for (let i = 0; i < plans; i++) {
        const mine = planOf(i, { cropMax: { x: 5000, y: 5000 }, ...(deleted ? { deleted: true } : {}) });
        ours.set(mine.id, mine);
        theirs.set(mine.id, planOf(i));
      }
      let count = 0;
      const branch = (id: string) => {
        if (id === bystander.id) count++;
        return theirs.get(id) ?? null;
      };
      const out = threeWayMerge(() => null, (id) => ours.get(id) ?? null, branch, [...theirs.values()].map((e) => e.id), [...ours.values()].map((e) => e.id));
      expect(out.conflicts).toEqual([]);
      expect(out.alreadyOnMain).toHaveLength(plans);
      return count;
    };
    const ordinary = reads(0, false);
    expect(reads(40, false)).toBe(ordinary);
    expect(reads(1, true)).toBe(ordinary + 1);
    expect(reads(40, true)).toBe(ordinary + 1);
  });

  it.each([
    ["a viewport's view", { kind: "viewport", viewId: PLAN, sheetId: "s-1" }],
    ["a note's owner", { kind: "drawing_item", ownerId: PLAN }],
    ["a key", { kind: "view", props: { shownOn: { [PLAN]: true } } }],
  ])("a deleted plan something on the branch still names, as %s: a conflict", (_what, fields) => {
    const user = { id: asElementId("user-1"), version: 1, authoredRev: {}, ...fields } as unknown as BimElement;
    const theirs = new Map<string, BimElement>([[PLAN, view()], [user.id, user]]);
    const run = (by: BimElement) => threeWayMerge(() => null, (id) => (id === PLAN ? { ...other, deleted: true } : null), (id) => (id === user.id ? by : theirs.get(id) ?? null), [asElementId(PLAN), user.id], [asElementId(PLAN)]).conflicts.map((c) => c.elementId);
    expect(run(user)).toEqual([PLAN]);
    expect(run({ ...user, deleted: true } as BimElement)).toEqual([]);
  });

  it("a plan both sides already had", () => {
    const base = view({ cropMax: { x: 7000, y: 7000 } });
    expect(merged(other, view(), base).conflicts.map((c) => c.kind)).toEqual(["both_modified"]);
  });
});
