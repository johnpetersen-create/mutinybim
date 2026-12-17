/**
 * @jest-environment node
 *
 * `LintEngine.check({ ids })` looks around each id, not across the span between scattered ids.
 */
import { LintDeadline } from "../src/engine";
import { UniformGrid } from "../src/spatial/grid";
import { config, engineFor, Model, SUPPLY, RETURN } from "./fixtures";

describe("LintEngine.check with ids", () => {
  it("queries each selected id just once and respects the deadline before scanning", () => {
    const m = new Model();
    const ids = m.duct("sa1", SUPPLY, [[10, 10], [50, 10]], 9);
    const a = ids.find((id) => m.head.elements[id]?.kind === "run_segment") as string;
    const engine = engineFor(m.head);
    const query = jest.spyOn(UniformGrid.prototype, "query");
    const opts = { config: config(), ids: [a, a, a], onlyRules: [] };
    try {
      engine.check(opts);
      expect(query).toHaveBeenCalledTimes(1);
      query.mockClear();
      expect(() => engine.check({ ...opts, deadline: -1 })).toThrow(LintDeadline);
      expect(query).not.toHaveBeenCalled();
    } finally {
      query.mockRestore();
    }
  });

  it("returns the clash near one id and leaves out a clash between two scattered ids", () => {
    const m = new Model();
    const seg = (ids: string[]) => ids.find((id) => m.head.elements[id]?.kind === "run_segment") as string;
    const a = seg(m.duct("sa1", SUPPLY, [[10, 10], [50, 10]], 9));
    m.duct("ra1", RETURN, [[30, 0], [30, 30]], 9);
    m.duct("sa2", SUPPLY, [[310, 10], [350, 10]], 9);
    m.duct("ra2", RETURN, [[330, 0], [330, 30]], 9);
    const c = seg(m.duct("sa3", SUPPLY, [[610, 10], [650, 10]], 9));
    const engine = engineFor(m.head, []);
    const hard = (ids?: string[]) => engine.check({ config: config(), ...(ids ? { ids } : {}) }).filter((f) => f.rule === "clash-hard");
    const all = hard();
    expect(all).toHaveLength(2);
    const pairA = all.find((f) => f.elementIds.includes(a));
    expect(pairA).toBeDefined();
    expect(hard([a]).map((f) => f.id)).toEqual([pairA?.id]);
    expect(hard([a, c]).map((f) => f.id)).toEqual([pairA?.id]);
  });
});
