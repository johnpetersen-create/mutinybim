// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import type { ModelState, Wall, WallCut } from "@permitzip/bim-kernel";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "../src";

const RULE = "wall-recess-fit";
const NICHE = { id: "niche", kind: "recess", face: "left", fromMm: 1000, toMm: 2000, bottomMm: 500, topMm: 1500, depthMm: 100 } as const;

/** Wall "w" east along x, 200 thick and 3000 high, with these cuts as a merge or an older version would leave them. */
function model(cuts: readonly WallCut[], more: (m: Log) => void = () => {}): Log {
  const m = twoLevels();
  m.ok({ type: "create_element", kind: "wall", elementId: "w", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  more(m);
  m.head = { ...m.head, elements: { ...m.head.elements, w: { ...(m.head.elements.w as Wall), cuts } } };
  return m;
}
const window = (s: number) => (m: Log) => { m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", mark: "W1", hostId: "w", s, side: 1, size: { widthMm: 900, heightMm: 900 }, values: { "opening.sill_mm": 900 } }); };
const tee = (x: number) => (m: Log) => { m.ok({ type: "create_element", kind: "wall", elementId: "tee", levelId: "L1", size: { thicknessMm: 100, heightMm: 3000 }, placement: { kind: "line", start: { x, y: 100 }, end: { x, y: 3000 } } }); };

const of = (found: readonly Finding[]) => found.filter((f) => f.rule === RULE);
function check(state: ModelState): readonly Finding[] {
  const engine = new LintEngine();
  engine.build(state);
  return of(engine.check({ config: DEFAULT_LINT_CONFIG }));
}
/** What a check of only this edit finds. */
function after(m: Log, command: { type: string } & Record<string, unknown>): readonly Finding[] {
  const previous = m.head;
  const engine = new LintEngine();
  engine.build(previous);
  const cs = m.ok(command);
  const changed = [...cs.elements.map((e) => e.id as string), ...(cs.removedIds ?? [])];
  const before = engine.boxesIn(previous, changed);
  engine.advance(m.head, changed);
  return of(engine.run(engine.scopeFor(changed, before, engine.boxesIn(m.head, changed), 600), { config: DEFAULT_LINT_CONFIG, previous }));
}

describe(RULE, () => {
  it("is quiet for a wall without cuts, and one whose recess is whole and clear", () => {
    expect(check(model([]).head)).toEqual([]);
    expect(check(model([NICHE], (m) => { window(3000)(m); tee(4000)(m); }).head)).toEqual([]);
  });

  it.each<[string, readonly WallCut[], (m: Log) => void, string[], RegExp]>([
    ["one too deep to cut", [{ ...NICHE, depthMm: 198 }], () => {}, ["w"], /^Recess niche in .* isn't cut, because it would leave almost no wall behind it\.$/],
    ["one of an unknown kind", [{ id: "x", kind: "chase" }], () => {}, ["w"], /^Recess x in .* isn't cut, because this version doesn't know that kind of cut\.$/],
    ["a list that can't be read", "junk" as unknown as readonly WallCut[], () => {}, ["w"], /^A cut in .* isn't cut, because it can't be read\.$/],
    ["one past the wall's end", [{ ...NICHE, fromMm: 5500, toMm: 6500 }], () => {}, ["w"], /runs past the edge of the wall, so only part of it is cut\.$/],
    ["one under a window", [NICHE], window(2300), ["w", "win"], /overlaps window W1\.$/],
    ["one where a wall stops", [NICHE], tee(1500), ["w", "tee"], /is where Wall tee meets this wall, so there is a gap between them\.$/],
  ])("reports %s", (_name, cuts, more, ids, message) => {
    const [hit, ...rest] = check(model(cuts, more).head);
    expect(rest).toEqual([]);
    expect([...(hit?.elementIds ?? [])].sort()).toEqual([...ids].sort());
    expect(hit?.message).toMatch(message);
    expect(hit?.at.level).toBe("Level 1");
  });

  it("reports each same-face pair once, with both cut ids and only the actual wall selected", () => {
    const hits = check(model([NICHE, { ...NICHE, id: "second" }, { ...NICHE, id: "third" }]).head);
    expect(hits).toHaveLength(3);
    expect(hits.every((hit) => hit.elementIds.length === 1 && hit.elementIds[0] === "w")).toBe(true);
    expect(hits.map((hit) => hit.message)).toEqual(expect.arrayContaining([
      expect.stringMatching(/Recess niche in .* overlaps recess second on the same face/),
      expect.stringMatching(/Recess niche in .* overlaps recess third on the same face/),
      expect.stringMatching(/Recess second in .* overlaps recess third on the same face/),
    ]));
  });

  it("puts the finding at the recess", () => {
    expect(check(model([NICHE], tee(1500)).head)[0]?.at).toMatchObject({ x_ft: 4.92126, y_ft: 0, z_ft: 3.28084 });
  });

  it("follows edits to the window, the other wall and the wall's type", () => {
    const over = model([NICHE], window(2300));
    expect(after(over, { type: "set_opening_size", elementIds: ["win"], heightMm: 800 })).toHaveLength(1);
    expect(after(over, { type: "move_elements", ids: ["win"], delta: { x: 1000, y: 0 } })).toEqual([]);
    const meets = model([NICHE], tee(4000));
    expect(after(meets, { type: "move_wall", wallId: "tee", delta: { x: -2500, y: 0 } })).toHaveLength(1);
    const typed = model([NICHE], (m) => {
      m.ok({ type: "create_element_type", typeId: "wt", name: "Type", forKinds: ["wall"] });
      m.ok({ type: "set_element_type", elementIds: ["w"], typeId: "wt" });
    });
    expect(after(typed, { type: "set_element_values", elementIds: ["wt"], values: { "architecture.wall_function": "CURTAIN" } })).toEqual([expect.objectContaining({ message: expect.stringMatching(/the wall is a curtain or glazed wall/) })]);
  });
});
