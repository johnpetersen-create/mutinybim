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
