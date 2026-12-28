/**
 * @jest-environment node
 *
 * A tag, a dimension and a part not placed yet can't be saved without what they tag, measure or are planned for. A
 * merge names the ones it would leave behind as conflicts, and orders the two when each has its own reviewer.
 *
 * Fails on the previous code: a merge took a room from under a unit planned in it and left the model invalid, and the
 * others were refused on landing with nothing to resolve.
 */
import { asElementId, asRevision, commandSchema, DEFAULT_SETTINGS, executeCommand, landMergePart, mergeDependencies, threeWayMerge, validateModel, withUpgradePolicy, type BimElement, type ElementAt, type ElementId, type ModelState } from "../src/index";
import { TYPES } from "./fixtures/electrical-building";

const run = (model: ModelState, ...commands: readonly unknown[]): ModelState => commands.reduce<ModelState>((m, raw) => {
  const out = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(raw)));
  if (!out.ok) throw new Error(out.error.message);
  return { ...out.model, revision: asRevision(m.revision + 1) };
}, model);
const at = (m: ModelState): ElementAt => (id: ElementId) => m.elements[id] ?? null;
const changed = (a: ModelState, b: ModelState) => [...new Set([...Object.keys(a.elements), ...Object.keys(b.elements)])].filter((id) => a.elements[id] !== b.elements[id]).map(asElementId);
const start = run({ modelId: "m", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_space", spaces: [{ spaceId: "room", levelId: "L1", name: "Mechanical", number: "101" }] },
  { type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 6000 }], closed: false, size: { thicknessMm: 200, heightMm: 3000 } });
const meta = { version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "mechanical" } };
const WALL = asElementId("w-1");
const ROOM = asElementId("room");
/** A tag or a dimension: no command makes these now, but saved and imported models hold them. */
const saved = (id: string, fields: object) => (m: ModelState): ModelState => ({ ...m, elements: { ...m.elements, [id]: { ...meta, id, ...fields } as unknown as BimElement } });
const plan = (hints: object) => (m: ModelState) => run(m, { type: "plan_part", partId: "later", typeId: "t", partType: TYPES.panel208, mark: "U-9", ...hints });

interface Case {
  /** Adds the record that needs `on`. */
  readonly add: (m: ModelState) => ModelState;
  readonly id: string;
  readonly on: ElementId;
}
const CASES: readonly (readonly [string, Case])[] = [
  ["a unit planned in a room", { add: plan({ levelHint: "L1", spaceHint: "room" }), id: "later", on: ROOM }],
  ["a dimension's first wall", { add: saved("dim", { kind: "dimension", aId: "w-1", bId: "w-2", offset: 100, valueMm: 0 }), id: "dim", on: WALL }],
  ["a dimension's second wall", { add: saved("dim", { kind: "dimension", aId: "w-2", bId: "w-1", offset: 100, valueMm: 0 }), id: "dim", on: WALL }],
  ["a tag's wall", { add: saved("tag", { kind: "tag", targetId: "w-1", offset: { x: 0, y: 0 }, position: { x: 3000, y: 0 }, text: "" }), id: "tag", on: WALL }],
];
const without = (m: ModelState, id: ElementId) => run(m, id === ROOM ? { type: "delete_spaces", spaceIds: [id] } : { type: "delete_elements", ids: [id], policy: "cascade" });
const merge = (main: ModelState, branch: ModelState) => threeWayMerge(at(start), at(main), at(branch), changed(start, branch), changed(start, main));

describe.each(CASES)("a merge and %s", (_what, { add, id, on }) => {
  it("keeps what the branch removed while Main newly needs it", () => {
    const main = add(start);
    const merged = merge(main, without(start, on));
    expect(merged.conflicts).toMatchObject([{ elementId: on, kind: "deleted_on_branch", dependentIds: [id] }]);
    const landed = landMergePart(main, merged.writes);
    expect(landed.ok && validateModel(landed.model)).toEqual([]);
  });

  it("stops the branch's record when Main removed what it needs", () => {
    const merged = merge(without(start, on), add(start));
    expect(merged.conflicts).toMatchObject([{ elementId: id, kind: "deleted_on_main", dependentIds: [on] }]);
    expect(merged.writes.map((w) => w.elementId)).not.toContain(id);
  });

  it("removes it only once the record that needed it has gone, and adds it first", () => {
    const standing = add(start);
    const records = (after: ModelState, ids: readonly ElementId[]) => new Map(ids.map((one) => [one, at(after)(one)] as const));
    const needs = (after: ModelState, target: ModelState) => mergeDependencies(records(after, [asElementId(id), on]), { connectionsOf: () => [], targetOf: at(target) });
    const neither: ModelState = { ...start, elements: Object.fromEntries(Object.entries(start.elements).filter(([key]) => key !== on)) };
    expect(needs(neither, standing).get(on)).toEqual([id]);
    expect(needs(standing, neither).get(asElementId(id))).toEqual([on]);
  });
});

it("a planned part's level is one it needs, even when it differs from the level its record is filed under", () => {
  const planned = plan({ levelHint: "L1" })(run(start, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 })).elements.later;
  if (planned?.kind !== "part") throw new Error("not planned");
  const moved = { ...planned, planned: { levelHint: asElementId("L2") } };
  const deps = mergeDependencies(new Map<ElementId, BimElement | null>([[moved.id, moved], [asElementId("L2"), { ...start.elements.L1!, id: asElementId("L2") }]]), { connectionsOf: () => [], targetOf: () => null });
  expect(deps.get(moved.id)).toEqual(["L2"]);
});
