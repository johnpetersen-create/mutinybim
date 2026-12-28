/**
 * @jest-environment node
 *
 * The floor plans an import makes reach Main with its branch. One the person
 * deleted on the branch never shows on Main, and Main still knows it was made,
 * so the next import of the file doesn't bring it back.
 */
import { levelFloorPlans, type Command, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { project } from "./support/merge-project";

const wall = (elementId: string, levelId: string) => ({ type: "create_element", kind: "wall", elementId, levelId, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 150 } }) as Command;
const FLOORS = ["Ground", "First"].map((name, i) => ({ type: "create_level", levelId: `lvl-${i}`, name, elevationMm: 50_000 + i * 3500 }) as Command);

it("a plan deleted on the branch stays gone after the merge, and the others arrive as they were left", async () => {
  const p = await project();
  const x = await p.fork("X");
  await p.send(x.at, ...FLOORS, wall("w0", "lvl-0"), wall("w1", "lvl-1"));
  const head = async (): Promise<ModelState> => {
    const branch = await p.host.open((await p.host.registry.list("site-1")).find((b) => b.branchId === x.id)?.modelId ?? "");
    if (!branch) throw new Error("no branch");
    return branch.store.head();
  };
  const ask = { elementIds: ["w0", "w1"] };
  const { commands } = levelFloorPlans(await head(), ask);
  expect(commands.map((c) => c.name)).toEqual(["Ground plan", "First plan"]);
  await p.send(x.at, { type: "batch_documents", commands: [...commands] } as Command);
  const [ground, first] = commands.map((c) => c.viewId);
  if (!ground || !first) throw new Error("no plans");
  await p.send(x.at, { type: "delete_view", viewId: first } as Command, { type: "rename_view", viewId: ground, name: "Street floor" } as Command);
  await p.toMain(x);

  const main = await p.host.main.store.head();
  const plan = main.elements[ground] as ViewElement;
  expect(plan).toMatchObject({ name: "Street floor", viewType: "floor_plan", props: { level: "Ground" } });
  expect(main.elements[first] === undefined || (main.elements[first] as ViewElement).deleted).toBe(true);
  // The same file again, forked from Main now.
  expect(levelFloorPlans(main, ask).commands).toEqual([]);
});
