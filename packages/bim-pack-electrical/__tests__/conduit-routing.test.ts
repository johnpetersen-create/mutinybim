/**
 * @jest-environment node
 *
 * Conduit routing: the kernel routes `domain: "conduit"` runs, and the
 * Electrical add-on makes their bends at the NEC Chapter 9 Table 2 radius
 * for the trade size, refuses sizes a type isn't listed in, refuses a
 * branch (conduit ends at a box) and a run bending more than 360° between
 * pull points.
 *
 * Worked example (needs licensed review): a 3/4" EMT run 20 ft east, then
 * 10 ft north. The 90° bend's radius is 5 in. (Table 2, other bends), so it
 * reaches tan(45°) x 5 in. = 5 in. into each leg.
 */
import { DEFAULT_SETTINGS, drawnWidth, executeCommand, fittingBody, len3, segmentRings, sizeWidth, tradeSizeEnvelope, legalRunAngles, planCommit, withUpgradePolicy, type Command, type ModelState, type RunFitting, type RunSegment, type RunSize } from "@permitzip/bim-kernel";
import { exportGlb } from "@permitzip/bim-kernel/formats";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import { conduitBendRadiusMm, conduitOutsideDiameterMm, conduitSizeIssue } from "@permitzip/bim-pack-electrical";

const FT = 304.8;
const IN = 25.4;
const ALL = PackSet.create(FIRST_PARTY_ADDONS);
const EMT34: RunSize = { shape: "conduit", tradeSizeMm: 0.75 * IN, conduitType: "emt" };
const PVC4: RunSize = { shape: "conduit", tradeSizeMm: 4 * IN, conduitType: "pvc" };
const POWER = { id: "sys-pw", kind: "power" as const, name: "Power" };

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  const d = withPackSet(ALL, () =>
    withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: `cdt-${++seq}`, baseRevision: model.revision, actor: { id: "eng", name: "Eng", kind: "human" }, command }, () => "2026-12-07T00:00:00.000Z")),
  );
  if (!d.ok) throw new Error(d.error.message);
  return d.model;
}

function refusal(model: ModelState, command: Command): string {
  const r = withPackSet(ALL, () => executeCommand(model, command));
  if (r.ok) throw new Error("expected a refusal");
  return r.error.message;
}

function site(): ModelState {
  const m: ModelState = { modelId: "cdt", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
}

const run = (over: Partial<Extract<Command, { type: "route_run" }>> = {}): Command => ({
  type: "route_run", idPrefix: "c1", levelId: "lvl-1", domain: "conduit", size: EMT34, system: POWER, elevationMm: 9 * FT,
  points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 10 * FT }], ...over,
});

describe("conduit routing", () => {
  it("routes EMT with a bend at the Table 2 radius for its trade size", () => {
    const m = commit(site(), run());
    const segs = Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    const bends = Object.values(m.elements).filter((e): e is RunFitting => e.kind === "run_fitting");
    expect(segs).toHaveLength(2);
    expect(segs.every((s) => s.domain === "conduit" && s.size.shape === "conduit")).toBe(true);
    expect(bends).toHaveLength(1);
    expect(bends[0]).toMatchObject({ fittingType: "elbow", family: "conduit.bend", angleDeg: 90 });
    // 5 in. radius over a 3/4 in. trade size.
    expect(bends[0]?.params?.["r_over_w"]).toBeCloseTo(5 / 0.75, 3);
    expect(conduitBendRadiusMm(0.75 * IN, "other")).toBeCloseTo(5 * IN, 6);
    expect(conduitBendRadiusMm(1 * IN, "one_shot")).toBeCloseTo(5.75 * IN, 6);
  });

  it("bends any angle up to 90° and heads any way in plan", () => {
    const legal = withPackSet(ALL, () => legalRunAngles({ domain: "conduit" }));
    expect(legal).toMatchObject({ allowsAnyAngle: true, maxTurnDeg: 90 });
    const m = commit(site(), run({ points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 30 * FT, y: 10 * FT * Math.tan(Math.PI / 6) }] }));
    const bend = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting");
    expect(bend?.angleDeg).toBeCloseTo(30, 1);
    expect(refusal(site(), run({ points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }] }))).toMatch(/turns at most 90°/);
  });

  it("refuses a trade size the type isn't listed in", () => {
    expect(conduitSizeIssue({ shape: "conduit", tradeSizeMm: 6 * IN, conduitType: "emt" })).toMatch(/EMT is listed from 1\/2" to 4" \(NEC 358\.20\), not 6"/);
    expect(refusal(site(), run({ size: { shape: "conduit", tradeSizeMm: 6 * IN, conduitType: "emt" }, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }] }))).toMatch(/EMT is listed from/);
    expect(refusal(site(), run({ size: { shape: "conduit", tradeSizeMm: 0.6 * IN, conduitType: "rmc" }, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }] }))).toMatch(/isn't a conduit trade size/);
  });

  it("refuses a run bending more than 360° between pull points", () => {
    const pts = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 5], [10, 5]].map(([x, y]) => ({ x: (x ?? 0) * FT, y: (y ?? 0) * FT }));
    expect(refusal(site(), run({ points: pts.concat([{ x: 10 * FT, y: 15 * FT }]) }))).toMatch(/turns 450° in all, more than 360°.*pull box/);
    expect(() => commit(site(), run({ points: pts }))).not.toThrow();
  });

  it("counts the connected bends across a continuation, with or without a turn at the join (#1162)", () => {
    const points = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 5], [10, 5]].map(([x = 0, y = 0]) => ({ x: x * FT, y: y * FT }));
    const m = commit(site(), run({ points }));
    const from = { kind: "run_end", elementId: "c1-s5", port: "end" } as const;
    const extend = (extra: typeof points) => run({ idPrefix: "c2", from, turnAtStart: true, points: extra });
    const straight = { x: 12 * FT, y: 5 * FT };
    for (const extra of [[{ x: 10 * FT, y: 15 * FT }], [straight, { x: 12 * FT, y: 15 * FT }]]) {
      const result = withPackSet(ALL, () => executeCommand(m, extend(extra)));
      expect(result).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/450°.*360°.*pull box/), elementIds: ["c1-s5"] },
      });
    }
    // Failed edits never occupy the port. Another straight leg is still exactly at the limit.
    const after = commit(m, extend([straight]));
    expect(after.elements["c1-s5"]).toMatchObject({ links: { end: { elementId: "c2-s1" } } });
    // A disconnected run on the same system has its own limit.
    expect(() => commit(after, run({ idPrefix: "c3", points: points.map((p) => ({ ...p, x: p.x + 40 * FT })) }))).not.toThrow();
  });

  it("counts a shallow continuation just as it counts the same turn drawn at once", () => {
    const points = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 5], [10, 5]].map(([x = 0, y = 0]) => ({ x: x * FT, y: y * FT }));
    const tip = { x: 18 * FT, y: 5.28 * FT };
    expect(refusal(site(), run({ points: [...points, tip] }))).toMatch(/362°.*360°/);
    const m = commit(site(), run({ points }));
    const continuation = { idPrefix: "shallow", from: { kind: "run_end", elementId: "c1-s5", port: "end" } as const, points: [tip] };
    expect(refusal(m, run({ ...continuation, turnAtStart: true }))).toMatch(/362°.*360°/);
    expect(refusal(m, run(continuation))).toMatch(/straight/);
    const separate = commit(m, run({ idPrefix: "loose", points: [points[5]!, tip] }));
    expect(refusal(separate, {
      type: "connect_runs", a: { elementId: "c1-s5", port: "end" }, b: { elementId: "loose-s1", port: "start" },
    })).toMatch(/elbow/);
  });

  it("applies the half-degree tolerance once across successive straight joins", () => {
    const point = (x: number, y: number) => ({ x: x * FT, y: y * FT });
    const points = [point(0, 0), point(20, 0), point(20, 20), point(0, 20), point(0, 5), point(10, 5)];
    const rise = (degrees: number) => 8 * Math.tan(degrees * Math.PI / 180);
    const first = point(18, 5 + rise(0.4));
    const last = point(26, 5 + rise(0.4) + rise(0.8));
    const limit = /360\.8°.*360°.*pull box/;
    expect(refusal(site(), run({ points: [...points, first, last] }))).toMatch(limit);

    const m = commit(site(), run({ points }));
    const extend = (idPrefix: string, elementId: string, tip: typeof first) => run({
      idPrefix, from: { kind: "run_end", elementId, port: "end" }, turnAtStart: true, points: [tip],
    });
    const partial = commit(m, extend("c2", "c1-s5", first));
    expect(refusal(partial, extend("c3", "c2-s1", last))).toMatch(limit);
    // Reversing the second piece connects its end to the first piece's end.
    const reversed = commit(partial, run({ idPrefix: "loose", points: [last, first] }));
    expect(refusal(reversed, {
      type: "connect_runs", a: { elementId: "loose-s1", port: "end" }, b: { elementId: "c2-s1", port: "end" },
    })).toMatch(limit);
    const open = commit(m, { type: "disconnect_run", elementId: "c1-s5", port: "start" });
    const fromBend = commit(open, run({
      idPrefix: "bend", from: { kind: "run_end", elementId: "c1-f4", port: "b" }, points: [{ x: 8 * FT, y: first.y }],
    }));
    expect(refusal(fromBend, extend("next", "bend-s1", { x: 16 * FT, y: last.y }))).toMatch(limit);
    const edge = point(26, 5 + rise(0.4) + rise(0.5));
    expect(() => commit(partial, extend("c3", "c2-s1", edge))).not.toThrow();
  });

  it("lets a saved over-limit run be split for repair, but rejects rejoining it", () => {
    const point = (x: number, y: number) => ({ x: x * FT, y: y * FT });
    const left = commit(site(), run({ points: [point(0, 0), point(10, 0), point(10, 10), point(20, 10)] }));
    const m = commit(left, run({
      idPrefix: "c2", points: [point(20, 10), point(40, 10), point(40, 20), point(50, 20), point(50, 30)],
    }));
    // A saved straight link between paths with 180 and 270 degrees of turns.
    const a = m.elements["c1-s3"];
    const b = m.elements["c2-s1"];
    if (a?.kind !== "run_segment" || b?.kind !== "run_segment") throw new Error("Expected two runs");
    const older = { ...m, elements: {
      ...m.elements,
      [a.id]: { ...a, links: { ...a.links, end: { elementId: b.id, port: "start" } } },
      [b.id]: { ...b, links: { ...b.links, start: { elementId: a.id, port: "end" } } },
    } };
    // Detaching the first leg by itself leaves all five elbows on the other side.
    const loose = commit(older, { type: "disconnect_run", elementId: "c1-s1", port: "end" });
    expect((loose.elements["c1-s1"] as RunSegment).links.end).toBeUndefined();
    const split = commit(loose, { type: "disconnect_run", elementId: a.id, port: "end" });
    expect(refusal(split, { type: "connect_runs", a: { elementId: a.id, port: "end" }, b: { elementId: b.id, port: "start" } })).toMatch(/450°.*360°/);
  });

  it("resolves older default bends but refuses to guess an unknown family on the path", () => {
    const m = commit(site(), run());
    const bend = m.elements["c1-f1"];
    if (bend?.kind !== "run_fitting") throw new Error("Expected the first bend");
    const { family: _family, ...legacy } = bend;
    const continuation = run({
      idPrefix: "next", from: { kind: "run_end", elementId: "c1-s2", port: "end" },
      points: [{ x: 20 * FT, y: 20 * FT }],
    });
    expect(() => commit({ ...m, elements: { ...m.elements, [bend.id]: legacy } }, continuation)).not.toThrow();
    const unknown = { ...m, elements: { ...m.elements, [bend.id]: { ...bend, family: "missing.bend" } } };
    expect(refusal(unknown, continuation)).toMatch(/Cannot check the total turn/);
  });

  it("checks both sides when a straight run joins two previously separate paths", () => {
    const point = (x: number, y: number) => ({ x: x * FT, y: y * FT });
    const a = commit(site(), run({ points: [point(0, 0), point(10, 0), point(10, 10), point(20, 10)] }));
    const separate = (last: boolean) => commit(a, run({
      idPrefix: "c2",
      points: [point(30, 10), point(40, 10), point(40, 20), point(50, 20), ...(last ? [point(50, 30)] : [])],
    }));
    const bridge = run({
      idPrefix: "join", points: [],
      from: { kind: "run_end", elementId: "c1-s3", port: "end" },
      to: { kind: "run_end", elementId: "c2-s1", port: "start" },
    });
    expect(() => commit(separate(false), bridge)).not.toThrow();
    expect(refusal(separate(true), bridge)).toMatch(/450°.*360°.*pull box/);
  });

  it("refuses a branch: conduit ends at a box", () => {
    const m = commit(site(), run());
    expect(refusal(m, { type: "route_run", idPrefix: "c2", levelId: "lvl-1", domain: "conduit", size: EMT34, system: POWER, from: { kind: "run_branch", segmentId: "c1-s1" }, points: [{ x: 5 * FT, y: 0 }, { x: 5 * FT, y: -10 * FT }] })).toMatch(/Conduit doesn't branch.*End the run at a box/);
  });

  it("routes below grade, rising into the building at a 90° bend", () => {
    const m = commit(site(), run({ idPrefix: "db", size: PVC4, elevationMm: -3 * FT, points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0, elevationMm: 1 * FT }] }));
    const segs = Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    expect(segs.map((s) => [s.start.z, s.end.z])).toEqual([[-3 * FT, -3 * FT], [-3 * FT, 1 * FT]].map(([a, b]) => [expect.closeTo(a ?? 0, 3), expect.closeTo(b ?? 0, 3)]));
    expect(conduitOutsideDiameterMm(PVC4)).toBeCloseTo(4.5 * IN, 3);
  });

  it.each([
    { size: EMT34, od: 23.419, radius: 5 * IN },
    { size: PVC4, od: 114.3, radius: 24 * IN },
  ])("draws the $od mm outside diameter through the bend without changing its radius or port size", ({ size, od, radius }) => {
    const model = commit(site(), run({ size, capEnd: true }));
    const seg = model.elements["c1-s1"];
    const bend = model.elements["c1-f1"];
    const cap = Object.values(model.elements).find((el): el is RunFitting => el.kind === "run_fitting" && el.fittingType === "cap");
    if (seg?.kind !== "run_segment" || bend?.kind !== "run_fitting" || !cap) throw new Error("Missing run, bend or cap");
    withPackSet(ALL, () => {
      expect(drawnWidth(size)).toBeCloseTo(od, 4);
      const body = fittingBody(model.elements, bend);
      expect(body.radiusMm).toBeCloseTo(radius, 1);
      expect(body.faces.a?.size).toEqual(size);
      expect(sizeWidth(size)).toBeCloseTo(size.tradeSizeMm);
      const rings = body.tubes[0]?.rings ?? [];
      expect(rings.length).toBeGreaterThan(2);
      for (const r of [segmentRings(model.elements, seg).end, ...rings]) {
        expect(2 * len3(r.a)).toBeCloseTo(od, 4);
        expect(2 * len3(r.b)).toBeCloseTo(od, 4);
      }
      const sleeve = fittingBody(model.elements, cap).tubes[0]?.rings[0];
      if (!sleeve) throw new Error("Missing cap sleeve");
      expect(2 * len3(sleeve.a)).toBeCloseTo(1.02 * od, 4);

      // The exported straight stops at the tangent, leaving the bend to fill the corner.
      const straight = exportGlb(model).scene.nodes.find((node) => node.id === seg.id);
      if (!straight) throw new Error("Missing straight in GLB");
      const y = straight.positions.filter((_, i) => i % 3 === 1);
      expect(Math.max(...y) - Math.min(...y)).toBeCloseTo(od, 3);
      expect(Math.max(...straight.positions.filter((_, i) => i % 3 === 0))).toBeCloseTo(20 * FT - radius, 1);
    });
  });

  it("distinguishes a product, a clearance bound and unknown outside diameters", () => {
    withPackSet(ALL, () => {
      const size = { shape: "conduit", tradeSizeMm: 0.75 * IN } as const;
      expect(tradeSizeEnvelope({ ...size, conduitType: "rmc" })).toEqual({ diameterMm: 26.67, basis: "standard" });
      expect(tradeSizeEnvelope({ ...size, conduitType: "imc" })).toEqual({ diameterMm: 26.67, basis: "upper_bound" });
      for (const conduitType of ["fmc", "ser", "seu"] as const) {
        const unknown = { ...size, conduitType };
        expect(tradeSizeEnvelope(unknown)).toBeNull();
        expect(drawnWidth(unknown)).toBe(unknown.tradeSizeMm);
      }
      expect(tradeSizeEnvelope({ ...size, conduitType: "imc", tradeSizeMm: 6 * IN })).toBeNull();
    });
  });

  it("caps a spare conduit's end", () => {
    const m = commit(site(), run({ capEnd: true }));
    expect(Object.values(m.elements).some((e) => e.kind === "run_fitting" && e.family === "conduit.cap")).toBe(true);
  });
});
