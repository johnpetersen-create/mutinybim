/**
 * @jest-environment node
 *
 * `Beam.depthMeasured`: how it is drawn, set, cleared and kept by the edits that change a beam, who may store it, and
 * what happens as a beam nears plumb.
 */
import { BEAMS_DEPTH_SQUARE_FEATURE, beamDepthScale, beamVerticalDepthMm, type Beam } from "../src";
import { ALL, twoLevels, type Log, type Policy } from "./a13a-fixtures";

const OLDER: Policy = (feature) => feature !== BEAMS_DEPTH_SQUARE_FEATURE;
const RUN = 3000;
const line = { kind: "line", start: { x: 0, y: 0 }, end: { x: RUN, y: 0 } } as const;
const rafter = { type: "create_element", elementId: "r", levelId: "L2", kind: "beam", placement: line, size: { widthMm: 38.1, depthMm: 285.75 }, endOffsetMm: 1000 } as const;
const placed = (rise: number) => ({ ...line, levelId: "L2", startOffsetMm: 0, endOffsetMm: rise, lateral: "center", vertical: "top" });
const beamOf = (m: Log, id = "r"): Beam => {
  const el = m.head.elements[id];
  if (el?.kind !== "beam") throw new Error(`no beam ${id}`);
  return el;
};

describe("a beam's depth, square to it or vertical", () => {
  it("is vertical unless it says otherwise, and a beam that says vertical stores nothing", () => {
    const m = twoLevels("depth-default");
    m.ok(rafter);
    m.ok({ ...rafter, elementId: "v", depthMeasured: "vertical" });
    for (const id of ["r", "v"]) {
      expect(beamOf(m, id)).not.toHaveProperty("depthMeasured");
      expect(beamDepthScale(beamOf(m, id))).toBe(1);
    }
  });

  it("is deeper vertically by the slope, and never on a level or curved beam", () => {
    const m = twoLevels("depth-scale");
    m.ok({ ...rafter, depthMeasured: "square" });
    expect(beamVerticalDepthMm(beamOf(m), 285.75)).toBeCloseTo(285.75 * Math.sqrt(10) / 3, 9);
    m.ok({ type: "set_element_placement", elementId: "r", placement: placed(0) });
    expect(beamDepthScale(beamOf(m))).toBe(1);
    m.ok({ type: "set_element_placement", elementId: "r", placement: { kind: "path", levelId: "L2", start: line.start, segments: [{ kind: "arc", to: line.end, bulge: 0.2 }], offsetMm: 0, lateral: "center" } });
    expect(beamOf(m).depthMeasured).toBe("square");
    expect(beamDepthScale(beamOf(m))).toBe(1);
  });

  it("reads a word from a newer release as vertical", () => {
    const m = twoLevels("depth-word");
    m.ok(rafter);
    expect(beamDepthScale({ ...beamOf(m), depthMeasured: "along_the_web" })).toBe(1);
  });

  it("is kept when the beam is moved, placed again, copied, retyped or given a value, and undo puts it back", () => {
    const m = twoLevels("depth-kept");
    m.ok({ ...rafter, depthMeasured: "square" });
    m.ok({ type: "move_elements", ids: ["r"], delta: { x: 100, y: 200 } });
    m.ok({ type: "set_element_placement", elementId: "r", placement: placed(500) });
    m.ok({ type: "set_element_values", elementIds: ["r"], values: { mark: "R-1" } });
    m.ok({ type: "create_element_type", typeId: "t", name: "2x10", forKinds: ["beam"], size: { widthMm: 38.1, depthMm: 234.95 } });
    m.ok({ type: "set_element_type", elementIds: ["r"], typeId: "t" });
    m.ok({ type: "copy_elements", ids: ["r"], newIds: ["r2"], delta: { x: 0, y: 600 } });
    expect(beamOf(m)).toMatchObject({ depthMeasured: "square", depthMm: 235 });
    expect(beamOf(m, "r2").depthMeasured).toBe("square");
    const { revision } = m.ok({ type: "set_beam_depth", elementIds: ["r"], measured: "vertical" });
    expect(beamOf(m)).not.toHaveProperty("depthMeasured");
    m.ok({ type: "undo", revision });
    expect(beamOf(m).depthMeasured).toBe("square");
  });
});

describe("set_beam_depth", () => {
  const start = () => {
    const m = twoLevels("depth-set");
    m.ok(rafter);
    return m;
  };

  it("changes how the depth is measured, the depth, or both, and holds the placement line", () => {
    const m = start();
    const before = beamOf(m);
    m.ok({ type: "set_beam_depth", elementIds: ["r"], measured: "square" });
    expect(beamOf(m)).toMatchObject({ depthMeasured: "square", depthMm: 285.75, widthMm: 38.1, placement: before.placement });
    m.ok({ type: "set_beam_depth", elementIds: ["r"], depthMm: 235 });
    expect(beamOf(m)).toMatchObject({ depthMeasured: "square", depthMm: 235 });
    m.ok({ type: "set_beam_depth", elementIds: ["r"], measured: "vertical", depthMm: 301.25 });
    expect(beamOf(m)).toMatchObject({ depthMm: 301.25 });
    expect(beamOf(m)).not.toHaveProperty("depthMeasured");
  });

  it("refuses in words what it can't change", () => {
    const m = start();
    m.ok({ type: "create_element", elementId: "w", levelId: "L1", kind: "wall", placement: line });
    m.ok({ ...rafter, elementId: "o", size: undefined, sectionOutline: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 100 }] });
    expect(m.refused({ type: "set_beam_depth", elementIds: ["r"] })).toBe("Give how the depth is measured, the new depth, or both");
    expect(m.refused({ type: "set_beam_depth", elementIds: ["w"], measured: "square" })).toMatch(/isn't a beam/);
    expect(m.refused({ type: "set_beam_depth", elementIds: ["o"], depthMm: 200 })).toMatch(/takes its depth from its section/);
    m.ok({ type: "set_beam_depth", elementIds: ["o"], measured: "square" });
    expect(m.refused({ type: "create_element", elementId: "w2", levelId: "L1", kind: "wall", placement: { ...line, start: { x: 0, y: 900 }, end: { x: RUN, y: 900 } }, depthMeasured: "square" })).toMatch(/Only a beam's depth/);
    m.ok({ type: "lock_elements", elementIds: ["r"], state: "issued", reason: "Issued" });
    expect(m.refused({ type: "set_beam_depth", elementIds: ["r"], measured: "square" })).toMatch(/lock|issued/i);
  });
});

describe("near plumb", () => {
  it("allows 45°, and refuses a steeper beam however the edit gets there", () => {
    const m = twoLevels("depth-steep");
    m.ok({ ...rafter, endOffsetMm: RUN, depthMeasured: "square" });
    expect(beamDepthScale(beamOf(m))).toBeCloseTo(Math.SQRT2, 12);
    expect(m.refused({ type: "set_element_placement", elementId: "r", placement: placed(RUN + 50) })).toMatch(/steeper than 45°.*brace or a column/);
    // Steeper is still a beam with a vertical depth, which can be placed that way today. It can't take a square one.
    m.ok({ ...rafter, elementId: "v" });
    m.ok({ type: "set_element_placement", elementId: "v", placement: placed(2 * RUN) });
    expect(m.refused({ type: "set_beam_depth", elementIds: ["v"], measured: "square" })).toMatch(/steeper than 45°/);
  });

  it("moves a beam at exactly 45° without refusing it for rounding", () => {
    const m = twoLevels("depth-45");
    const rise = Math.hypot(1234.5, 987.6);
    m.ok({ ...rafter, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 1234.5, y: 987.6 } }, endOffsetMm: rise - 0.01, depthMeasured: "square" });
    m.ok({ type: "move_elements", ids: ["r"], delta: { x: 0.33, y: 0.77 } });
    expect(beamOf(m).depthMeasured).toBe("square");
  });

  it("holds the ratio at 45° for a steeper record from elsewhere, so its depth never grows without limit", () => {
    const m = twoLevels("depth-plumb");
    m.ok(rafter);
    const beam = beamOf(m);
    if (beam.placement?.kind !== "line") throw new Error("no line");
    for (const end of [{ x: 100, y: 0 }, { x: 1e-9, y: 0 }]) {
      expect(beamDepthScale({ ...beam, depthMeasured: "square", end })).toBe(Math.SQRT2);
    }
  });
});

describe("with an older app or server", () => {
  it("won't store a square depth, and still draws and edits beams as before", () => {
    const m = twoLevels("depth-older");
    expect(m.refused({ ...rafter, depthMeasured: "square" }, OLDER)).toMatch(/older version that would draw a sloped beam too shallow/);
    m.ok({ ...rafter, depthMeasured: "vertical" }, OLDER);
    expect(m.refused({ type: "set_beam_depth", elementIds: ["r"], measured: "square" }, OLDER)).toMatch(/older version/);
  });

  it("doesn't lose the field when an older app moves, places, retypes or copies the beam", () => {
    const m = twoLevels("depth-older-edits");
    m.ok({ ...rafter, endOffsetMm: 0, depthMeasured: "square" }, ALL);
    m.ok({ type: "move_elements", ids: ["r"], delta: { x: 10, y: 0 } }, OLDER);
    m.ok({ type: "set_element_placement", elementId: "r", placement: placed(300) }, OLDER);
    m.ok({ type: "set_element_values", elementIds: ["r"], values: { mark: "R-1" } }, OLDER);
    m.ok({ type: "copy_elements", ids: ["r"], newIds: ["r2"], delta: { x: 0, y: 600 } }, OLDER);
    expect([beamOf(m).depthMeasured, beamOf(m, "r2").depthMeasured]).toEqual(["square", "square"]);
  });
});
