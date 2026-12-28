/** @jest-environment node */
import { DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { closestVector } from "@permitzip/bim-lint";
import { checkTurnMove } from "../src";

jest.mock("@permitzip/bim-lint", () => {
  const real = jest.requireActual<typeof import("@permitzip/bim-lint")>("@permitzip/bim-lint");
  return { ...real, closestVector: jest.fn(real.closestVector) };
});
installFirstPartyAddOns();

const row = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, ...data } as BimElement);
const box = (center: number[], size: number[]) => ({ kind: "box", center, size });
/** The pieces of each part, all placed at the origin. The one called `arm` turns. */
function scene(parts: Record<string, object[]>): ModelState {
  const elements = [row("floor", "level", { name: "Floor", elevationMm: 0 }), ...Object.entries(parts).flatMap(([id, geometry]) => [
    row(`${id}-type`, "part_type", { definition: { familyName: "Arm", typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
      geometry, symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" } } }),
    row(id, "part", { typeId: `${id}-type`, levelId: "floor", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, values: {}, mark: id })])];
  return { modelId: "arm", revision: 1 as ModelState["revision"], connections: [], settings: DEFAULT_SETTINGS, elements: Object.fromEntries(elements.map(e => [e.id, e])) };
}
/** How many poses the whole check measured a distance at. */
function poses(model: ModelState, links: Parameters<typeof checkTurnMove>[2] = []) {
  jest.mocked(closestVector).mockClear();
  const answer = checkTurnMove(model, { partId: "arm", kind: "turn", localAxis: [0, 0, 1], fromDeg: 0, toDeg: 360 }, links);
  expect(answer.state).toBe("clear");
  return jest.mocked(closestVector).mock.calls.length;
}
const arm = box([500, 0, 0], [1000, 40, 100]);
const posts = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => {
  const t = 2 * Math.PI * i / n;
  return [`post-${i}`, [box([(1200 + 5 * i) * Math.cos(t), (1200 + 5 * i) * Math.sin(t), 0], [100, 100, 100])]];
}));

test("shapes and pieces too far away to matter are not searched", () => {
  const linked = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `linked-${i}`, bound: { min: { x: 1200 + 300 * i, y: -500, z: -100 }, max: { x: 1300 + 300 * i, y: 500, z: 100 } } }));
  // Only enclosing shapes, so no gap is ever reported as measured. The nearest still rules out the rest.
  expect(poses(scene({ arm: [arm] }), linked(40))).toBe(poses(scene({ arm: [arm] }), linked(1)));
  // Pieces around the pivot never come as near a post as the arm does.
  const hub = Array.from({ length: 19 }, (_, i) => box([0, 0, 10 * i], [50, 50, 10]));
  expect(poses(scene({ arm: [arm, ...hub], ...posts(40) }))).toBe(poses(scene({ arm: [arm], ...posts(40) })));
});

test("a gap wider than the smallest one found so far is not refined", () => {
  // Refining all 40 takes about 36 poses each.
  expect(poses(scene({ arm: [arm], ...posts(40) }))).toBeLessThan(20 * 40);
});

test("only a pivot that is left out means the insertion point", () => {
  // Hung at its far end, the arm sweeps up through the post. Hung at its insertion point, it swings down and away from it.
  const model = scene({ arm: [arm], post: [box([1000, 300, 0], [20, 20, 100])] });
  const turn = (more: object) => checkTurnMove(model, { partId: "arm", kind: "turn", localAxis: [0, 0, 1], fromDeg: 0, toDeg: -100, ...more }, []);
  expect(turn({}).state).toBe("clear");
  expect(turn({ localPivotMm: [0, 0, 0] }).state).toBe("clear");
  expect(turn({ localPivotMm: [1000, 0, 0] })).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "post" }] });
  for (const localPivotMm of [undefined, null, [], [1000, 0], [1000, 0, 0, 0], [1000, 0, NaN], ["1000", 0, 0], Array(3), "abc", 1000]) {
    const answer = turn({ localPivotMm });
    expect(answer).toMatchObject({ state: "not-proven", contacts: [], prefix: { travelDeg: 0 } });
    expect(answer.unresolvedEvidence).toEqual([{ obstacleId: "arm", reason: "invalid-turn-pivot", travelDeg: 0 }]);
  }
});

test("rejected angles never enter the travel calculation", () => {
  const model = scene({ arm: [arm] });
  const spec = { partId: "arm", kind: "turn", localAxis: [0, 0, 1], fromDeg: 30, toDeg: -60 } as const;
  expect(checkTurnMove(model, spec, [])).toMatchObject({
    state: "clear", prefix: { travelDeg: 90, includesLimit: true, limits: [] },
  });
  // This JSON value throws if subtraction tries to coerce it to a number.
  const malformed: object[] = [{ fromDeg: { toString: null } }, { toDeg: { toString: null } }];
  for (const extra of malformed) {
    expect(checkTurnMove(model, { ...spec, ...extra }, [])).toMatchObject({
      state: "not-proven", contacts: [], firstContactDeg: null, minimumClearance: null,
      unresolvedEvidence: [{ obstacleId: "arm", reason: "invalid-turn-axis-or-angle", travelDeg: 0 }],
      prefix: { travelDeg: 0, includesLimit: false, limits: [{ kind: "uncertainty", obstacleId: "arm" }] },
    });
  }
});
