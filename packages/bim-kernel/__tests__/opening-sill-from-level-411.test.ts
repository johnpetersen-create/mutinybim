// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A sill given above the level of a wall whose base isn't at its level (#411).
 * The stored sill stays above the wall's base, so existing openings don't move.
 */
import { OPENING_SILL_KEY, buildViewScene, elementsOfKind, modelToPaper, hostVoidsOf, openingBottomOffsetMm, openingSillMm, sillFromLevel, type Command, type ModelState, type Opening, type Wall, type WallBodyPoint } from "../src";
import { K15Model } from "./k15-fixtures";

const WINDOW = { what: "window", offsetMm: 3000, widthMm: 900, heightMm: 1200 };

/** A 6 m wall, 3600 mm tall, whose base starts `offsetMm` above its level (and ends `endMm`). */
function wall(offsetMm: number, endMm = offsetMm): K15Model {
  const m = new K15Model();
  m.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 4000 });
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { heightMm: 3600, thicknessMm: 200 } });
  const placement = wallOf(m.head).placement;
  if (offsetMm !== 0 || endMm !== 0) m.ok({ type: "set_element_placement", elementId: "w", placement: { kind: "line", ...(placement?.kind === "line" ? placement : {}), start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, startOffsetMm: offsetMm, endOffsetMm: endMm } } as Command);
  return m;
}
const wallOf = (m: ModelState, id = "w"): Wall => {
  const w = m.elements[id];
  if (w?.kind !== "wall") throw new Error("no wall");
  return w;
};
const openingOf = (m: ModelState, id = "o"): Opening => {
  const o = m.elements[id];
  if (o?.kind !== "opening") throw new Error("no opening");
  return o;
};
const stored = (m: K15Model, aboveMm: number, o = WINDOW): number => {
  const answer = sillFromLevel(wallOf(m.head), o, aboveMm, "metric");
  if ("problem" in answer) throw new Error(answer.problem);
  return answer.sillMm;
};
const refusal = (w: Wall, aboveMm: number, o: Parameters<typeof sillFromLevel>[1] = WINDOW) => {
  const answer = sillFromLevel(w, o, aboveMm, "metric");
  return "problem" in answer ? answer.problem : null;
};
const add = (sillMm: number): Command => ({ type: "create_hosted", elementId: "o", kind: "opening", openingType: "window", hostId: "w", s: 3000, side: 1, size: { widthMm: 900, heightMm: 1200 }, values: { [OPENING_SILL_KEY]: sillMm } });

it.each([[-600, 1500], [300, 600], [0, 900]])("with the base %d mm from its level, 900 above the level is stored as %d above the base", (offset, expected) => {
  const m = wall(offset);
  expect(stored(m, 900)).toBe(expected);
  m.ok(add(expected));
  expect(openingBottomOffsetMm(openingOf(m.head), m.head.elements)).toBe(900);
  // Given with no datum, 900 still means above the wall's base, as it always has.
  const old = wall(offset);
  old.ok(add(900));
  expect(openingBottomOffsetMm(openingOf(old.head), old.head.elements)).toBe(900 + offset);
});

it("takes the base under the opening's own centre on a sloped or stepped wall", () => {
  const sloped = wall(-600, 0);
  expect(stored(sloped, 900)).toBe(1200);
  expect(stored(sloped, 900, { ...WINDOW, offsetMm: 1500 })).toBe(1350);
  // Steps down 500 mm at 3 m.
  const step: WallBodyPoint[] = [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 3000, baseMm: 0, topMm: 3000 }, { atMm: 3000, baseMm: -500, topMm: 3000 }, { atMm: 6000, baseMm: -500, topMm: 3000 }];
  const w: Wall = { ...wallOf(sloped.head), bodyProfile: step };
  expect(sillFromLevel(w, { ...WINDOW, offsetMm: 1500 }, 900, "metric")).toEqual({ sillMm: 900 });
  expect(sillFromLevel(w, { ...WINDOW, offsetMm: 4500 }, 900, "metric")).toEqual({ sillMm: 1400 });
  // Across the step it has to clear the higher side.
  expect(refusal(w, -200, { ...WINDOW, offsetMm: 3000 })).toMatch(/sill would be 200 mm below its level, but wall w starts at its level there/);
});

it("checks the lower face of a wall whose top slopes across its thickness", () => {
  const bodyProfile = [0, 6000].map((atMm) => ({ atMm, baseMm: 0, topMm: 3000, leftTopMm: 2800, rightTopMm: 3200 }));
  const w: Wall = { ...wallOf(wall(0).head), bodyProfile };
  expect(refusal(w, 1600)).toBeNull();
  expect(refusal(w, 1700)).toMatch(/head would be 2.?900 mm above its level, but wall w stops 2.?800 mm/);
  expect(refusal(w, 1700, { ...WINDOW, pastTop: true })).toBeNull();
});

it("refuses one that would leave the wall, saying where the wall is", () => {
  const w = wallOf(wall(-600).head);
  expect(refusal(w, -600)).toBeNull();
  expect(refusal(w, -700)).toMatch(/sill would be 700 mm below its level, but wall w starts 600 mm below its level there/);
  expect(refusal(w, 1800)).toBeNull();
  expect(refusal(w, 1900)).toMatch(/head would be 3.?100 mm above its level, but wall w stops 3.?000 mm above its level there/);
  // One drawn to run past the wall's top is allowed to.
  expect(refusal(w, 1900, { ...WINDOW, pastTop: true })).toBeNull();
  const up = wallOf(wall(300).head);
  expect(refusal(up, 200)).toMatch(/starts 300 mm above its level/);
  const feet = sillFromLevel(w, WINDOW, -700, "imperial");
  expect("problem" in feet && feet.problem).toMatch(/2'-3 9\/16" below its level/);
});

it("keeps its height above its level when the wall is copied up, and its height above the base when the base moves", () => {
  const m = wall(-600);
  m.ok(add(stored(m, 900)));
  m.ok({ type: "copy_to_levels", ids: ["w", "o"], targets: [{ levelId: "lvl-2", idMap: { w: "w2", o: "o2" } }] });
  expect(openingBottomOffsetMm(openingOf(m.head, "o2"), m.head.elements)).toBe(900);
  // A taller wall changes neither.
  const placement = wallOf(m.head).placement;
  if (placement?.kind !== "line") throw new Error("not a line wall");
  m.ok({ type: "set_element_placement", elementId: "w", placement: { ...placement, startOffsetMm: -300, endOffsetMm: -300 } } as Command);
  expect(openingSillMm(openingOf(m.head), m.head.elements)).toBe(1500);
  expect(openingBottomOffsetMm(openingOf(m.head), m.head.elements)).toBe(1200);
});

it("cuts one hole that elevation, section, plan and quantities agree on, and undoes", () => {
  const m = wall(-600);
  const before = m.head;
  const made = m.ok(add(stored(m, 900)));
  const cut = hostVoidsOf(m.head.elements, "w").find((v) => v.elementId === "o");
  const ys = cut?.profile.map((p) => p.y) ?? [];
  // The hole is kept above the wall's base: 1500 to 2700 above a base 600 below the level.
  expect([Math.min(...ys), Math.max(...ys)]).toEqual([1500, 2700]);
  m.ok({ type: "create_view", viewId: "elev", name: "Elevation", viewType: "elevation", crop: { min: { x: 0, y: -1000 }, max: { x: 7000, y: 3500 } }, props: { scale: 50, section: { start: { x: -500, y: -1000 }, end: { x: 6500, y: -1000 }, depthMm: 2000, direction: 1 } } } as Command);
  m.ok({ type: "create_view", viewId: "cut", name: "Section", viewType: "section", crop: { min: { x: 0, y: -1000 }, max: { x: 4000, y: 3500 } }, props: { scale: 50, section: { start: { x: 3000, y: -1500 }, end: { x: 3000, y: 2500 }, depthMm: 500, direction: 1 } } } as Command);
  // Paper y of a height above the level, off the view's own frame.
  for (const viewId of ["elev", "cut"]) {
    const { scene, frame } = buildViewScene(m.head, viewId, [], { traceSources: true });
    const y = (mm: number) => modelToPaper(frame, { x: 0, y: mm }).y;
    const seen = scene.primitives.flatMap((p) => (p.kind === "line" ? [p.a.y, p.b.y] : p.kind === "fill" ? p.points.map((q) => q.y) : []));
    for (const mm of [900, 2100]) expect([viewId, mm, seen.some((v) => Math.abs(v - y(mm)) < 0.05)]).toEqual([viewId, mm, true]);
  }
  expect(elementsOfKind(m.head.elements, "opening")).toHaveLength(1);
  const undone = new K15Model();
  undone.head = before;
  undone.log.push(...m.log.slice(0, 4));
  const again = undone.ok(add(1500));
  expect(again.revision).toBe(made.revision);
  undone.ok({ type: "undo", revision: again.revision });
  expect(undone.head.elements.o).toBeUndefined();
  expect(hostVoidsOf(undone.head.elements, "w")).toHaveLength(0);
});
