import { executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, runPackLint, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  segmentDistance3dMm, rebarSetRecord, penetrationRecord, RC_CALC, RC_LINT, RC_COMMAND as cmd, RC_COMMANDS, RC_PACK, RC_PACK_READS, RC_READ, buildBbsSchedule, buildStructureSummary,
  buildLocalShapeVertices, concreteStructureRecord, decodeRebarSet, expandRebarSetBars, roundBs8666CutLengthMm,
  summarizeRebarSet, type RebarSetSpec,
} from "../src";

const pack = PackSet.create([RC_PACK]);
const wall = { id: "W", name: "wall", role: "back_wall", minXMm: 0, maxXMm: 5000,
  minYMm: 0, maxYMm: 500, baseZMm: 0, topZMm: 3000 } as const;
const host = { type: cmd.createConcreteStructure, id: "H", levelId: "L1", name: "H", nominalCoverMm: 40, regions: [wall] } satisfies Command;
const joint = { type: cmd.placeConstructionJoint, id: "J", levelId: "L1", hostId: host.id, elevationMm: 800, baseSlabTopZMm: 500 } as const;
const hole = { type: cmd.placePenetration, id: "P", hostId: host.id, levelId: "L1", name: "P", regionId: wall.id,
  shape: "rectangle", throughAxis: "y", widthMm: 350, heightMm: 300, centerZMm: 1200, centerUMm: 1100 } as const;
const zero = { x: 0, y: 0, z: 0 };
const spec = { id: "bars", barMark: "B", levelId: "L1", hostId: "H", regionId: "W",
  shapeCode: "00", layer: "T1", diameterMm: 16, steelGrade: "B500B", barSurface: "TEXTURED",
  count: 3, spacingMm: 130, coverMm: 45, startOffsetMm: 15, dims: { A: 2000 },
  frame: { originMm: { x: 100, y: 400, z: 250 }, uAxis: { ...zero, x: 1 }, vAxis: { ...zero, z: 1 } } } satisfies RebarSetSpec;
const bars = { type: cmd.placeRebarSet, ...spec } as const;

function edit(model: ModelState, c: Command) {
  return withUpgradePolicy(() => true, () => executeCommand(model, c));
}
function apply(model: ModelState, c: Command): ModelState {
  const result = edit(model, c);
  if (!result.ok) throw Error(result.error.message);
  return result.model;
}
function start() { return apply(twoLevels("limits").head, host); }

it.each(RC_COMMANDS.map(c => [c.type, c] as const))("refuses a malformed %s payload even at the pack dispatch boundary", (type, row) => {
  const model = twoLevels("invalid").head;
  expect(row.execute(model, { type, id: 1, unknown: true })).toMatchObject({ ok: false, error: {
    code: "invalid_value", message: expect.stringContaining(type),
  } });
});

it("refuses duplicate identities, bad hosts, and dangling edits without mutating the caller", () => withPackSet(pack, () => {
  const m = apply(apply(apply(start(), joint), hole), bars);
  const old = JSON.stringify(m);
  const id = "unknown";
  const absent: Command[] = [
    { type: cmd.updateConcreteStructure, id, note: "x" }, { type: cmd.updatePenetration, id, widthMm: 300 },
    { type: cmd.moveConstructionJoint, id, deltaZMm: 10 }, { type: cmd.updateRebarSet, id, count: 5 },
    { type: cmd.extendRebarSet, id, count: 6 }, { type: cmd.invertRebarLayout, id },
    { type: cmd.moveRebarBars, id, moves: [{ index: 0, deltaMm: zero }] },
    { type: cmd.addRebarBars, id, bars: [{ id: "extra" }] },
    ...[joint, hole, bars].map(c => ({ ...c, id, hostId: "unknown-host" })),
  ];
  for (const c of absent) expect(edit(m, c)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/not found/) } });
  for (const c of [host, joint, hole, bars]) expect(edit(m, c)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/already exists/) } });
  const elements = { ...m.elements };
  delete elements[host.id];
  const orphaned = { ...m, elements };
  expect(edit(orphaned, { type: cmd.moveConstructionJoint, id: joint.id, deltaZMm: 1 })).toMatchObject({ ok: false });
  expect(edit(orphaned, { type: cmd.updatePenetration, id: hole.id, widthMm: 100 })).toMatchObject({ ok: false });
  expect(JSON.stringify(m)).toBe(old);
}));

it("refuses collapsed regions, incomplete cut dimensions, and mixed-shape tangencies in either order", () => withPackSet(pack, () => {
  const m = start();
  for (const regions of [[wall, wall], [{ ...wall, topZMm: 0 }], [{ ...wall, maxYMm: 0 }]]) {
    expect(edit(m, { ...host, regions, id: "new" })).toMatchObject({ ok: false });
    expect(edit(m, { type: cmd.updateConcreteStructure, id: host.id, regions })).toMatchObject({ ok: false });
  }
  const pipe = { ...hole, id: "other", shape: "circle", centerUMm: 1375, diameterMm: 200, widthMm: undefined, heightMm: undefined } as const;
  for (const invalid of [{ ...pipe, diameterMm: undefined }, { ...hole, widthMm: undefined }, { ...hole, heightMm: undefined },
    { ...pipe, regionId: "missing" }]) expect(edit(m, invalid)).toMatchObject({ ok: false });
  for (const [first, second] of [[hole, pipe], [pipe, hole]] as const) {
    const cut = apply(m, first);
    expect(edit(cut, second)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/touch or intersect/) } });
  }
  const cut = apply(m, hole);
  expect(edit(cut, { type: cmd.updatePenetration, id: hole.id, note: "dimensions unchanged" })).toMatchObject({ ok: true });
  expect(edit(cut, { type: cmd.updatePenetration, id: hole.id, shape: "circle" })).toMatchObject({ ok: false });
}));

it("keeps effective counts and sorted schedule rows after omissions and grade edits", () => withPackSet(pack, () => {
  let m = apply(start(), { ...bars, barOverrides: [{ index: 1, omitted: true }] });
  m = apply(m, { ...bars, id: "a" });
  m = apply(m, { type: cmd.updateRebarSet, id: "a", startOffsetMm: 5, steelGrade: "B500A", barSurface: "PLAIN" });
  expect(decodeRebarSet(m.elements.a)?.spec).toMatchObject({ startOffsetMm: 5, steelGrade: "B500A", barSurface: "PLAIN" });
  expect(buildBbsSchedule(m.elements)).toMatchObject({ totalBarCount: 5, totalLengthM: 10,
    rows: [{ elementId: "a", barCount: 3 }, { elementId: "bars", barCount: 2 }] });
  const read = (id: string, value: unknown) => RC_PACK_READS.find(r => r.id === id)!.run(m, value);
  expect(read(RC_READ.bbsSchedule, null)).toEqual(buildBbsSchedule(m.elements));
  expect(read(RC_READ.structureSummary, null)).toMatchObject({ error: expect.stringMatching(/Provide hostId/) });
  expect(read(RC_READ.structureSummary, { hostId: "   " })).toMatchObject({ error: expect.stringMatching(/Provide hostId/) });
  expect(read(RC_READ.structureSummary, { hostId: "unavailable" })).toMatchObject({ error: expect.stringMatching(/not found/) });
  const flat = concreteStructureRecord({ ...host, concreteGrade: "C30", regions: [{ ...wall, topZMm: 0 }] });
  expect(buildStructureSummary({ H: flat }, "H")).toMatchObject({ netVolumeM3: 0, reinforcementRatioKgPerM3: 0 });
  expect(runPackCalc(pack, { model: m, calc: RC_CALC.lapLengthCheck, inputs: { diameterMm: 16, multiplierD: 40, providedLapMm: 640 } }))
    .toMatchObject({ ok: true, run: { detail: { pass: true } } });
}));

it("refuses to delete an extra bar targeted for a lap", () => withPackSet(pack, () => {
  const m = apply(apply(start(), bars), { type: cmd.addRebarBars, id: bars.id, bars: [{ id: "lap" }], lapWithMark: "M" });
  expect(edit(m, { type: cmd.updateRebarSet, id: bars.id, extraBars: [] })).toMatchObject({ ok: false,
    error: { message: expect.stringMatching(/missing extra bar/) } });
}));

it("uses the documented missing-leg defaults, keeps explicit legs and rounds only positive cuts", () => {
  const end = (code: RebarSetSpec["shapeCode"], dims: RebarSetSpec["dims"]) => buildLocalShapeVertices(code, dims, 16).points.at(-1);
  expect(end("13", { A: 500 })).toEqual({ x: 420, y: 80, z: 0 });
  expect(end("21", { A: 300, B: 500 })).toEqual({ x: 500, y: 300, z: 0 });
  expect(end("25", { A: 500, C: 200 })).toEqual({ x: 950, y: 200, z: 0 });
  for (const code of ["31", "32", "33"] as const) expect(end(code, { A: 500, B: 300 })).toEqual({ x: 200, y: 500, z: 0 });
  expect(end("51", { A: 300, B: 200 })).toMatchObject({ x: 0, y: 120 });
  expect(end("63", { A: 1000 })!.y).toBeCloseTo(Math.sqrt(500000), 9);
  for (const v of [0, -0.01, NaN]) expect(roundBs8666CutLengthMm(v)).toBe(0);
});

it("covers sparse tapers, empty custom paths and default extra bar origins", () => {
  const empty = { ...spec, shapeCode: "99", extraBars: [{ id: "X" }] } as const;
  expect(summarizeRebarSet(empty)).toMatchObject({ barCount: 0, meanCutLengthMm: 0, minCutLengthMm: 0, totalMassKg: 0, cuts: [] });
  const tapered = expandRebarSetBars({ ...spec, shapeCode: "21", dims: { B: 200 }, dimsEnd: { C: 330 } });
  expect(tapered[2]!.path.pointsMm.at(-1)!.z).toBe(580);
  const custom = expandRebarSetBars({ ...spec, shapeCode: "99", dims: { pointsMm: [zero, { ...zero, y: 300 }] },
    dimsEnd: {}, extraBars: [{ id: "X" }], frame: { ...spec.frame, distributionAxis: zero } });
  expect(custom.at(-1)!.path.pointsMm).toEqual([spec.frame.originMm, { ...spec.frame.originMm, z: 550 }]);
});

it("reports the actual closest penetration and catches a small opening between regular samples", () => withPackSet(pack, () => {
  const away = apply(start(), { ...hole, id: "far", centerUMm: 3900 });
  for (const shape of ["circle", "rectangle"] as const) {
    const near = apply(away, { ...hole, id: "near", shape, centerUMm: 140,
      ...(shape === "circle" ? { diameterMm: 20, widthMm: undefined, heightMm: undefined } : { widthMm: 20, heightMm: 20 }) });
    // The 80 mm segment straddles the opening. Its endpoints are both safe.
    // 10 mm opening radius + 8 mm bar radius + 10 mm required clear cover.
    for (const dz of [0, 5, 25, 27, 27.999, 28, 29]) {
      const m = apply(near, { ...bars, count: 1, startOffsetMm: 0, dims: { A: 80 }, coverMm: 10,
        frame: { ...spec.frame, originMm: { x: 100, y: 200, z: 1200 + dz } } });
      const clashes = runPackLint(m, pack).filter(f => f.rule === RC_LINT.penetrationClash);
      if (dz >= 28) expect(clashes).toEqual([]);
      else {
        expect(clashes).toHaveLength(1);
        expect(clashes[0]!.elementIds).toEqual([bars.id, "near"]);
        expect(clashes[0]!.message).toContain(dz >= 18 ? "clears" : "intersects");
      }
    }
  }
}));

it("refuses overlapping volumes, including a partial overlap under a sloped roof, but accepts face contact", () => withPackSet(pack, () => {
  const base = { ...wall, topSlope: { axis: "x", startZMm: 1000, endZMm: 2000 } } as const;
  const upper = { ...wall, id: "higher", maxXMm: 2500, baseZMm: 1500 };
  const clean = apply(twoLevels("stacked").head, { ...host, regions: [base, upper] });
  for (const regions of [[upper, base], [base, upper]]) {
    const bad = regions.map(r => r.id === "higher" ? { ...r, maxXMm: 2510 } : r);
    expect(edit(clean, { type: cmd.updateConcreteStructure, id: host.id, regions: bad })).toMatchObject({ ok: false,
      error: { message: expect.stringMatching(/overlap/) } });
  }
  expect(edit(clean, { ...host, id: "new", regions: [wall, { ...wall, id: "copy" }] })).toMatchObject({ ok: false });
}));

it("refuses unknown bar regions, zero or collinear axes and the removal of a named host region", () => withPackSet(pack, () => {
  const m = start();
  for (const frame of [{ ...spec.frame, uAxis: zero }, { ...spec.frame, vAxis: spec.frame.uAxis }, { ...spec.frame, distributionAxis: zero }]) {
    expect(edit(m, { ...bars, frame })).toMatchObject({ ok: false });
  }
  expect(edit(m, { ...bars, regionId: "absent" })).toMatchObject({ ok: false });
  expect(edit(m, { ...bars, hostId: undefined })).toMatchObject({ ok: false });
  expect(edit(apply(m, bars), { type: cmd.updateConcreteStructure, id: host.id, regions: [{ ...wall, id: "new" }] })).toMatchObject({ ok: false });
}));

it("measures disjoint, reversed and zero-length bar segments symmetrically", () => {
  const end = { ...zero, x: 10 };
  for (const x of [-5, 5, 15]) for (const side of [-1, 1]) {
    const near = { ...zero, x, y: side }, far = { ...near, y: side * 4 };
    for (const [a, b] of [[near, far], [far, near], [near, near]] as const) {
      const expected = Math.hypot(x - Math.max(0, Math.min(10, x)), 1);
      expect(segmentDistance3dMm(zero, end, a, b).distMm).toBeCloseTo(expected, 9);
      expect(segmentDistance3dMm(b, a, end, zero).distMm).toBeCloseTo(expected, 9);
    }
  }
  expect(segmentDistance3dMm(zero, zero, end, end)).toEqual({ distMm: 10, midMm: { ...zero, x: 5 } });
});

it("refuses a positive opening too small to triangulate without corrupting the concrete mesh", () => withPackSet(pack, () => {
  const model = start();
  expect(edit(model, { ...hole, widthMm: 1e-14 })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/cut/) } });
  expect(model.elements.P).toBeUndefined();
}));

it("keeps dangling or damaged bars and openings out of geometry checks and flags missing lap partners", () => withPackSet(pack, () => {
  const base = start();
  const bar = rebarSetRecord({ ...spec, lapWithMark: "missing" });
  const lint = (...records: (typeof bar)[]) => runPackLint({ ...base, elements: {
    ...base.elements, ...Object.fromEntries(records.map(row => [row.id, row])),
  } }, pack);
  const missing = penetrationRecord({ ...hole, regionId: "gone" });
  expect(lint(bar, missing).some(f => f.rule === RC_LINT.lapLength)).toBe(true);
  for (const row of [
    rebarSetRecord({ ...spec, hostId: "absent", count: 1 }),
    rebarSetRecord({ ...spec, count: 0 }),
    { ...bar, rcRebar: {} } as unknown as typeof bar,
  ]) expect(lint(row)).toEqual([]);
}));

it("does not grant lap credit for arc chords or sub-millimetre tails at the seam of imported bars", () => withPackSet(pack, () => {
  const base = start();
  const ring = Array.from({ length: 5 }, (_, i) => ({
    x: 1000 + 100 * Math.cos(i * Math.PI / 8), y: 200, z: 700 + 100 * Math.sin(i * Math.PI / 8),
  }));
  const target = rebarSetRecord({ ...spec, barMark: "target", id: "target", count: 1 });
  for (const closed of [true, false]) {
    const bar = rebarSetRecord({ ...spec, count: 1, lapWithMark: "target" }, "L1", 1, [{
      pointsMm: [...ring, { ...ring[4]!, x: 999.5 }], radiusMm: 8, closed, arcs: [{ start: 0, end: 4, sweepRad: Math.PI / 2 }],
    }]);
    const findings = runPackLint({ ...base, elements: { ...base.elements, [bar.id]: bar, [target.id]: target } }, pack);
    expect(findings.some(f => f.rule === RC_LINT.lapLength)).toBe(true);
  }
}));

it("rejects a partial record that has a mark and diameter but no usable bar frame", () => {
  const bar = rebarSetRecord(spec);
  expect(decodeRebarSet({ ...bar, rcRebar: { ...spec, frame: undefined } })).toBeNull();
  expect(decodeRebarSet({ ...bar, rcRebar: { ...spec, diameterMm: Infinity } })).toBeNull();
});
