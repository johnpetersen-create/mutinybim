/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * A branch trims a wall and keeps the part mounted on it where it was. The
 * wall and the part are different disciplines. Landing the wall first carried
 * the part along with it, off the pipe joined to it, and the merge was refused.
 */
import { asElementId, mergeDependencies, withUpgradePolicy, type BimElement, type ElementId, type ModelState } from "../src";
import { groupLandingParts } from "../src/branches/merge-deps";
import { tryLanding } from "../src/branches/try-landing";
import type { MergePart } from "../src/branches/merge-types";
import { element, twoLevels, type Log } from "./a13a-fixtures";
import { straightPiece } from "./fixtures/j9-pieces";

const WALL = asElementId("w-1"), SINK = asElementId("sink"), PIPE = asElementId("pipe");

function shop(): Log {
  const m = twoLevels("merge-wall-mounts");
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }], size: { thicknessMm: 200 } });
  for (const [id, x] of [[SINK, 2000], [PIPE, 2300]] as const) {
    m.ok({
      type: "place_part", partId: id, typeId: `${id}-type`, partType: straightPiece(id), levelId: "L1", position: { x, y: 100 }, offsetMm: 1000,
      ...(id === SINK ? { host: { kind: "wall_face", elementId: WALL, stationMm: x, side: 1 } } : {}),
    });
  }
  m.ok({ type: "join_parts", a: { elementId: SINK, port: "b" }, b: { elementId: PIPE, port: "a" } });
  return m;
}

/** What the branch changed, as the merge reads it. */
function changes(main: ModelState, branch: ModelState, ids: readonly ElementId[]) {
  const records = new Map<ElementId, BimElement | null>(ids.map((id) => [id, element(branch, id)]));
  const deps = mergeDependencies(records, { connectionsOf: () => [], targetOf: (id) => main.elements[id] ?? null });
  const parts: MergePart[] = [
    { discipline: "architecture", responsibilityIds: [], elementIds: ids.filter((id) => id === WALL) },
    { discipline: "plumbing", responsibilityIds: [], elementIds: ids.filter((id) => id !== WALL) },
  ];
  return { records, groups: groupLandingParts(parts, deps) };
}

const land = (main: ModelState, records: ReadonlyMap<ElementId, BimElement | null>, ids: readonly ElementId[]) =>
  withUpgradePolicy(() => true, () => tryLanding(main, ids.map((elementId) => ({ elementId, record: records.get(elementId) ?? null }))));

test("a trimmed wall lands together with the part that kept its place on it", () => {
  const main = shop().head;
  const branch = shop();
  branch.ok({ type: "move_line_end", elementId: WALL, end: "start", to: { x: 125, y: 0 } });
  expect(element(branch.head, SINK)).toMatchObject({ position: { x: 2000, y: 100 }, host: { stationMm: 1875 } });
  const { records, groups } = changes(main, branch.head, [WALL, SINK]);

  expect(land(main, records, [WALL])).toMatchObject({ ok: false, error: { code: "anchored_would_move" } });

  expect(groups.map((g) => g.disciplines)).toEqual([["architecture", "plumbing"]]);
  const landed = land(main, records, groups[0]?.elementIds ?? []);
  if (!landed.ok) throw new Error(landed.error.message);
  expect(element(landed.model, WALL)).toMatchObject({ start: { x: 125, y: 0 } });
  expect(element(landed.model, SINK)).toMatchObject({ position: { x: 2000, y: 100 }, host: { stationMm: 1875 } });
  expect(element(landed.model, PIPE)).toEqual(element(main, PIPE));
});

test("a wall that stays put still lands without the part moved along it", () => {
  const main = shop().head;
  const wall = { ...element(main, WALL), mark: "W1" };
  const sink = element(main, SINK);
  if (sink.kind !== "part" || sink.host?.kind !== "wall_face") throw new Error("Expected the mounted part.");
  const moved = { ...sink, position: { x: 2100, y: 100 }, host: { ...sink.host, stationMm: 2100 } };
  const deps = mergeDependencies(new Map<ElementId, BimElement | null>([[WALL, wall], [SINK, moved]]), { connectionsOf: () => [], targetOf: (id) => main.elements[id] ?? null });
  expect(deps.get(SINK)).toContain(WALL);
  expect(deps.get(WALL) ?? []).not.toContain(SINK);
});

test("a moved wall waits for a part the branch took off it, and the part doesn't wait for the wall", () => {
  const main = shop().head;
  const wall = { ...element(main, WALL), start: { x: 125, y: 0 } } as BimElement;
  const { host: _host, ...loose } = element(main, SINK) as BimElement & { host?: unknown };
  const targetOf = (id: ElementId) => main.elements[id] ?? null;
  for (const taken of [null, loose as BimElement]) {
    const clean = mergeDependencies(new Map<ElementId, BimElement | null>([[WALL, wall], [SINK, taken]]), { connectionsOf: () => [], targetOf });
    const held = mergeDependencies(new Map([[WALL, wall]]), { connectionsOf: () => [], targetOf, conflicted: new Map([[SINK, taken]]) });
    for (const deps of [clean, held]) {
      expect(deps.get(WALL)).toEqual([SINK]);
      expect(deps.get(SINK) ?? []).not.toContain(WALL);
    }
  }
});
