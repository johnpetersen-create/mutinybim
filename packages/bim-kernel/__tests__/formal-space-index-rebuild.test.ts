/** @jest-environment node */
import {
  DEFAULT_SETTINGS, asElementId, asRevision, plainElements, resetSpaceIndexes, spaceAt, spaceIndexStats, spaceMeasure, spacesOnLevel,
  type ModelState, type Vec2,
} from "../src";
import { advanceSpaceIndex } from "../src/spaces/space-index";
import { run } from "./g7-fixtures";

const levels = [asElementId("lower"), asElementId("upper")] as const;
const idOf = (slot: number) => asElementId(`space-${slot}`);

interface Rect {
  readonly x: number;
  readonly width: number;
  readonly height: number;
  readonly level: typeof levels[number];
}

function outline({ x, width, height }: Rect): Vec2[] {
  return [{ x, y: 0 }, { x: x + width, y: 0 }, { x: x + width, y: height }, { x, y: height }];
}

function freshHead(): ModelState {
  const start = { modelId: "index-oracle", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const lower = run(start, { type: "create_level", levelId: levels[0], name: "Lower", elevationMm: 0 });
  return run(lower, { type: "create_level", levelId: levels[1], name: "Upper", elevationMm: 3000 });
}

function checkIndex(elements: ModelState["elements"], wanted: ReadonlyMap<number, Rect>, probes: readonly Vec2[]) {
  const results = {
    byLevel: levels.map(level => spacesOnLevel(elements, level).map(s => s.id).sort()),
    areas: [0, 1, 2, 3].map(slot => spaceMeasure(elements, idOf(slot))),
    hits: levels.flatMap(level => probes.map(probe => spaceAt(elements, level, probe)?.id ?? null)),
  };
  // The prediction is a plain list of the authored rectangles, not another
  // query against the index. The probes stay well away from every edge.
  expect(results.byLevel).toEqual(levels.map(level => [...wanted].filter(([, rect]) => rect.level === level).map(([slot]) => idOf(slot)).sort()));
  for (const [slot, got] of results.areas.entries()) {
    const rect = wanted.get(slot);
    if (!rect) expect(got).toBeNull();
    else {
      expect(got).toMatchObject({ levelId: rect.level, box: { minX: rect.x, maxX: rect.x + rect.width, minY: 0, maxY: rect.height } });
      expect(got?.areaM2).toBeCloseTo(rect.width * rect.height / 1_000_000, 10);
    }
  }
  expect(results.hits).toEqual(levels.flatMap(level => probes.map(({x, y}) => {
    const hit = [...wanted].find(([, rect]) => rect.level === level && x > rect.x && x < rect.x + rect.width && y > 0 && y < rect.height);
    return hit ? idOf(hit[0]) : null;
  })));
  return results;
}

test.each([5, 23, 71])("incremental level, area and grid reads agree with a cold rebuild after each edit (seed %i)", seed => {
  // Each rectangle fits one grid cell. Redraw it two cells away, then move
  // it to the other level. The old and new cells are probed on both levels.
  let state = seed;
  function choose(capacity: number) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 16) % capacity;
  }
  const slots = [0, 1, 2, 3].map(slot => ({ slot, order: choose(1000) })).sort((a, b) => a.order - b.order).map(({ slot }) => slot);
  const known = new Map<number, Rect>();
  const probes = slots.flatMap(slot => [500, 10_500].map(dx => ({ x: slot * 20_000 + dx, y: 500 })));
  const observations: { model: ModelState; wanted: Map<number, Rect>; warm: ReturnType<typeof checkIndex> }[] = [];
  resetSpaceIndexes();
  let model = freshHead();
  const initial = spaceIndexStats(model.elements);
  function capture() {
    const warm = checkIndex(model.elements, known, probes);
    expect(spaceIndexStats(model.elements).fullSyncs).toBe(initial.fullSyncs);
    observations.push({ model, wanted: new Map(known), warm });
  }
  function create(slot: number, x: number, level: Rect["level"]) {
    const rect = { x, width: 2200 + choose(1500), height: 2300 + choose(1400), level };
    model = run(model, { type: "create_space", spaces: [{ spaceId: idOf(slot), number: `${slot + 1}`, name: `Space ${slot}`, levelId: level, outline: outline(rect) }] });
    known.set(slot, rect);
    capture();
  }
  for (const slot of slots) create(slot, slot * 20_000, levels[choose(2)]!);
  for (const slot of slots) {
    const start = known.get(slot)!;
    const moved = { ...start, x: start.x + 10_000, width: 3900 };
    model = run(model, { type: "edit_space", spaceId: idOf(slot), outline: outline(moved) });
    known.set(slot, moved);
    capture();
    const next = { ...moved, level: levels.find(level => level !== moved.level)! };
    model = run(model, { type: "edit_space", spaceId: idOf(slot), levelId: next.level });
    known.set(slot, next);
    capture();
    model = run(model, { type: "delete_spaces", spaceIds: [idOf(slot)] });
    known.delete(slot);
    capture();
    create(slot, slot * 20_000, next.level);
  }
  expect(observations).toHaveLength(20);
  expect(spaceIndexStats(model.elements).syncs).toBeGreaterThan(initial.syncs);

  // Cold reads happen after the whole warm run. Interleaving would detach
  // the current cache from the model being edited and make both sides cold.
  for (const { model: snapshot, wanted, warm } of observations) {
    resetSpaceIndexes();
    const elements = structuredClone(plainElements(snapshot.elements));
    expect(elements).not.toBe(snapshot.elements);
    expect(checkIndex(elements, wanted, probes)).toEqual(warm);
  }
});

test("a distant stored space cannot stall indexing, moving or restoring a nearby space", () => {
  const level = levels[0];
  const { elements } = run(freshHead(), { type: "create_space", spaces: [0, 1].map(slot => ({
    spaceId: idOf(slot), number: String(slot + 1), name: `Space ${slot}`, levelId: level,
    outline: outline({ x: slot * 8000, width: 4000, height: 3000, level }),
  })) });
  const id = idOf(1);
  const space = elements[id];
  if (space?.kind !== "space" || space.bounds.kind !== "outline") throw new Error("expected an outlined space");
  // A single cell index beyond the safe integer range cannot be incremented by one.
  const far = { ...plainElements(elements), [id]: { ...space, bounds: {
    ...space.bounds, outline: outline({ x: 1e22, width: 4000, height: 3000, level }),
  } } };
  const near = { x: 1000, y: 1500 }, moved = { x: 9000, y: 1500 };
  resetSpaceIndexes();
  expect(spaceAt(far, level, near)?.id).toBe(idOf(0));
  expect(spaceAt(far, level, moved)).toBeNull();
  advanceSpaceIndex(far, elements, [id], []);
  expect(spaceAt(elements, level, moved)?.id).toBe(id);
  advanceSpaceIndex(elements, far, [id], []);
  expect(spaceAt(far, level, near)?.id).toBe(idOf(0));
  expect(spaceAt(far, level, moved)).toBeNull();
});
