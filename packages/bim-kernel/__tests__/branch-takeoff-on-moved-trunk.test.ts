/**
 * @jest-environment node
 *
 * A branch taps a duct into a trunk while Main changes that trunk. The tap is not a stored connection: it is the
 * fitting's host plus the trunk piece's list of branches, so Main's geometry and the branch's tap merge field by field
 * without a conflict. What stops a duct from landing in mid-air is the check on the finished model, and on a replay the
 * check that the tap still starts on the trunk. Every history here is ordinary commands.
 */
import { DEFAULT_SETTINGS, executeCommand, rebaseCommands, validateModel, type Command, type ElementId, type ExecuteResult, type ModelState } from "../src";
import { landMergePart, threeWayMerge } from "../src/branches/merge";

const FT = 304.8;
const system = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air 1" };
type P = readonly [number, number];
const feet = (points: readonly P[]) => points.map(([x, y]) => ({ x: x * FT, y: y * FT }));

const route = (idPrefix: string, points: readonly P[]): Command => ({
  type: "route_run", idPrefix, levelId: "lvl-1", domain: "duct", elevationMm: 10 * FT, system,
  size: { shape: "rect", width: 14 * 25.4, height: 10 * 25.4 }, points: feet(points),
});
/** An 8 in round duct drawn from the trunk's centreline out to the east. */
const tapInto = (points: readonly P[]): Command => ({
  type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "duct", elevationMm: 10 * FT, system,
  size: { shape: "round", diameter: 8 * 25.4 }, points: feet(points), from: { kind: "run_branch", segmentId: "trunk-s2" },
});

function run(model: ModelState, command: Command): Extract<ExecuteResult, { ok: true }> {
  const r = executeCommand(model, command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r;
}

/** One side's commands, with what its changesets would list. */
function side(base: ModelState, commands: readonly Command[]) {
  let head = base;
  const changed = new Set<ElementId>();
  const connections = { added: [] as ModelState["connections"][number][], removed: [] as ModelState["connections"][number][] };
  for (const command of commands) {
    const r = run(head, command);
    for (const id of [...r.changedIds, ...r.removedIds]) changed.add(id);
    connections.added.push(...r.addedConnections);
    connections.removed.push(...r.removedConnections);
    head = r.model;
  }
  return { head, changed: [...changed], connections };
}

/** The same branch, merged and landed on Main, and replayed command by command on Main. */
function both(trunk: readonly P[], tap: Command, onMain: readonly Command[]) {
  const empty = { modelId: "taps", revision: 0, elements: {}, connections: [], settings: DEFAULT_SETTINGS } as unknown as ModelState;
  const base = side(empty, [{ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 }, route("trunk", trunk)]).head;
  const main = side(base, onMain), branch = side(base, [tap]);
  const at = (m: ModelState) => (id: ElementId) => m.elements[id] ?? null;
  const merged = threeWayMerge(at(base), at(main.head), at(branch.head), branch.changed, main.changed, { branch: branch.connections, main: main.connections });
  const landed = landMergePart(main.head, merged.writes, { add: merged.addConnections, remove: merged.removeConnections });
  const replay = rebaseCommands(base, main.head, [tap]);
  return {
    conflicts: merged.conflicts.map((c) => `${c.elementId} ${c.kind}`),
    landing: landed.ok ? "landed" : `${landed.error.code}: ${landed.error.message}`,
    replay: replay.status === "conflict" ? replay.conflicts.map((c) => `${c.code}: ${c.message}`).join("; ") : replay.status,
    landed: landed.ok ? landed.model : null,
    replayed: replay.rebasedAfter,
  };
}

const tapOf = (m: ModelState | null) => Object.values(m?.elements ?? {}).find((e) => e.kind === "run_fitting" && e.host !== undefined);

/** East 20 ft, north 20 ft (`trunk-s2`), then east again. The tap leaves the middle of the north leg. */
const TRUNK: readonly P[] = [[0, 0], [20, 0], [20, 20], [40, 20]];
const TAP = tapInto([[20, 10], [28, 10]]);
const OFF_TRUNK = 'unsupported_geometry: Move the branch point onto 14"x10" supply air duct in plan';
const deleteTrunk = (pieces: number): Command => ({
  type: "delete_elements", policy: "cascade",
  ids: Array.from({ length: pieces }, (_, i) => [`trunk-s${i + 1}`, ...(i < pieces - 1 ? [`trunk-f${i + 1}`] : [])]).flat(),
});

describe("a tap into a trunk that Main changed", () => {
  it("lands and replays clean when Main changed something else", () => {
    const r = both(TRUNK, TAP, [route("other", [[0, 60], [30, 60]])]);
    expect(r).toMatchObject({ conflicts: [], landing: "landed", replay: "rebased" });
    for (const model of [r.landed, r.replayed]) {
      expect(tapOf(model)).toMatchObject({ host: { segmentId: "trunk-s2", s: 10 * FT }, position: { x: 20 * FT, y: 10 * FT } });
      expect(validateModel(model as ModelState)).toEqual([]);
    }
  });

  it("is refused both ways when Main moved the trunk 2 ft, and the landing names the 24 in gap", () => {
    const r = both(TRUNK, TAP, [{ type: "drag_run", elementId: "trunk-s2", delta: { x: 2 * FT, y: 0, z: 0 } }]);
    expect(r).toMatchObject({ conflicts: [], landing: 'disconnected: 8"Ø supply air duct is 24" away from what it connects to', replay: OFF_TRUNK });
  });

  it("is refused both ways when Main split the trunk before the tap", () => {
    const pastTheEnd = `outside_host: Conical tap (8"Ø) would be within 0'-11 13/16" of the end of 14"x10" supply air duct`;
    const r = both(TRUNK, TAP, [{ type: "split_run", idPrefix: "sp", segmentId: "trunk-s2", atMm: 2000 }]);
    expect(r).toMatchObject({ conflicts: [], landing: pastTheEnd, replay: pastTheEnd });
  });

  it("is refused when a rebuilt trunk gives the same id to a parallel leg 20 ft away", () => {
    // Rebuilt without its first two points, `trunk-s2` is the leg at 30 ft. The tap was drawn on the one at 10 ft.
    const snake: readonly P[] = [[0, 0], [10, 0], [10, 20], [30, 20], [30, 0], [50, 0]];
    const r = both(snake, tapInto([[10, 10], [50, 10]]), [deleteTrunk(5), route("trunk", snake.slice(2))]);
    expect(r).toMatchObject({ conflicts: [], landing: 'disconnected: 8"Ø supply air duct is 226" away from what it connects to', replay: OFF_TRUNK });
  });

  it("is a conflict when Main deleted the trunk", () => {
    const r = both(TRUNK, TAP, [{ type: "delete_elements", ids: ["trunk-s2"], policy: "cascade" }]);
    expect(r.conflicts).toContain("trunk-s2 deleted_on_main");
    expect(r.replay).toBe("element_not_found: Element trunk-s2 does not exist");
  });
});
