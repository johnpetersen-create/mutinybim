/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * A branch trims a wall and keeps the part mounted on it where it was. The two
 * are filed under different disciplines. When Main changed one of them too, that one is
 * a conflict and can't land, and the other must wait with it. Every case goes
 * through the approved merge on the server.
 */
import type { Command } from "@permitzip/bim-kernel";
import { straightPiece } from "../../bim-kernel/__tests__/fixtures/j9-pieces";
import { project, type Project } from "./support/merge-project";

const setup: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Shop", elevationMm: 0 },
  { type: "create_elements", idPrefix: "shop", kind: "wall", levelId: "L1", points: [{ x: 0, y: 90000 }, { x: 6000, y: 90000 }], size: { thicknessMm: 200 } },
  { type: "place_part", partId: "fixture", typeId: "fixture-type", partType: { ...straightPiece("fixture"), category: "plumbing_fixture" }, levelId: "L1", position: { x: 2000, y: 90100 }, offsetMm: 1000, host: { kind: "wall_face", elementId: "shop-1", stationMm: 2000, side: 1 } },
];
const start = (x: number): Command => ({ type: "move_line_end", elementId: "shop-1", end: "start", to: { x, y: 90000 } });
const note = (text: string): Command => ({ type: "set_element_values", elementIds: ["shop-1"], values: { note: text } });
const removeFixture: Command = { type: "delete_elements", ids: ["fixture"], policy: "disconnect" };
const slide = (x: number): Command => ({ type: "move_elements", ids: ["fixture"], delta: { x, y: 0 } });

/** Main and a branch that trimmed the wall, with what each did next. */
async function trimmed(onMain: readonly Command[] = [], alsoOnBranch: readonly Command[] = []) {
  const p = await project();
  await p.send(p.main, ...setup);
  const branch = await p.fork("Trim");
  await p.send(branch.at, start(125));
  expect(await branch.record("fixture")).toMatchObject({ position: { x: 2000, y: 90100 }, host: { stationMm: 1875 } });
  await p.send(branch.at, ...alsoOnBranch);
  await p.send(p.main, ...onMain);
  return { p, branch };
}

type Branch = Awaited<ReturnType<Project["fork"]>>;

async function land(p: Project, branch: Branch, withheld: readonly string[] = []) {
  const seen = await p.shown(branch);
  const partOf = (id: string) => seen.parts.find((part) => part.elementIds.some((e) => e === id));
  const wall = partOf("shop-1"), fixture = partOf("fixture");
  if (!wall || !fixture) throw new Error("Expected the wall and the fixture in the merge.");
  expect(wall.discipline).not.toBe(fixture.discipline);
  for (const part of seen.parts) if (!withheld.some((id) => part.elementIds.some((e) => e === id))) p.approve(part.deltaDigest, seen.branchHead);
  return { conflicts: seen.conflicts.map((c) => c.elementId), out: await p.apply(branch) };
}

test("a trimmed wall waits when the part mounted on it conflicts", async () => {
  const { p, branch } = await trimmed([slide(100)]);
  const { conflicts, out } = await land(p, branch);
  expect(conflicts).toEqual(["fixture"]);
  expect(out).toMatchObject({ allLanded: false, landed: [] });
  expect(await p.onMain("shop-1")).toMatchObject({ start: { x: 0, y: 90000 } });
  expect(await p.onMain("fixture")).toMatchObject({ position: { x: 2100, y: 90100 }, host: { stationMm: 2100 } });
});

test("a trimmed wall waits when the branch deleted the part and Main moved it", async () => {
  const { p, branch } = await trimmed([slide(100)], [removeFixture]);
  const { conflicts, out } = await land(p, branch);
  expect(conflicts).toEqual(["fixture"]);
  expect(out).toMatchObject({ allLanded: false, landed: [] });
  expect(await p.onMain("shop-1")).toMatchObject({ start: { x: 0, y: 90000 } });
  expect(await p.onMain("fixture")).toMatchObject({ position: { x: 2100, y: 90100 }, host: { stationMm: 2100 } });
});

test("a trimmed wall waits for approval of the part the branch deleted, then both land", async () => {
  const { p, branch } = await trimmed([], [removeFixture]);
  expect((await land(p, branch, ["fixture"])).out).toMatchObject({ allLanded: false, landed: [] });
  expect(await p.onMain("fixture")).toMatchObject({ position: { x: 2000, y: 90100 }, host: { stationMm: 2000 } });
  expect((await land(p, branch)).out).toMatchObject({ allLanded: true });
  expect(await p.onMain("fixture")).toBeUndefined();
  expect(await p.onMain("shop-1")).toMatchObject({ start: { x: 125, y: 90000 } });
});

test("the part waits when the wall it is mounted on conflicts", async () => {
  const { p, branch } = await trimmed([note("Main")], [note("Branch")]);
  const { conflicts, out } = await land(p, branch);
  expect(conflicts).toEqual(["shop-1"]);
  expect(out).toMatchObject({ allLanded: false, landed: [] });
  expect(await p.onMain("shop-1")).toMatchObject({ start: { x: 0, y: 90000 } });
  expect(await p.onMain("fixture")).toMatchObject({ position: { x: 2000, y: 90100 }, host: { stationMm: 2000 } });
});

test.each(["shop-1", "fixture"])("both wait while the discipline of %s is not approved", async (withheld) => {
  const { p, branch } = await trimmed();
  const { conflicts, out } = await land(p, branch, [withheld]);
  expect(conflicts).toEqual([]);
  expect(out).toMatchObject({ allLanded: false, landed: [] });
  expect(await p.onMain("shop-1")).toMatchObject({ start: { x: 0, y: 90000 } });
});

test("both clean and approved land together, and the part keeps its place", async () => {
  const { p, branch } = await trimmed();
  const before = (await p.host.main.store.head()).revision;
  const { out } = await land(p, branch);
  expect(out).toMatchObject({ allLanded: true });
  expect((await p.host.main.store.head()).revision - before).toBe(1);
  expect(await p.onMain("shop-1")).toMatchObject({ start: { x: 125, y: 90000 } });
  expect(await p.onMain("fixture")).toMatchObject({ position: { x: 2000, y: 90100 }, host: { stationMm: 1875 } });
});
