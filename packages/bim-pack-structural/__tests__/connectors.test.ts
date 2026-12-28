/**
 * @jest-environment node
 *
 * Wood connectors, the pure checks, against hand arithmetic. Every product
 * here is made up: its numbers are test inputs, not anyone's ratings.
 */
import { capacityFor, connectorChecks, connectorSettingValues, gravityCombinations, type ConnectionPoint, type ConnectorDemand, type ConnectorProduct } from "../src";

const DUR = { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" };
const hanger: ConnectorProduct = {
  origin: "engineer", model: "TEST-H1", source: "test calculation", use: ["joist_hanger"], basis: "asd",
  capacities: [{ direction: "down", lb: 1000, duration: 1 }, { direction: "down", lb: 1150, duration: 1.15 }, { direction: "up", lb: 400, duration: 1.6 }],
  fasteners: [{ into: "header", type: "10d", count: 10 }, { into: "joist", type: "10d", count: 6 }],
  fits: { width: [1.5, 1.6], depth: [7.25, 11.25] }, limits: { skewDeg: 0, slopeDeg: 0 },
};
const load = (direction: ConnectorDemand["direction"], lb: number, extra: Partial<ConnectorDemand> = {}): ConnectorDemand => ({ name: `${direction} ${lb}`, direction, lb, basis: "asd", duration: 1, source: "t", combination: `${direction} ${lb}`, ...extra });
const point = (o: Partial<ConnectionPoint> = {}): ConnectionPoint => ({ id: "p", kind: "member_end", label: "J1 a", widthIn: 1.5, depthIn: 9.25, to: { kind: "member", id: "H1", widthIn: 3 }, hung: true, skewDeg: 0, slopeDeg: 0, demands: [load("down", 900)], noDemand: null, ...o });
const codes = (p: ConnectorProduct, pt: ConnectionPoint, c: Parameters<typeof connectorChecks>[1] = {}) => connectorChecks(p, c, pt).issues.map((i) => i.code);

describe("ASCE 7 2.4.1 combinations", () => {
  const r = { dead: 500, floor_live: 1000, roof_live: 400, snow: 800 };
  const by = (e: "2016" | "2022") => Object.fromEntries(gravityCombinations(r, e, DUR).map((c) => [c.name, c.lb]));
  it("takes snow whole under 7-16 and at 0.7 under 7-22", () => {
    // 500 + 800; 500 + 0.75 x 1000 + 0.75 x 800.
    expect(by("2016")).toMatchObject({ D: 500, "D + L": 1500, "D + Lr": 900, "D + S": 1300, "D + 0.75L + 0.75Lr": 1550, "D + 0.75L + 0.75(S)": 1850 });
    // 500 + 560; 500 + 750 + 0.75 x 560.
    expect(by("2022")["D + 0.7S"]).toBeCloseTo(1060, 6);
    expect(by("2022")["D + 0.75L + 0.75(0.7S)"]).toBeCloseTo(1670, 6);
  });
  it("gives each the duration of its shortest load", () => {
    expect(Object.fromEntries(gravityCombinations(r, "2016", DUR).map((c) => [c.name, c.duration]))).toEqual({ D: 0.9, "D + L": 1, "D + Lr": 1.25, "D + S": 1.15, "D + 0.75L + 0.75Lr": 1.25, "D + 0.75L + 0.75(S)": 1.15 });
  });
});

describe("capacity", () => {
  it("compares at the published duration and never scales one up", () => {
    expect(capacityFor(hanger, load("down", 900))).toMatchObject({ capacity: 1000, ratio: 0.9, status: "ok" });
    expect(capacityFor(hanger, load("down", 1100))).toMatchObject({ ratio: 1.1, status: "over" });
    // Roof live at 1.25: the 1.15 value, not 1000 x 1.25.
    expect(capacityFor(hanger, load("down", 1100, { duration: 1.25 }))).toMatchObject({ capacity: 1150, status: "ok" });
    // Dead alone at 0.9: only longer-lasting values would do, and none is stated.
    expect(capacityFor(hanger, load("down", 100, { duration: 0.9 })).status).toBe("not_stated");
  });
  it("refuses LRFD against ASD, and a direction with no value", () => {
    expect(capacityFor(hanger, load("down", 10, { basis: "lrfd", duration: null })).status).toBe("refused");
    expect(capacityFor(hanger, load("along", 10)).status).toBe("not_stated");
  });
  describe("the load a published value holds for", () => {
    // 1000 lb is published for ten-minute loads, 500 lb for permanent ones.
    const two: ConnectorProduct = { ...hanger, capacities: [{ direction: "down", lb: 1000, duration: 1.6 }, { direction: "down", lb: 500, duration: 0.9 }] };
    it("ASD with no duration is never matched, least of all to the largest value", () => {
      const d = load("down", 800, { duration: null });
      expect(capacityFor(two, d)).toMatchObject({ capacity: null, ratio: null, status: "not_stated", how: expect.stringMatching(/no load duration factor/) });
      expect(connectorChecks(two, {}, point({ demands: [d] })).issues).toEqual([expect.objectContaining({ code: "demand-duration", severity: "error" })]);
      // Not even one the smallest value would carry: it is not known what it is checked for.
      expect(capacityFor(two, load("down", 100, { duration: null })).status).toBe("not_stated");
    });
    it("ASD with a duration takes the value published for it or for a longer load", () => {
      expect(capacityFor(two, load("down", 800, { duration: 0.9 }))).toMatchObject({ capacity: 500, ratio: 1.6, status: "over" });
      expect(capacityFor(two, load("down", 800, { duration: 1.15 }))).toMatchObject({ capacity: 500, status: "over" });
      expect(capacityFor(two, load("down", 800, { duration: 1.6 }))).toMatchObject({ capacity: 1000, ratio: 0.8, status: "ok" });
    });
    it("a stated demand named D with no duration is not dropped as a dead load that can't govern", () => {
      expect(codes(two, point({ demands: [load("down", 800, { name: "D", duration: null }), load("down", 400, { duration: 1.6 })] }))).toEqual(["demand-duration"]);
    });
    const lrfd: ConnectorProduct = { ...hanger, basis: "lrfd", capacities: [{ direction: "down", lb: 1600, timeEffect: 1 }, { direction: "down", lb: 960, timeEffect: 0.6 }] };
    const strength = (lb: number, timeEffect: number | null) => load("down", lb, { basis: "lrfd", duration: null, timeEffect });
    it("LRFD is matched by time effect factor (NDS Table N3), the same way", () => {
      expect(capacityFor(lrfd, strength(1300, 1))).toMatchObject({ capacity: 1600, status: "ok" });
      expect(capacityFor(lrfd, strength(1300, 0.8))).toMatchObject({ capacity: 960, status: "over" });
      expect(capacityFor(lrfd, strength(900, 0.6))).toMatchObject({ capacity: 960, status: "ok" });
      expect(capacityFor(lrfd, strength(1300, null))).toMatchObject({ capacity: null, status: "not_stated", how: expect.stringMatching(/no time effect factor/) });
      expect(codes(lrfd, point({ demands: [strength(1300, null)] }))).toEqual(["demand-duration"]);
    });
    it("an LRFD value with no time effect factor, or with an ASD duration, matches nothing", () => {
      expect(capacityFor({ ...lrfd, capacities: [{ direction: "down", lb: 1600 }] }, strength(100, 1)).status).toBe("not_stated");
      expect(capacityFor({ ...lrfd, capacities: [{ direction: "down", lb: 1600, duration: 1.6 }] }, strength(100, 1)).status).toBe("not_stated");
    });
    it("two values for the same load are not picked between", () => {
      expect(capacityFor({ ...two, capacities: [...two.capacities, { direction: "down", lb: 700, duration: 1.6 }] }, load("down", 600, { duration: 1.6 }))).toMatchObject({ capacity: null, status: "not_stated", how: expect.stringMatching(/two/) });
    });
  });
  it("asks for a dead-only value only where dead governs", () => {
    const d = load("down", 300, { name: "D", duration: 0.9 });
    expect(codes(hanger, point({ demands: [d, load("down", 900)] }))).toEqual([]);
    // 300 / 0.9 = 333 is over 320 / 1.0: dead alone governs, so its missing value is reported.
    expect(codes(hanger, point({ demands: [d, load("down", 320)] }))).toEqual(["capacity-missing"]);
  });
});

describe("fit for the connection", () => {
  it("passes a hanger on a hung joist", () => expect(codes(hanger, point())).toEqual([]));
  it("reports over capacity", () => expect(codes(hanger, point({ demands: [load("down", 1100)] }))).toEqual(["over-capacity"]));
  it("refuses a hanger on a seated end, a chord and a post", () => {
    expect(codes(hanger, point({ hung: false }))).toContain("wrong-application");
    expect(codes(hanger, point({ kind: "chord", demands: [load("up", 100, { duration: 1.6 })] }))).toContain("wrong-application");
    expect(codes(hanger, point({ kind: "post_base" }))).toContain("wrong-application");
  });
  it("checks uplift against uplift, not against the down rating", () => {
    expect(codes(hanger, point({ demands: [load("down", 500), load("up", 450, { duration: 1.6 })] }))).toEqual(["over-capacity"]);
  });
  it("reports missing, short and different fasteners", () => {
    expect(codes({ ...hanger, fasteners: [] }, point())).toContain("fasteners-missing");
    const spec = (type: string, count: number) => ({ fasteners: [{ into: "header", type, count }, { into: "joist", type: "10d", count: 6 }] });
    expect(codes(hanger, point(), spec("10d", 10))).toEqual([]);
    expect(codes(hanger, point(), spec("10d", 8))).toEqual(["fasteners-incompatible"]);
    expect(codes(hanger, point(), spec("10d x 1-1/2", 10))).toEqual(["fasteners-incompatible"]);
  });
  it("reports a member of the wrong size, a skew, a slope and a service condition its source excludes", () => {
    expect(codes(hanger, point({ widthIn: 3 }))).toEqual(["size-incompatible"]);
    expect(codes(hanger, point({ widthIn: null }))).toEqual(["size-unread"]);
    expect(codes(hanger, point({ skewDeg: 30 }))).toEqual(["installation"]);
    expect(codes(hanger, point({ slopeDeg: 26.6 }))).toEqual(["installation"]);
    const { limits: _l, ...unlimited } = hanger;
    expect(codes(unlimited, point({ slopeDeg: 26.6 }))).toEqual(["installation-unstated"]);
    const dry = { ...hanger, limits: { ...hanger.limits, service: ["dry"] } };
    expect(codes(dry, point())).toEqual(["service-unstated"]);
    expect(codes(dry, point(), { service: "wet" })).toEqual(["installation"]);
    expect(codes(dry, point(), { service: "Dry" })).toEqual([]);
  });
  it("adds simultaneous loads in one direction before checking connector and anchorage", () => {
    const a = load("down", 600, { combination: "A" });
    const b = { ...a, source: "other reaction" };
    const result = connectorChecks(hanger, {}, point({ demands: [a, b] }));
    expect(result.checks).toMatchObject([{ status: "over", ratio: 1.2, demand: { lb: 1200 } }]);
    expect(codes(hanger, point({ demands: [a, { ...b, combination: "B" }] }))).toEqual([]);
    expect(codes(hanger, point({ demands: [a, { ...b, duration: null }] }))).toContain("demand-duration");
    const up = load("up", 150, { duration: 1.6, combination: "wind" });
    const base = point({ to: { kind: "foundation", id: "F1", widthIn: null }, demands: [up, up, load("down", 900)] });
    expect(codes(hanger, base, { anchorage: { basis: "asd", up: 250, source: "anchor test" } })).toEqual(["over-capacity"]);
  });
  it("does not reuse a fastener group to satisfy two requirements", () => {
    const group = { into: "header", type: "10d", count: 5 };
    const split = { ...hanger, fasteners: [group, { ...group, type: "10D" }] };
    expect(codes(split, point(), { fasteners: [group] })).toEqual(["fasteners-incompatible"]);
    expect(codes(split, point(), { fasteners: [group, group] })).toEqual([]);
  });
  it("adds two directions at once only by the source's own rule", () => {
    const strap: ConnectorProduct = { origin: "engineer", model: "TEST-T", source: "test calculation", use: ["tie"], basis: "asd", capacities: [{ direction: "up", lb: 500, duration: 1.6 }, { direction: "along", lb: 200, duration: 1.6 }], fasteners: [{ into: "plate", type: "8d", count: 5 }] };
    const wind = (d: ConnectorDemand["direction"], n: number) => load(d, n, { duration: 1.6, name: "0.6W", combination: "0.6W" });
    const at = (u: number, a: number) => point({ hung: false, demands: [wind("up", u), wind("along", a)] });
    expect(codes(strap, at(250, 80))).toEqual(["interaction-missing"]);
    const ruled = { ...strap, interaction: { rule: "linear" as const, source: "test rule" } };
    // 250/500 + 80/200 = 0.90; 350/500 + 80/200 = 1.10, though each alone passes.
    expect(codes(ruled, at(250, 80))).toEqual([]);
    expect(codes(ruled, at(350, 80))).toEqual(["over-capacity"]);
  });
  it("never takes a missing demand as none", () => {
    expect(codes(hanger, point({ demands: [], noDemand: "no path" }))).toEqual(["demand-missing"]);
    const tie: ConnectorProduct = { ...hanger, use: ["roof_to_wall"], limits: { slopeDeg: 45, skewDeg: 0 } };
    expect(codes(tie, point({ hung: false }))).toEqual(["demand-missing"]);
  });
  it("never takes the connector's rating as the anchorage's", () => {
    const hd: ConnectorProduct = { origin: "engineer", model: "TEST-HD", source: "test calculation", use: ["hold_down"], basis: "asd", capacities: [{ direction: "up", lb: 4000, duration: 1.6 }], fasteners: [{ into: "post", type: "SDS 1/4 x 2-1/2", count: 14 }] };
    const at = point({ kind: "chord", hung: false, to: { kind: "foundation", id: "F1", widthIn: null }, demands: [load("up", 3000, { duration: 1.6 })] });
    expect(codes(hd, at)).toEqual(["anchorage-unverified"]);
    expect(codes(hd, at, { anchorage: { basis: "asd", up: 3500, source: "ACI 318 Ch. 17 calculation A-1" } })).toEqual([]);
    expect(codes(hd, at, { anchorage: { basis: "asd", up: 2500, source: "ACI 318 Ch. 17 calculation A-1" } })).toEqual(["over-capacity"]);
    expect(codes(hd, at, { anchorage: { basis: "lrfd", up: 3500, source: "ACI 318 Ch. 17 calculation A-1" } })).toEqual(["basis-mismatch"]);
  });
});

describe("what a library may hold", () => {
  const put = (p: ConnectorProduct) => connectorSettingValues({ library: { H: p }, connections: [], scope: {} });
  it("wants a manufacturer's maker and revision, and each ASD value's duration", () => {
    expect(put(hanger)).toHaveProperty("values");
    expect(put({ ...hanger, origin: "manufacturer" })).toMatchObject({ refused: expect.stringMatching(/maker and the revision/) });
    expect(put({ ...hanger, capacities: [{ direction: "down", lb: 900 }] })).toMatchObject({ refused: expect.stringMatching(/load duration/) });
    expect(put({ ...hanger, capacities: [{ direction: "down", lb: 900, duration: 1 }, { direction: "down", lb: 950, duration: 1 }] })).toMatchObject({ refused: expect.stringMatching(/two capacities/) });
  });
  it("wants each LRFD value's time effect factor, and neither basis takes the other's", () => {
    const strong = (c: object) => put({ ...hanger, basis: "lrfd", capacities: [{ direction: "down", lb: 900, ...c }] });
    expect(strong({ timeEffect: 1 })).toHaveProperty("values");
    expect(strong({})).toMatchObject({ refused: expect.stringMatching(/time effect factor/) });
    expect(strong({ timeEffect: 1, duration: 1.6 })).toMatchObject({ refused: expect.stringMatching(/LRFD/) });
    expect(put({ ...hanger, capacities: [{ direction: "down", lb: 900, duration: 1, timeEffect: 1 }] })).toMatchObject({ refused: expect.stringMatching(/ASD/) });
  });
  it("takes no load duration factor over 1.6: NDS 11.3.2 keeps the impact factor off connections", () => {
    expect(put({ ...hanger, capacities: [{ direction: "down", lb: 900, duration: 2 }] })).toHaveProperty("refused");
  });
});
