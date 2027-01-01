/**
 * @jest-environment node
 *
 * Fastener groups against hand statics, and each fastener's value against struct.wood_connection.
 */
import { inPlaneForces, pullForces, runWoodConnection, runWoodFastenerGroup, WOOD_CONNECTION_EXAMPLE, WOOD_FASTENER_GROUP_EXAMPLE, type WoodFastenerGroupInput } from "../src";

const run = (i: unknown) => {
  const out = runWoodFastenerGroup(i);
  const value = (k: string) => out.values.find((v) => v.key === k)?.value;
  return { out, value, status: value("status"), rows: out.detail?.loads ?? [], errors: out.issues.filter((x) => x.severity === "error").map((x) => x.message).join(" | ") };
};
const EX = WOOD_FASTENER_GROUP_EXAMPLE;
const square = [{ x: 0, y: -2 }, { x: 0, y: 2 }, { x: 4, y: -2 }, { x: 4, y: 2 }];

describe("statics of the group", () => {
  it("a load off centre: an equal share and M r / J", () => {
    // 600 lb down, 3 in. off centre: M = 1,800 lb-in, J = 4 x 8 = 32. 1,800 x 2/32 = 112.5 each way.
    const f = inPlaneForces(square, { x: 0, y: -600 }, { x: 5, y: 0 });
    expect(f).toEqual([{ x: -112.5, y: -37.5 }, { x: 112.5, y: -37.5 }, { x: -112.5, y: -262.5 }, { x: 112.5, y: -262.5 }].map((p) => ({ x: expect.closeTo(p.x, 6), y: expect.closeTo(p.y, 6) })));
  });
  it("uneven rows: the forces still add up to the load and its moment", () => {
    const at = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 6, y: 0 }, { x: 0, y: 2.5 }, { x: 3, y: 2.5 }];
    const f = inPlaneForces(at, { x: 200, y: 500 }, { x: 9, y: 1 });
    if (typeof f === "string") throw new Error(f);
    expect(f.reduce((t, p) => t + p.x, 0)).toBeCloseTo(200, 6);
    expect(f.reduce((t, p) => t + p.y, 0)).toBeCloseTo(500, 6);
    expect(f.reduce((t, p, k) => t + (at[k]?.x ?? 0) * p.y - (at[k]?.y ?? 0) * p.x, 0)).toBeCloseTo(9 * 500 - 1 * 200, 6);
  });
  it("a pull off centre: N/n + N e c / I", () => {
    // 400 lb, 1 in. toward x = 4: 100 + 400 x 2/16 = 150 and 50.
    expect(pullForces(square, 400, { x: 3, y: 0 })).toEqual([50, 50, 150, 150].map((v) => expect.closeTo(v, 6)));
    expect(pullForces([{ x: 0, y: 0 }, { x: 4, y: 0 }], 100, { x: 3, y: 0 })).toEqual([25, 75].map((v) => expect.closeTo(v, 6)));
  });
  it("what the fasteners can't hold is refused", () => {
    expect(inPlaneForces([{ x: 0, y: 0 }], { x: 0, y: 100 }, { x: 3, y: 0 })).toMatch(/one fastener/);
    expect(pullForces([{ x: 0, y: 0 }, { x: 4, y: 0 }], 100, { x: 2, y: 1 })).toMatch(/one line/);
  });
});

describe("each fastener at its own angle", () => {
  it("nails centred along the grain match struct.wood_connection", () => {
    const { rows: _r, per_row: _p, lateral_lb: _l, withdrawal_lb: _w, load_source: _s, load_duration_factor: _d, main, side, ...rest } = WOOD_CONNECTION_EXAMPLE;
    const turn = ({ load_to_grain_deg: _g, ...m }: typeof main) => ({ ...m, grain_deg: 0 });
    const g = run({ ...rest, main: turn(main), side: turn(side), fasteners: [{ x_in: 0, y_in: 0 }, { x_in: 2, y_in: 0 }, { x_in: 4, y_in: 0 }], loads: [{ name: "Tie", kind: "sideways", x_lb: 400, at: { x_in: 0, y_in: 0 }, load_duration_factor: 1.15, source: "test" }] });
    const c = runWoodConnection(WOOD_CONNECTION_EXAMPLE);
    expect(g.value("utilisation_lateral_1")).toBe(c.values.find((v) => v.key === "utilisation_lateral")?.value);
    expect(g.status).toBe("passes");
  });
  it("the worst bolt's value falls with its angle to the grain", () => {
    const [seat, wind] = run(EX).rows;
    // Bolt 3: 112.5 along and 262.5 across: 66.8 degrees.
    expect(seat?.fasteners[2]?.lateralLb).toBeCloseTo(285.6, 1);
    expect(seat?.fasteners[2]?.capacityLb ?? 0).toBeLessThan(wind?.fasteners[2]?.capacityLb ?? 0);
  });
  it("lift and down are each their own case", () => {
    const both = run({ ...EX, loads: [...EX.loads, { name: "Wind lifting", kind: "uplift", y_lb: 500, at: { x_in: 2, y_in: 0 }, load_duration_factor: 1.6, source: "test" }] });
    expect(both.rows.map((r) => r.kind)).toEqual(["down", "sideways", "uplift"]);
    expect(both.rows[2]?.fasteners.map((f) => f.lateralLb)).toEqual([125, 125, 125, 125].map((v) => expect.closeTo(v, 6)));
  });
  it("too close to an edge or an end is refused with its distance", () => {
    expect(run({ ...EX, main: { ...EX.main, outline: { start_in: -0.5, end_in: null, low_in: -4.625, high_in: 4.625 } } }).errors).toMatch(/end distance is 0.5/);
  });
});

describe("rows follow the load", () => {
  const wide = { start_in: null, end_in: null, low_in: -10, high_in: 10 };
  const across = { ...EX.loads[0]!, name: "Down", y_lb: -400, at: { x_in: 0, y_in: 0 } };
  const along = { ...EX.loads[1]!, name: "Along", x_lb: 400, at: { x_in: 0, y_in: 0 } };
  const on = (at: readonly (readonly [number, number])[], load: WoodFastenerGroupInput["loads"][number], main: Partial<WoodFastenerGroupInput["main"]> = {}) => {
    const c = at.reduce(([x, y], p) => [x + p[0] / at.length, y + p[1] / at.length], [0, 0]);
    return run({ ...EX, main: { ...EX.main, outline: wide, ...main }, fasteners: at.map(([x_in, y_in]) => ({ x_in, y_in })), loads: [{ ...load, at: { x_in: c[0], y_in: c[1] } }] });
  };
  it("across the grain, bolts side by side along it are two rows: 5D between them at l/D 7", () => {
    // 3.5/0.5 = 7, so 5 x 0.5 = 2.5 in.
    expect(on([[0, 0], [2, 0]], across).errors).toMatch(/spacing between rows is 2.00 in., under the least allowed 2.50 in/);
    expect(on([[0, 0], [2.5, 0]], across).status).toBe("passes");
    // Along the grain the same two are one row, at the full 4D.
    expect(on([[0, 0], [2, 0]], along).status).toBe("passes");
  });
  it("across the grain, bolts stacked over each other are one row: 3D, and the group action of four", () => {
    const thin = { thickness_in: 1 };
    expect(on([0, 1.25, 2.5, 3.75].map((y) => [0, y] as const), across, thin).errors).toMatch(/spacing in a row is 1.25 in., under the least allowed 1.50 in/);
    const four = on([0, 1.6, 3.2, 4.8].map((y) => [0, y] as const), across, thin);
    const one = on([[0, 0]], across, thin);
    // 1.6 in. of the full 2 in. (4D): 0.8. Cg takes the rest off.
    expect((four.rows[0]?.fasteners[0]?.capacityLb ?? 0) / (one.rows[0]?.fasteners[0]?.capacityLb ?? 1)).toBeLessThan(0.8);
    expect(four.out.issues.map((x) => x.message).join()).toMatch(/run across it/);
  });
  it("fasteners over 5 in. apart across the grain are refused by their own distance, not by the least gap", () => {
    // Rows at -5, -2.5 and 5: 10 in. from first to last.
    expect(on([[0, -5], [0, -2.5], [0, 5]], along).errors).toMatch(/10.00 in. apart across the grain/);
    expect(on([[0, -2.6], [0, 2.6]], across).errors).toMatch(/5.20 in. apart across the grain/);
  });
  it("uses the widest row gap at a slender bolt's edge", () => {
    // 7D in the wood. The 4 in. gap requires 2 in. to the edge,
    // even though the next gap is just 1 in.
    const near = { outline: { start_in: null, end_in: null, low_in: -1, high_in: 10 } };
    expect(on([[0, 0], [0, 4], [0, 5]], along, near).errors).toMatch(/edge distance is 1.00 in., under the least allowed 2.00 in/);
  });
  it("uneven spacing shares the load by its largest gap", () => {
    const z = (xs: number[]) => on(xs.map((x) => [x, 0] as const), along, { gross_area_in2: 8 }).rows[0]?.fasteners[0]?.capacityLb ?? 0;
    expect(z([0, 2, 12])).toBeCloseTo(z([0, 10, 20]), 6);
    expect(z([0, 2, 12])).toBeLessThan(z([0, 2, 4]));
  });
  it("the smallest geometry factor serves every bolt in the group", () => {
    // Ends at 3.5D and 5.5D for a bolt pushed toward the end: 0.5 for the first, and for both.
    const end = { outline: { ...wide, end_in: 1.75 } };
    const [far, near] = on([[-4, 0], [0, 0]], along, end).rows[0]?.fasteners ?? [];
    expect(far?.capacityLb).toBeCloseTo(near?.capacityLb ?? 0, 9);
    const clear = on([[-4, 0], [0, 0]], along).rows[0]?.fasteners[0]?.capacityLb ?? 0;
    expect((far?.capacityLb ?? 0) / clear).toBeCloseTo(0.5, 6);
  });
  it("uses the measured projection for an oblique load on a long straight row", () => {
    // Both alternative row readings span eight inches along the wood and zero across.
    expect(on([[0, 0], [4, 0], [8, 0]], { ...along, y_lb: 400 }).errors).toBe("");
  });
  it("checks the higher shear from either end when twist and net load act together", () => {
    const narrow = { outline: { start_in: -20, end_in: 20, low_in: -2.75, high_in: 2.75 } };
    for (const twist of [1600, -1600]) {
      // 400 lb in opposite directions from twist plus 100 lb down on each bolt.
      const r = on([[0, 0], [4, 0]], { ...across, y_lb: -200, twist_lb_in: twist }, narrow);
      expect(r.value("utilisation_main_shear_1")).toBeCloseTo(500 / 240.625, 2);
    }
  });
  it("pairs close staggered rows for group action but keeps their real geometry", () => {
    // Four bolts per row, offset 4 in. At a 0.8 in. row gap they share
    // like eight at 4 in. At exactly one quarter, they stay four at 8 in.
    const capacity = (gap: number) => on([0, 8, 16, 24].flatMap((x) => [[x, 0] as const, [x + 4, gap] as const]), along).rows[0]?.fasteners[0]?.capacityLb ?? 0;
    const line = (n: number, spacing: number) => on(Array.from({ length: n }, (_, x) => [x * spacing, 0] as const), along).rows[0]?.fasteners[0]?.capacityLb ?? 0;
    expect(capacity(0.8)).toBeGreaterThan(0);
    expect(capacity(0.8)).toBeCloseTo(line(8, 4), 5);
    expect(capacity(1)).toBeCloseTo(line(4, 8), 5);
  });
  it("a twist alone shears the wood between the bolts", () => {
    // 1,600 lb-in on bolts 4 in. apart: 400 lb up and 400 lb down.
    const twist = { ...across, y_lb: 0, twist_lb_in: 1600 };
    const narrow = { outline: { start_in: -20, end_in: 20, low_in: -2.75, high_in: 2.75 } };
    const r = on([[0, 0], [4, 0]], twist, narrow);
    // Each bolt on the middle: 2.75 of 5.5 in., within five depths of an end. 2/3 x 150 x 3.5 x 2.75 x 0.25 = 240.6.
    expect(r.value("utilisation_main_shear_1")).toBeCloseTo(400 / 240.6, 2);
    expect(on([[0, 0], [4, 0]], twist, { ...narrow, shear: undefined }).errors).toMatch(/State its outline and its Fv'/);
  });
});

describe("across the grain", () => {
  const on = (o: Partial<WoodFastenerGroupInput["main"]>, y = [-2, 2]) => run({ ...EX, main: { ...EX.main, ...o }, fasteners: y.flatMap((v) => [{ x_in: 0, y_in: v }, { x_in: 4, y_in: v }]) });
  it("the wood's shear at the connection, 2/3 Fv' b de (de/d)²", () => {
    // Pushed down, so de is from the bottom edge to the top bolts: 6.625 of 9.25. 2/3 x 150 x 3.5 x 6.625 x 0.513 = 1,189.5.
    expect(run(EX).value("utilisation_main_shear_1")).toBeCloseTo(600 / 1189.5, 3);
  });
  it("tension across the grain has no strength: refused unless reinforced", () => {
    expect(on({ across_grain: "unreinforced" })).toMatchObject({ status: "incomplete", errors: expect.stringMatching(/no strength/) });
    expect(on({ across_grain: { reinforced_by: "screws on detail 5" } }).status).toBe("passes");
    expect(on({ across_grain: undefined }).status).toBe("incomplete");
  });
  it("'none' is not taken for a load hung below the middle", () => {
    expect(on({ across_grain: "none" }, [-2.6, -0.1]).errors).toMatch(/half of the depth the load pushes toward/);
  });
  it("without the wood's Fv' it is incomplete", () => expect(on({ shear: undefined }).errors).toMatch(/State its outline and its Fv'/));
});
