/** @jest-environment node */
import { recoverLayout, writeLayout } from "../src/rebar-layout";
import {
  executeCommand,
  type Command,
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  type Level,
  type ModelState,
} from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "@permitzip/bim-ifc";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import {
  rc, RC_PACK_READS, type RcScriptContext,
  decodeRebarSet,
  RC_COMMAND,
  RC_PACK,
  REBAR_SHAPE_CODES,
  buildBbsSchedule,
  rebarSetRecord,
  summarizeRebarSet,
  type RebarSetSpec,
} from "../src";

const level: Level = { id: asElementId("lv"), kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 };
const base: ModelState = {
  modelId: "rc-layout",
  revision: asRevision(0),
  elements: { lv: level },
  connections: [],
  settings: DEFAULT_SETTINGS,
};
const packs = PackSet.create([RC_PACK]);
const project = { id: "rc", name: "RC" };
const origin = { x: 0, y: 0, z: 0 };
const spec: RebarSetSpec = {
  id: "bar",
  levelId: "lv",
  barMark: "M1",
  shapeCode: "51",
  diameterMm: 12,
  steelGrade: "B500B",
  barSurface: "TEXTURED",
  layer: "T2",
  coverMm: 40,
  count: 3,
  spacingMm: 180,
  dims: { A: 1800, B: 1200, C: 500, D: 400, E: 300, angleDeg: 62 },
  frame: {
    originMm: { x: 70, y: 80, z: 100 },
    uAxis: { ...origin, z: 1 },
    vAxis: { ...origin, x: 1 },
    distributionAxis: { ...origin, y: 1 },
  },
};
function read(text: string): ModelState {
  const { records } = importIfc(text, {
    model: base,
    sourceId: "m",
    label: "RC",
    referenceId: "link",
    sourceKey: "m",
    disciplines: ["structure"],
  });
  return { ...base, elements: { lv: level, ...Object.fromEntries(records.map((r) => [r.id, r])) } };
}
const write = (model: ModelState) => exportIfc({ model, project, timeStamp: "2026-12-01T00:00:00Z" }).text;

it.each(REBAR_SHAPE_CODES)("retains one uniform cut for three translated bars through two cycles of shape %s", (shapeCode) =>
  withPackSet(packs, () => {
    const custom = shapeCode === "99";
    const bar = rebarSetRecord({
      ...spec,
      shapeCode,
      diameterMm: custom ? 16 : 12,
      inverted: shapeCode !== "51" && !custom,
      dims: custom
        ? { closed: true, pointsMm: [origin, { ...origin, x: 1200 }, { x: 1200, y: 600, z: 30 }, { x: 0, y: 600, z: 30 }] }
        : spec.dims,
    });
    let model: ModelState = { ...base, elements: { lv: level, bar } };
    const expected = buildBbsSchedule(model.elements).rows[0]!;
    for (let cycle = 0; cycle < 2; cycle++) {
      model = read(write(model));
      const recovered = Object.values(model.elements).map(decodeRebarSet).find(Boolean)!;
      expect(recovered.spec.frame).toEqual(spec.frame);
      expect(recovered.importedPaths).toBeUndefined();
      const row = buildBbsSchedule(model.elements).rows[0]!;
      expect(row).toMatchObject({
        shapeCode,
        inverted: expected.inverted,
        bs8666CutLengthMm: expected.bs8666CutLengthMm,
        barCount: 3,
      });
      expect(row.cuts).toHaveLength(1);
      expect(row.cuts[0]!.lengthMm).toBeCloseTo(expected.cuts[0]!.lengthMm, 3);
    }
  }),
);

it("keeps a genuine step and lengths across a rounding boundary separate regardless of order", () => {
  const disk = (x: number) => ({ pointsMm: [origin, { ...origin, x }], radiusMm: 6 });
  const a = disk(1000),
    b = disk(1000 + 1.5e-12),
    c = disk(1000.000001);
  for (const paths of [
    [a, b, c],
    [c, b, a],
  ]) {
    const result = summarizeRebarSet(spec, paths);
    expect(result.uniformCutLengthMm).toBeNull();
    expect(result.cuts).toHaveLength(3);
    expect(result.cuts.map((r) => r.bs8666CutLengthMm).sort()).toEqual([1000, 1025, 1025]);
  }
});

it("withholds sets with a non-boolean inversion flag", () =>
  withPackSet(packs, () => {
    const text = write({ ...base, elements: { lv: level, bar: rebarSetRecord(spec) } });
    const bad = text.replace(/'rc.inverted',\$,IFCBOOLEAN\(\.F\.\)/, "'rc.inverted',$,IFCTEXT('yes')");
    expect(bad).not.toEqual(text);
    expect(buildBbsSchedule(read(bad).elements).rows).toHaveLength(0);
  }));

it("retains stepped suffixes, omissions, layer overrides and extra bars through a rename and two saves", () =>
  withPackSet(packs, () => {
    const bar = rebarSetRecord({
      ...spec,
      shapeCode: "00",
      dims: { A: 1200 },
      dimsEnd: { A: 2400 },
      count: 4,
      barOverrides: [
        { index: 1, layer: "B1" },
        { index: 2, omitted: true },
      ],
      extraBars: [{ id: "extra", layer: "NF1", offsetMm: { x: 50, y: 0, z: 100 } }],
    });
    const text = write({ ...base, elements: { lv: level, bar } });
    const model = read(text);
    const row = buildBbsSchedule(model.elements).rows[0]!;
    expect(row.cuts.map((c) => [c.label, c.layer, c.lengthMm])).toEqual([
      ["M1a", "T2", 1200],
      ["M1b", "B1", 1600],
      ["M1d", "T2", 2400],
      ["M1", "NF1", 1200],
    ]);
    const renamed = executeCommand(model, {
      type: RC_COMMAND.updateRebarSet,
      id: row.elementId,
      barMark: "M2",
      layer: "B2",
    } as unknown as Command);
    if (!renamed.ok) throw Error(renamed.error.message);
    expect(buildBbsSchedule(read(write(renamed.model)).elements).rows[0]!.cuts.map((c) => [c.label, c.layer])).toEqual([
      ["M2a", "B2"],
      ["M2b", "B1"],
      ["M2d", "B2"],
      ["M2", "NF1"],
    ]);
    for (const corrupt of [
      "123",
      "'bad'",
      "'[]'",
      "'[[1]]'",
      '\'[["a",null,1200],["b",null,1601],["d",null,2400],["",null,1200]]\'',
    ]) {
      const value = corrupt === "123" ? "IFCREAL(123.)" : "IFCTEXT(" + corrupt + ")";
      const altered = text.replace(/'rc.cut_layout_v1',\$,IFC\w+\('[^']*'\)/, "'rc.cut_layout_v1',$," + value);
      expect(altered).not.toEqual(text);
      expect(buildBbsSchedule(read(altered).elements).rows).toHaveLength(0);
    }
  }));

function editingFixture(native = false) {
  const bar = rebarSetRecord({ ...spec, shapeCode: "00", dims: { A: 1200 }, dimsEnd: { A: 1800 },
    barOverrides: [{ index: 1, layer: "B1" }] });
  const text = write({ ...base, elements: { lv: level, bar } });
  let model = read(native ? text : text.replace("rc.layout_v1", "legacy"));
  const id = buildBbsSchedule(model.elements).rows[0]!.elementId;
  const ctx: RcScriptContext = {
    model: { levels: () => [level] },
    edit(command) {
      const result = executeCommand(model, command);
      if (!result.ok) throw Error(result.error.message);
      model = result.model;
    },
    read: (key, args) => RC_PACK_READS.find(r => r.id === key)!.run(model, args),
    calc: () => { throw Error("unexpected calc"); },
  };
  return { ctx, id, head: () => model };
}

it("edits a recovered distribution through BIMScript and keeps it editable on the next save", () =>
  withPackSet(packs, () => {
    const { ctx, id, head } = editingFixture(true);
    expect(rc.rebarGeometry(ctx, id)).toMatchObject({ mode: "parametric", spec: { count: 3 } });
    expect(() => rc.updateRebarSet(ctx, id, { pathEdits: [{ index: 0, points: [origin, { ...origin, x: 1 }] }] })).toThrow(/native/);
    rc.updateRebarSet(ctx, id, { spacing: 220, dims: { A: 900 }, diameter: 20 });
    rc.extendRebarSet(ctx, id, { count: 5 });
    rc.moveRebarBars(ctx, id, [{ index: 3, delta: { ...origin, x: 40 } }]);
    const saved = read(write(head()));
    const record = Object.values(saved.elements).map(decodeRebarSet).find(Boolean)!;
    expect(record.importedPaths).toBeUndefined();
    expect(record.spec).toMatchObject({ count: 5, spacingMm: 220, diameterMm: 20, dims: { A: 900 },
      barOverrides: [{ index: 1, layer: "B1" }, { index: 3, deltaMm: { ...origin, x: 40 } }] });
    expect(buildBbsSchedule(saved.elements).rows[0]!.cuts.map(c => c.lengthMm)).toEqual([900, 1125, 1350, 1575, 1800]);
  }));

it("moves independent IFC bars cumulatively, edits one path and resizes all cuts across two saves", () =>
  withPackSet(packs, () => {
    const { ctx, id, head } = editingFixture();
    const before = head();
    const original = decodeRebarSet(before.elements[id])!.importedPaths!;
    expect(rc.rebarGeometry(ctx, id, 1)).toMatchObject({ mode: "paths", layer: "B1", path: original[1] });
    expect(rc.rebarGeometry(ctx, id)).toMatchObject({ layer: "T2" });
    for (const [key, index] of [["missing", 0], [id, -1], [id, 3]] as const) {
      expect(rc.rebarGeometry(ctx, key, index)).toHaveProperty("error");
    }
    rc.moveRebarBars(ctx, id, [
      { index: 1, delta: { ...origin, x: 15 }, layerOverride: "NF1" },
      { index: 1, delta: { ...origin, x: 45 } },
      { index: 2, delta: { ...origin, y: 10 } },
    ]);
    const moved = decodeRebarSet(head().elements[id])!.importedPaths!;
    expect(moved[0]).toEqual(original[0]);
    expect(moved[1]!.pointsMm).toEqual(original[1]!.pointsMm.map(p => ({ ...p, x: p.x + 60 })));
    expect(moved[2]!.pointsMm).toEqual(original[2]!.pointsMm.map(p => ({ ...p, y: p.y + 10 })));
    expect(rc.rebarGeometry(ctx, id, 1)).toMatchObject({ layer: "NF1" });
    const points = [origin, { ...origin, x: 800 }, { ...origin, x: 800, z: 400 }];
    rc.updateRebarSet(ctx, id, { pathEdits: [{ index: 0, points, closed: true, filletRadius: 60 }] });
    expect(rc.rebarGeometry(ctx, id)).toMatchObject({ path: { closed: true, filletRadiusMm: 60 } });
    rc.updateRebarSet(ctx, id, { pathEdits: [{ index: 0, points: points.slice(0, 2) }] });
    rc.updateRebarSet(ctx, id, { diameter: 20 });
    const edited = head().elements[id]!;
    expect(edited).toMatchObject({ provenance: Reflect.get(before.elements[id]!, "provenance"), partition: before.elements[id]!.partition });
    expect(edited.version).toBe(before.elements[id]!.version + 4);
    expect(decodeRebarSet(before.elements[id])!.importedPaths![1]!.pointsMm[0]!.x).toBe(70);
    for (const model of [head(), read(write(read(write(head()))))]) {
      const row = buildBbsSchedule(model.elements).rows[0]!;
      expect(row).toMatchObject({ barCount: 3, diameterMm: 20, shapeCode: "99", totalLengthM: 4.1 });
      expect(row.cuts.map(c => [c.label, c.layer, c.lengthMm])).toEqual([["M1a","T2",800],["M1b","NF1",1500],["M1c","T2",1800]]);
      const paths = decodeRebarSet(model.elements[row.elementId])!.importedPaths!;
      expect(paths.map(p => p.radiusMm)).toEqual([10,10,10]);
      expect(paths.map(p => p.pointsMm)).toEqual([points.slice(0, 2), moved[1]!.pointsMm, moved[2]!.pointsMm]);
    }
  }));

it("rejects malformed, ambiguous or partial path edits atomically", () => withPackSet(packs, () => {
  const { ctx, id, head } = editingFixture();
  const before = JSON.stringify(head());
  const points = [origin, { ...origin, x: 100 }];
  const valid = { index: 0, points };
  for (const bad of [valid, { index: 3, points }, { index: 1, points: [origin, origin] },
    { index: 1, points, closed: true }, { index: 1, points, arcs: [{ start: 0, end: 3, sweepRad: 1 }] },
    { index: 1, points: [origin, { ...origin, z: Infinity }] }]) {
    expect(() => rc.updateRebarSet(ctx, id, { pathEdits: [valid, bad] })).toThrow();
  }
  expect(() => rc.updateRebarSet(ctx, id, { count: 2, pathEdits: [valid] })).toThrow(/distribution/);
  expect(JSON.stringify(head())).toEqual(before);
}));

it("ignores malformed and stale layouts, including a moved last bar of identical length", () => withPackSet(packs, () => {
  const text = write({ ...base, elements: { lv: level, bar: rebarSetRecord(spec) } });
  for (const raw of ["{", JSON.stringify({ ...spec, hostId: "forged" }),
    writeLayout({ ...spec, dims: { ...spec.dims, A: 1900 } }),
    writeLayout({ ...spec, barOverrides: [{ index: 2, deltaMm: { ...origin, y: 1 } }] })]) {
    const altered = text.replace(/'rc.layout_v1',\$,IFC\w+\('[^']*'\)/, "'rc.layout_v1',$,IFCTEXT('" + raw + "')");
    expect(altered).not.toEqual(text);
    const record = Object.values(read(altered).elements).map(decodeRebarSet).find(Boolean)!;
    expect(record.importedPaths).toHaveLength(3);
    expect(record.spec.hostId).toBeUndefined();
  }
}));

it("distinguishes identical-length bends with opposite bulges and displaced exits", () => {
  const shape: RebarSetSpec = { ...spec, count: 1, shapeCode: "11", bendRadiusMm: 94, dims: { A: 200, B: 200 },
    frame: { originMm: origin, uAxis: { ...origin, x: 1 }, vAxis: { ...origin, y: 1 } } };
  const arc = [0,1,2,3].map(i => ({ x: 100 + 100 * Math.sin(i * Math.PI / 6), y: 100 - 100 * Math.cos(i * Math.PI / 6), z: 0 }));
  const restore = (curve: typeof arc, end: typeof origin) => recoverLayout(writeLayout(shape), shape, [{
    pointsMm: [origin, ...curve, end], radiusMm: 6, arcs: [{ start: 1, end: 4, sweepRad: Math.PI / 2 }],
  }]);
  const end = { x: 200, y: 200, z: 0 };
  expect(restore(arc, end)).not.toBeNull();
  expect(restore(arc.map(p => ({ x: p.y + 100, y: p.x - 100, z: 0 })), end)).toBeNull();
  expect(restore(arc.map(p => ({ ...p, y: -p.y })), { ...end, y: -200 })).toBeNull();
});

it("recovers a closed layout where the final arc ends on the first station", () => withPackSet(packs, () => {
  const pointsMm = [origin, { ...origin, x: 200 }, { ...origin, x: 200, y: 200 }, { ...origin, y: 200 }];
  const bar = rebarSetRecord({ ...spec, count: 1, shapeCode: "99", bendRadiusMm: 94, dims: { pointsMm, closed: true } });
  const result = read(write({ ...base, elements: { lv: level, bar } }));
  const record = Object.values(result.elements).map(decodeRebarSet).find(Boolean)!;
  expect(record.spec.dims.pointsMm).toEqual(pointsMm);
  expect(record.importedPaths).toBeUndefined();
}));
