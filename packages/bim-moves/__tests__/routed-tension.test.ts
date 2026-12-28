// SPDX-License-Identifier: Apache-2.0
import {
  inspectRoutedTension, readRoutedTension, ROUTED_TENSION_PRESETS,
  solveRoutedTension, tensionBeltFixture, tensionBlindFixture, tensionTwoRailFixture,
  type RoutedTensionFixture,
} from "../src/geometry/routed-tension";

const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe("native G5 routed tension", () => {
  const met = solveRoutedTension(ROUTED_TENSION_PRESETS.met);
  const short = solveRoutedTension(ROUTED_TENSION_PRESETS.short);
  const unknown = solveRoutedTension(ROUTED_TENSION_PRESETS.unknown);
  test.each([
    [met, "clear", null], [short, "blocked", "limit"], [unknown, "not_proven", "unresolved: Ladder near: tension minimum N"],
  ])("independently replays authored native receipt %#", (r, verdict, stop) => {
    const result = readRoutedTension(copy(r), r.fixture);
    expect(result).toMatchObject({ status: "ok", summary: { verdict, stop } });
  });
  test("cold stop withholds all values; named cap failure is not a contact witness", () => {
    expect(inspectRoutedTension(unknown, unknown.fixture)).toMatchObject({ bands: [], cells: [] });
    expect(inspectRoutedTension(unknown, unknown.fixture).rows.every(row => row.achieved === null && row.status === "unknown")).toBe(true);
    expect(inspectRoutedTension(short, short.fixture).rows.find(r => r.id === "Lift cord left: tension cap N"))
      .toMatchObject({ achieved: null, status: "short", relation: "<=", limit: 1 });
    expect(short.witness.summary.verified).toBeNull();
  });
  test("lift cord affine closed form is enclosed in every verified cell", () => {
    const view = inspectRoutedTension(met, met.fixture);
    expect(met.witness.summary.verified).toEqual([[0.2,0.4],[-28,28]]);
    expect(view.bands!.length).toBeGreaterThan(1);
    // Straight pieces: L=(1.2-h)+.22+.35 = 1.77-h.
    // Free length = 1.39..1.40-h; extension .37..38 m; stiffness 120..150 N/m.
    for (const cell of view.bands!) {
      const h = cell.drivers[0]!, m = cell.members[0]!;
      expect(m.lengthM[0]).toBeLessThanOrEqual(1.77 - h[1] + 1e-14);
      expect(m.lengthM[1]).toBeGreaterThanOrEqual(1.77 - h[0] - 1e-14);
      expect(m.tensionN[0]).toBeLessThanOrEqual(44.4 + 1e-12);
      expect(m.tensionN[1]).toBeGreaterThanOrEqual(57 - 1e-12);
      expect(m.slackM[1]).toBe(0);
    }
  });
  test("native two-rail relative spring cord clears its declared box", () => {
    const r = solveRoutedTension(tensionTwoRailFixture());
    expect(r.witness.summary.verified).toEqual([[0.65,0.75],[0.3,0.4]]);
    expect(readRoutedTension(r, r.fixture).status).toBe("ok");
  });
  test("closed-form offset convex roller triangle at span=1.1", () => {
    const initial = tensionBeltFixture(), g = initial.graph;
    const same = { ...initial, graph: { ...g, drivers: [{ ...g.drivers[0]!, range: [1.1,1.1] as const }] } };
    const r = solveRoutedTension(same), m = inspectRoutedTension(r, r.fixture).bands![0]!.members[0]!;
    const exact = 1.1 + Math.hypot(0.7,0.7) + Math.hypot(0.4,0.7) + 2*Math.PI*0.1;
    expect(m.lengthM[0] - 1e-14).toBeLessThanOrEqual(exact);
    expect(m.lengthM[1] + 1e-14).toBeGreaterThanOrEqual(exact);
    expect(m.lengthM[1] - m.lengthM[0]).toBeLessThan(1e-10);
  });
  test("nonconvex order and overlapping discs never pass the declared wrap assumptions", () => {
    const f = tensionBeltFixture(), m = f.members[0]!, route = m.route;
    if (route.kind !== "convex-rollers") throw Error("wrong fixture");
    const clockwise = solveRoutedTension({ ...f, members: [{...m, route: {...route, centers: [...route.centers].reverse()}}] });
    const overlap = solveRoutedTension({ ...f, members: [{...m, route: {...route, radiusM: 0.44}}] });
    for (const r of [clockwise, overlap]) {
      expect(r.witness.summary.verdict).toBe("not_proven");
      expect(r.witness.summary.stop).toMatch(/guard:/);
      expect(readRoutedTension(r, r.fixture).status).toBe("ok");
    }
  });
  test("supports declared slack but never describes it as tensile force", () => {
    const f = tensionTwoRailFixture(), a = f.members[0]!;
    const m = { ...a, freeM: [2,2.1], mode: "declared-slack", slackLimitM: 0.75 } as const;
    const r = solveRoutedTension({ ...f, members: [m] });
    expect(r.witness.summary.verdict).toBe("clear");
    const got = inspectRoutedTension(r, r.fixture).bands![0]!.members[0]!;
    expect(got.slackM[0]).toBeGreaterThan(0);
    expect(got.tensionN).toEqual([0,0]);
    const tooMuch = solveRoutedTension({ ...f, members: [{ ...m, slackLimitM: 0.01 }] });
    expect(tooMuch.witness.summary.failure).toBe("Spring cord: slack limit m");
  });
  test("G4 pair path keeps its braced two-roller formula", () => {
    const f = tensionBeltFixture(), a = f.members[0]!;
    const r = solveRoutedTension({ ...f, members: [{ ...a, freeM: [2.4, 2.41], route: { kind: "open-belt",
      a: { frame: -1, point: [0,0,0] }, b: { frame: 0, point: [0,0,0] }, radiiM: [0.1, 0.12],
      engagedGeometryBandN: [1, 100] } }] });
    expect(r.witness.summary.verdict).toBe("clear");
  });
  test("receiving fixture mismatch is rejected even with a legitimate witness", () => {
    expect(readRoutedTension(met, tensionBlindFixture({ liftMax: 0.35 })).status).toBe("rejected");
    expect(readRoutedTension(met, ROUTED_TENSION_PRESETS.met).status).toBe("ok");
  });
});

// Malicious edits are intentionally made on JSON clones, without a hash barrier.
type Tamper = (q: Record<string, any>) => void;
const mutate: [string, Tamper, RoutedTensionFixture?][] = [
  ["schema", q => { q.witness.schema = "mutiny.spatial/2"; }],
  ["outer model", q => { q.model = "flex/bag"; }],
  ["verdict not recomputed", q => { q.witness.summary.verdict = "clear"; }, ROUTED_TENSION_PRESETS.short],
  ["pretend full prefix", q => { q.witness.summary.prefix++; }],
  ["published verified domain shrunk", q => { q.witness.summary.verified[0][1] -= 0.001; }],
  ["driver box changed only in proof", q => { q.witness.request.graph.drivers[0].range[1] -= 0.001; }],
  ["driver box changed only in declaration", q => { q.fixture.graph.drivers[0].range[1] -= 0.001; }],
  ["point assigned to ground", q => { q.fixture.members[0].route.anchors[0].frame = -1; }],
  ["lift eye displaced", q => { q.fixture.members[0].route.anchors[1].point[2] += 0.02; }],
  ["skip intermediate eye", q => { q.fixture.members[0].route.anchors.splice(1,1); }],
  ["stiffness softened", q => { q.fixture.members[0].stiffnessNPerM[1] -= 1; }],
  ["take-up ratio changed", q => { q.fixture.members[0].takeUp.mPerUnit += 0.04; }],
  ["free material altered", q => { q.fixture.members[0].freeM[0] += 0.1; }],
  ["slack allowed without adding a row", q => { q.fixture.members[0].mode = "declared-slack"; q.fixture.members[0].slackLimitM = 0.1; }],
  ["tension test made inclusive", q => { q.witness.request.graph.hooks.require[3].relation = ">="; }],
  ["relax cap", q => { q.witness.request.graph.hooks.require[4].limit += 1; }],
  ["hide route requirement", q => { q.witness.request.graph.hooks.require.pop(); }],
  ["edited native proof loses right cell", q => { delete q.witness.proof[0].right; }],
  ["delete necessary roller geometry guard", q => { q.witness.request.graph.guards.pop(); }, tensionBeltFixture()],
  ["changed belt radius", q => { q.fixture.members[0].route.radiusM *= 2; }, tensionBeltFixture()],
  ["misreport topology by changing fixture only", q => { q.fixture.members[0].route.centers.reverse(); }, tensionBeltFixture()],
];
test.each(mutate.map(([name, tamper, f]) => [name, tamper, f ?? ROUTED_TENSION_PRESETS.met] as const))(
  "physics or binding rejects %s", (_, tamper, fixture) => {
    const after = copy<Record<string,any>>(solveRoutedTension(fixture));
    tamper(after);
    expect(readRoutedTension(after, fixture).status).toBe("rejected");
  });


it("does not present a valid but unbound receipt as current evidence", () => {
  const r = solveRoutedTension(tensionTwoRailFixture());
  expect(readRoutedTension(r).status).toBe("unbound");
  expect(() => inspectRoutedTension(r, undefined as never)).toThrow(/no expected request/);
  expect(readRoutedTension(r, r.fixture).status).toBe("ok");
  const other = solveRoutedTension(tensionTwoRailFixture(90));
  expect(readRoutedTension(other, r.fixture).status).toBe("rejected");
  expect(readRoutedTension(other, other.fixture).status).toBe("ok");
  expect(readRoutedTension({ ...r, claimedPretensionN: 1e6 }, r.fixture).status).toBe("rejected");
});

it("rejects malformed authored data before JSON cloning or graph compilation", () => {
  const f = tensionTwoRailFixture(), m = f.members[0]!;
  const sparse = [...f.members]; delete sparse[0];
  const malformed = [
    { ...f, members: sparse },
    { ...f, members: [{ ...m, capN: NaN }] },
    { ...f, members: [{ ...m, takeUp: { baseM: Infinity } }] },
    { ...f, graph: { ...f.graph, drivers: [{ id: "invalid", range: [0, NaN] as const }] } },
    { ...f, members: [{ ...m, freeM: [1, 1.01] as const, takeUp: { baseM: 0, driver: 0 } }] },
  ];
  for (const bad of malformed) expect(() => solveRoutedTension(bad)).toThrow();
});


it("rejects extra uncompiled declaration fields instead of silently presenting them as checked", () => {
  const f = tensionTwoRailFixture(), m = f.members[0]!;
  expect(() => solveRoutedTension({ ...f, members: [{ ...m, claimedPretensionN: 1e6 }] } as unknown as RoutedTensionFixture)).toThrow(/unknown route member/);
  expect(() => solveRoutedTension({ ...f, members: [{ ...m, takeUp: { ...m.takeUp, pretensionN: 5 } }] } as unknown as RoutedTensionFixture)).toThrow(/unknown route member/);
  expect(() => solveRoutedTension({ ...f, members: [{ ...m, route: { ...m.route, diameterM: .1 } }] } as unknown as RoutedTensionFixture)).toThrow();
});

it("does not call inherited serialization or own symbol getters while snapshotting", () => {
  const fixture = tensionTwoRailFixture();
  let called = 0;
  const tagged = Object.defineProperty({ ...fixture }, Symbol.toStringTag, { get() { called++; return "Object"; } });
  expect(() => solveRoutedTension(tagged)).toThrow();
  expect(called).toBe(0);
  const custom = Object.setPrototypeOf({ ...fixture }, { toJSON() { called++; return fixture; } });
  expect(() => solveRoutedTension(custom)).toThrow();
  expect(called).toBe(0);
});
