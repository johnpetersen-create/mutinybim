/**
 * @jest-environment node
 *
 * #81: a slab saved before holes were checked on write (or one that arrived
 * another way) can hold openings the writers now refuse. The rule runs the
 * kernel's own `areaRingsProblem` over what is stored and says which opening.
 * The writers cannot make these records, so each case commits a valid slab and
 * then swaps its stored holes, as an old record would hold them.
 */
import { measuredPlanRings, withUpgradePolicy, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import type { BimElement } from "@permitzip/bim-kernel";
import { activeLintRules, type Finding } from "../src";
import type { RuleContext } from "../src/rules/registry";
import { Model, config, engineFor, FT } from "./fixtures";

const RULE = "slab-opening-invalid";
const square = (x: number, y: number, size: number): Vec2[] => [{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }];
const OUTER = square(0, 0, 10_000);
const HOLE = square(4000, 4000, 1000);

function slabModel(holes: Vec2[][] = []): Model {
  const m = new Model();
  withUpgradePolicy(
    () => true,
    () => m.ok({ type: "create_element", kind: "slab", elementId: "floor", levelId: "lvl-1", placement: { kind: "area", outline: OUTER, ...(holes.length ? { holes } : {}) }, size: { thicknessMm: 200 } }),
  );
  return m;
}

/** The model as an old record would hold it: the slab's stored holes replaced, whatever they are. */
function withStoredHoles(model: ModelState, holes: unknown): ModelState {
  const slab = model.elements.floor;
  if (slab?.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("expected an area slab");
  const placement = { ...slab.placement, holes } as typeof slab.placement;
  return { ...model, elements: { ...model.elements, floor: { ...slab, placement } } };
}

const hits = (model: ModelState) => engineFor(model).check({ config: config() }).filter((f) => f.rule === RULE);

describe(RULE, () => {
  it("is quiet for a slab with valid openings, with none, and with an empty list", () => {
    expect(hits(slabModel([HOLE, square(1000, 1000, 500)]).head)).toEqual([]);
    expect(hits(slabModel().head)).toEqual([]);
    expect(hits(withStoredHoles(slabModel().head, []))).toEqual([]);
    expect(hits(withStoredHoles(slabModel().head, undefined))).toEqual([]);
  });

  it.each<[string, Vec2[][], RegExp]>([
    ["an opening outside the outline", [square(15_000, 4000, 1000)], /^slab's hole 1 must sit strictly inside the outline/],
    ["an opening on the outline's edge", [square(0, 4000, 1000)], /^slab's hole 1 must sit strictly inside the outline/],
    ["a duplicated opening", [HOLE, HOLE], /^slab's holes 1 and 2 overlap/],
    ["the same opening reversed", [HOLE, [...HOLE].reverse()], /^slab's holes 1 and 2 overlap/],
    ["overlapping openings", [HOLE, square(4500, 4500, 1000)], /^slab's holes 1 and 2 overlap/],
    ["an opening inside another", [square(2000, 2000, 5000), HOLE], /^slab's holes 1 and 2 overlap/],
    ["an opening that crosses itself", [[{ x: 1000, y: 1000 }, { x: 4000, y: 4000 }, { x: 1000, y: 4000 }, { x: 3000, y: 1000 }]], /^slab's hole 1 crosses or touches itself/],
    ["an opening with no area", [[{ x: 1000, y: 1000 }, { x: 2000, y: 1000 }, { x: 3000, y: 1000 }]], /^slab's hole 1 has no area/],
    ["the second of two openings being the bad one", [HOLE, square(15_000, 4000, 1000)], /^slab's hole 2 must sit strictly inside the outline/],
  ])("flags %s, naming the slab and the opening", (_name, holes, message) => {
    const found = hits(withStoredHoles(slabModel().head, holes));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ rule: RULE, severity: "warning", elementIds: ["floor"], at: { level: "Level 1" } });
    expect(found[0]?.message).toMatch(message);
    expect(found[0]?.fix?.hint).toContain("nothing was changed");
  });

  it("puts the finding at the named opening", () => {
    const found = hits(withStoredHoles(slabModel().head, [HOLE, square(15_000, 4000, 1000)]));
    expect(found[0]?.at).toMatchObject({ x_ft: Math.round((15_000 / FT) * 1e5) / 1e5, y_ft: Math.round((4000 / FT) * 1e5) / 1e5 });
  });

  it("locates the warning on a sloped slab at its actual height above the level", () => {
    const model = withStoredHoles(slabModel().head, [HOLE, HOLE]);
    const slab = model.elements.floor;
    if (slab?.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("Missing floor");
    const placement = { ...slab.placement, offsetMm: 125, vertical: "top" as const, slope: { rise: 0.05, directionDeg: 0 } };
    const found = hits({ ...model, elements: { ...model.elements, floor: { ...slab, placement } } });
    expect(found[0]?.at?.z_ft).toBeCloseTo((125 + 4000 * 0.05) / FT, 5);
  });

  it("reports malformed stored openings through the full engine, without throwing", () => {
    const cases: [string, unknown, RegExp][] = [
      ["no list", null, /openings aren't a list of rings/],
      ["not an array", { not: "a list" }, /openings aren't a list of rings/],
      ["null ring", [null], /hole 1 isn't a list/],
      ["null corner", [HOLE, [null, ...HOLE]], /hole 2 isn't a list/],
      ["non-numeric coordinate", [[{ x: "a", y: 1 }, ...HOLE]], /hole 1 isn't a list/],
      ["non-finite coordinate", [[{ x: NaN, y: 0 }, ...HOLE]], /hole 1 isn't a list/],
      ["an entry with two corners", [[{ x: 0, y: 0 }, { x: 1, y: 1 }]], /hole 1 isn't a list of at least three corner points/],
      ["a second entry with two corners", [HOLE, [{ x: 0, y: 0 }, { x: 1, y: 1 }]], /hole 2 isn't a list of at least three corner points/],
    ];
    for (const [, holes, message] of cases) {
      const found = hits(withStoredHoles(slabModel().head, holes));
      expect(found).toHaveLength(1);
      expect(found[0]?.message).toMatch(message);
    }
  });

  it("updates the warning on edit and refuses a net area until the malformed opening is repaired", () => {
    const valid = slabModel([HOLE]).head;
    const broken = withStoredHoles(valid, [HOLE, null]);
    const engine = engineFor(valid);
    const check = () => engine.check({ config: config() }).filter(f => f.rule === RULE);
    expect(check()).toEqual([]);
    engine.advance(broken, ["floor"]);
    expect(check().map(f => f.message)).toEqual([expect.stringContaining("hole 2")]);
    expect(measuredPlanRings(broken.elements.floor!)).toBeNull();
    engine.advance(valid, ["floor"]);
    expect(check()).toEqual([]);
    expect(measuredPlanRings(valid.elements.floor!)?.netAreaMm2).toBe(99_000_000);
  });

  describe("stored outlines and other element kinds", () => {
    function runRule(slab: Record<string, unknown>) {
      const emitted: Finding[] = [];
      const ctx = {
        name: () => "slab",
        levelNameOf: () => "Level 1",
        elevationOfLevel: () => 0,
        emit: (f: Finding) => emitted.push(f),
      } as unknown as RuleContext;
      const rule = activeLintRules().find((r) => r.id === RULE);
      if (!rule) throw new Error("rule is not registered");
      rule.run(ctx, { id: "floor", kind: "slab", ...slab } as unknown as BimElement);
      return emitted;
    }
    const area = (extra: Record<string, unknown>) => ({ outline: OUTER, placement: { kind: "area", levelId: "lvl-1", outline: OUTER, offsetMm: 0, vertical: "top", ...extra } });

    it("says so when the outline cannot be read, instead of guessing", () => {
      const found = runRule({ outline: undefined, placement: { kind: "area", outline: "not a ring", holes: [HOLE] } });
      expect(found).toHaveLength(1);
      expect(found[0]?.message).toMatch(/outline isn't a list of corner points, so its openings can't be checked/);
    });

    it("stays quiet for no placement, a line placement, and a non-slab", () => {
      expect(runRule({ outline: OUTER })).toEqual([]);
      expect(runRule({ outline: OUTER, placement: { kind: "line" } })).toEqual([]);
      expect(runRule({ kind: "wall", ...area({ holes: [null] }) })).toEqual([]);
    });
  });

  it("changes nothing and answers the same every time", () => {
    const model = withStoredHoles(slabModel().head, [HOLE, HOLE, square(15_000, 0, 500)]);
    const before = JSON.stringify(model);
    const first = hits(model);
    const second = hits(model);
    expect(JSON.stringify(model)).toBe(before);
    expect(second).toEqual(first);
    expect(first).toHaveLength(1);
  });

  it("is a built-in rule of the default ruleset", () => {
    const rule = activeLintRules().find((r) => r.id === RULE);
    expect(rule).toMatchObject({ pack: "placement", severity: "warning", scope: "element", kinds: ["slab"] });
  });
});
