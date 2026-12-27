/**
 * @jest-environment node
 *
 * `create_element` and `create_elements` take a `label`. A wall used to accept
 * one and drop it without a word. It is the wall's mark: tags and schedules
 * already read a wall's own name from `values.mark`.
 */
import { elementMarkText, type Wall } from "../src";
import { element, twoLevels } from "./a13a-fixtures";

type Log = ReturnType<typeof twoLevels>;
const start = { x: 0, y: 0 };
const end = { x: 4000, y: 0 };
const draw = (extra: Readonly<Record<string, unknown>> = {}) => ({
  type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", placement: { kind: "line", start, end }, ...extra,
});

const wallOf = (m: Log, id = "w1"): Wall => {
  const el = element(m.head, id);
  if (el.kind !== "wall") throw new Error(`${id} is not a wall`);
  return el;
};

/** The wall one command draws on an empty level. */
const drawn = (extra?: Readonly<Record<string, unknown>>): Wall => {
  const m = twoLevels();
  m.ok(draw(extra));
  return wallOf(m);
};

describe("a wall's label", () => {
  it("is stored as its mark and leaves its type name alone", () => {
    const wall = drawn({ label: "  Garden wall " });
    expect(wall.values).toEqual({ mark: "Garden wall" });
    expect(elementMarkText(wall)).toBe("Garden wall");
    expect(wall.wallType).toBe("Wall");
  });

  it("is kept beside a wall type and the wall's other values", () => {
    const m = twoLevels();
    m.ok({ type: "create_element_type", typeId: "t1", name: "Sample 150", forKinds: ["wall"], values: {} });
    m.ok(draw({ typeId: "t1", label: "GW-1", values: { "sample.note": "kept" } }));
    expect(wallOf(m)).toMatchObject({ typeId: "t1", wallType: "Sample 150", values: { mark: "GW-1", "sample.note": "kept" } });
  });

  it("marks every wall of a chain", () => {
    const m = twoLevels();
    m.ok({ type: "create_elements", idPrefix: "run", levelId: "L1", kind: "wall", points: [start, end, { x: 4000, y: 3000 }], label: "GW-2" });
    expect(["run-1", "run-2"].map((id) => elementMarkText(wallOf(m, id)))).toEqual(["GW-2", "GW-2"]);
  });

  it("may repeat the mark given in values, and fills a blank one", () => {
    expect(drawn({ label: "GW-3", values: { mark: "GW-3" } }).values).toEqual({ mark: "GW-3" });
    expect(drawn({ label: "GW-3", values: { mark: " GW-3 " } }).values).toEqual({ mark: "GW-3" });
    expect(drawn({ label: "GW-3", values: { mark: " " } }).values).toEqual({ mark: "GW-3" });
  });

  it("is refused when values give a different mark, so neither is dropped", () => {
    const m = twoLevels();
    expect(m.refused(draw({ label: "GW-4", values: { mark: "GW-5" } }))).toMatch(/"GW-4".*"GW-5"/);
    expect(m.head.elements["w1"]).toBeUndefined();
  });

  it("refuses a conflicting mark for the entire run", () => {
    const m = twoLevels();
    expect(m.refused({ type: "create_elements", idPrefix: "run", levelId: "L1", kind: "wall", points: [start, end, { x: 4000, y: 3000 }], label: "GW-4", values: { mark: "GW-5" } })).toMatch(/"GW-4".*"GW-5"/);
    expect(m.head.elements["run-1"]).toBeUndefined();
  });

  it("counts the mark toward the limit on drawn values", () => {
    const values = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`sample.k${i}`, i]));
    expect(twoLevels().refused(draw({ label: "GW-4", values }))).toMatch(/80 values/);
    expect(drawn({ values }).values).toEqual(values);
  });

  it("changes nothing when none is given", () => {
    expect(drawn({ values: { mark: "GW-6" } }).values).toEqual({ mark: "GW-6" });
    expect(drawn().values).toBeUndefined();
  });

  it("can be edited as the wall's mark, and undone", () => {
    const m = twoLevels();
    m.ok(draw({ label: "GW-7" }));
    const { revision } = m.ok({ type: "set_element_values", elementIds: ["w1"], values: { mark: "GW-8" } });
    expect(elementMarkText(wallOf(m))).toBe("GW-8");
    m.ok({ type: "undo", revision });
    expect(elementMarkText(wallOf(m))).toBe("GW-7");
  });
});
