/** @jest-environment node */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  type BimElement,
  type Command,
  type Level,
  type ModelState,
} from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource } from "@permitzip/bim-ifc";
import { PackSet, runPackLint, withPackSet } from "@permitzip/bim-pack";
import { BRIDGE_COMMAND, BRIDGE_PACK } from "@permitzip/bim-pack-bridge";
import {
  RAIL_CLASS as cls,
  RAIL_KIND as kind,
  RAIL_PARAM as param,
  RAIL_COMMAND,
  RAIL_COMMANDS,
  RAIL_PACK,
  RAIL_ELEMENT_KINDS,
  RAIL_PACK_READS,
  RAIL_READ,
  RAIL_IFC_IMPORT_RULES,
  RAIL_LINT,
  RAIL_LINT_RULES,
  buildRailOleSchedule,
  computeCurveVersineMm,
  decodeRailTrackCorridor,
  findAlignmentSpec,
  buildClearanceMesh,
} from "../src";
import type { ImportProduct, ImportRuleContext, RuleContext } from "@permitzip/bim-pack/runtime";
function makeBaseModel(): ModelState {
  const lv: Level = { id: asElementId("lv-rail"), kind: "level", version: 1, authoredRev: {}, name: "Trackbed", elevationMm: 0 };
  return {
    modelId: "rail-core-test",
    revision: asRevision(0),
    elements: { [lv.id]: lv },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function exec(model: ModelState, cmd: Record<string, unknown>): ModelState {
  const res = executeCommand(model, cmd as unknown as Command);
  if (!res.ok) throw new Error(`Command ${(cmd as { type?: string }).type} failed: ${JSON.stringify(res)}`);
  return res.model;
}
const packs = PackSet.create([BRIDGE_PACK, RAIL_PACK]);
function line(angle = 0, slope = 0) {
  return exec(makeBaseModel(), {
    type: BRIDGE_COMMAND.createAlignment,
    id: "align",
    levelId: "lv-rail",
    name: "Straight",
    horizontal: [{ kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: angle, lengthMm: 100000 }],
    vertical: [{ kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 100000, startHeightMm: 0, startGradient: slope }],
  });
}
const span = { levelId: "lv-rail", alignmentId: "align", startDistanceMm: 0, endDistanceMm: 100000 };
const mast = {
  type: RAIL_COMMAND.placeOleStructure,
  id: "mast",
  levelId: "lv-rail",
  alignmentId: "align",
  mark: "M",
  distanceAlongMm: 50000,
  offsetLateralMm: 3200,
  offsetVerticalMm: 0,
};
const track = {
  type: RAIL_COMMAND.createTrackCorridor,
  id: "track",
  name: "Track",
  ...span,
  gaugeMm: 1600,
  trackForm: "slab",
  railProfile: "54E1",
  designSpeedKmh: 120,
};
const file = (model: ModelState) =>
  exportIfc({ model, project: { id: "rt", name: "Track" }, facility: { kind: "railway" }, timeStamp: "2026-12-11T10:00:00Z" }).text;
const opts = { sourceId: "t", label: "track", referenceId: "rt", sourceKey: "t", disciplines: ["structural", "civil", "electrical"] };
const env = { ...span, type: RAIL_COMMAND.createClearanceEnvelope, id: "env", name: "Gauge" };
const meta = { assetId: "A", uniclassCode: "Ss_20_05" };
const turnout = {
  type: RAIL_COMMAND.placeTurnout,
  id: "turnout",
  mark: "TO",
  levelId: span.levelId,
  alignmentId: "align",
  distanceAlongMm: 2000,
  divergingRadiusMm: 400000,
  switchBladeLengthMm: 11000,
  maxDivergingSpeedKmh: 40,
  meta,
  branchAlignmentId: "branch",
};
const ballast = {
  ...track,
  trackForm: "ballasted",
  ballastDepthMm: 400,
  ballastTopWidthMm: 3500,
  ballastSlopeRatio: 2,
  stepMm: 4000,
  maxCantDeficiencyMm: 90,
  meta,
};
const wire = { ...span, type: RAIL_COMMAND.createOleWireSpan, id: "wire", name: "Wire" };
const signal = {
  type: RAIL_COMMAND.placeSignalingAsset,
  id: "s",
  alignmentId: "align",
  mark: "S",
  category: "signal",
  distanceAlongMm: 5000,
  levelId: span.levelId,
};
test("custom ballast and cant limits survive an IFC cycle, altered bed data cannot back a schedule", () =>
  withPackSet(packs, () => {
    const text = file(exec(line(Math.PI / 4), ballast));
    const read = (s: string) =>
      importIfc(s, { ...opts, model: makeBaseModel() })
        .records.map(decodeRailTrackCorridor)
        .find(Boolean)?.railTrack;
    expect(read(text)).toMatchObject({
      ballastVolumeM3: 172,
      ballastDepthMm: 400,
      ballastTopWidthMm: 3500,
      ballastSlopeRatio: 2,
      stepMm: 4000,
      maxCantDeficiencyMm: 90,
      meta,
    });
    for (const [field, amount] of [
      ["ballast_volume_m3", 173],
      ["ballast_depth_mm", 410],
      ["gauge_mm", 1500],
      ["track_length_m", 90],
      ["step_mm", 9000],
    ] as const) {
      const changed = text.replace(
        new RegExp("'rail[.]" + field + "',[$],IFCREAL[(][^)]+[)]"),
        "'rail." + field + "',$,IFCREAL(" + amount + ".)",
      );
      expect(changed).not.toEqual(text);
      expect(read(changed)).toBeUndefined();
    }
    expect(read(text.replace("rail.ballast_top_width_mm", "missing"))).toBeUndefined();
    expect(read(text.replace("rail.asset_id", "missing"))?.meta).toEqual({ uniclassCode: meta.uniclassCode });
    expect(read(text.replace("rail.uniclass_code", "missing"))?.meta).toEqual({ assetId: meta.assetId });
  }));
test("reject invalid command payloads, nonexistent levels and axes, non-positive spans and oversize sweeps", () =>
  withPackSet(packs, () => {
    const m = line();
    for (const def of RAIL_COMMANDS) expect(def.execute(m, { type: def.type }, {}).ok).toBe(false);
    for (const data of [
      { ...track, levelId: "missing" },
      { ...track, alignmentId: "bad" },
      ...[track, wire, env].map((d) => ({ ...d, startDistanceMm: 100000 })),
    ]) {
      expect(executeCommand(m, data as unknown as Command).ok).toBe(false);
    }
    expect(findAlignmentSpec(m.elements, "lv-rail")).toBeNull();
    const huge = exec(makeBaseModel(), {
      type: BRIDGE_COMMAND.createAlignment,
      id: "align",
      levelId: span.levelId,
      name: "Regional",
      horizontal: [{ kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 2e8 }],
    });
    for (const spec of [env, track])
      expect(executeCommand(huge, { ...spec, stepMm: 1000, endDistanceMm: 2e8 } as unknown as Command).ok).toBe(false);
    for (const r of [0, 0.5, Infinity]) expect(computeCurveVersineMm(15000, r)).toBe(0);
    const read = RAIL_PACK_READS.find((r) => r.id === RAIL_READ.showcaseCommands)!;
    for (const data of [{}, { levelId: "lv-rail", unknown: true }]) expect(read.run(m, data)).toHaveProperty("refused");
  }));
test("positioned turnouts and masts retain authored information and schedules", () =>
  withPackSet(packs, () => {
    const m = exec(exec(exec(line(), turnout), { ...mast, cantileverArmMm: 1600, meta }), { ...mast, id: "m2" });
    const source = file(m);
    const result = importIfc(source, { ...opts, model: makeBaseModel() });
    expect(result.records).toContainEqual(
      expect.objectContaining({ railTurnout: expect.objectContaining({ meta, switchBladeLengthMm: 11000, maxDivergingSpeedKmh: 40 }) }),
    );
    const schedule = buildRailOleSchedule(m.elements);
    expect(schedule).toHaveLength(2);
    expect(schedule).toContainEqual(expect.objectContaining({ assetId: "A", distanceAlongMm: 50000 }));
  }));
const mesh = { positionsMm: [0, 0, 0, 100, 0, 0, 0, 100, 0, 0, 0, 100], indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3] };
const origin = { x: 0, y: 0, z: 0 };
const bounds = { min: origin, max: { x: 100, y: 100, z: 100 } };
const axis = { horizontal: [{ kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 100000 }] };
const product = (geometry: object = {}, extra: object = {}) =>
  ({
    sourceId: "object",
    name: null,
    tag: null,
    predefinedType: null,
    entity: "IfcSignal",
    properties: {},
    openings: 0,
    geometry: { extrusions: [], unread: null, bounds, ...geometry },
    ...extra,
  }) as unknown as ImportProduct;
function convert(id: string, p: ImportProduct, mapped = true) {
  const ctx = {
    cls: { id },
    level: () => (mapped ? makeBaseModel().elements["lv-rail"] : null),
    idFor: asElementId,
    product: () => ({ alignment: axis }),
    partition: () => ({ level: "Base", discipline: "structure" }),
    provenance: () => ({ source: "test" }),
  } as unknown as ImportRuleContext;
  return RAIL_IFC_IMPORT_RULES.find((r) => r.id === id)!.convert(p, ctx);
}
const item = (data: object) => data as unknown as BimElement;
const solid = (el: BimElement, m = makeBaseModel()) =>
  RAIL_ELEMENT_KINDS.find((row) => row.kind === el.kind)!.solid!(el, { elements: m.elements, floorMm: 0, whole: true });
test("no asset reconstructed from placement, invalid solids or guessed design properties", () => {
  const geometry = { meshes: [mesh] };
  for (const id of [cls.signal, cls.turnout, cls.oleStructure]) {
    for (const bad of [
      { bounds: null },
      { bounds: { min: origin, max: origin } },
      { meshes: [mesh], unread: "partial" },
      { meshes: [mesh, mesh], extrusions: [{}] },
      { meshes: [{ ...mesh, indices: [0, 1, 99] }] },
    ]) {
      expect(convert(id, product(bad, { placement: { origin } })).ok).toBe(false);
    }
    expect(convert(id, product(geometry), false).ok).toBe(false);
    expect(convert(id, product(geometry, { properties: { MutinyBIM_Parameters: { [param.assetId]: " " } } })).ok).toBe(false);
    expect(convert(id, product(geometry)).ok).toBe(id === cls.signal);
  }
  expect(convert(cls.trackCorridor, product(geometry), false).ok).toBe(false);
  expect(
    convert(
      cls.trackElement,
      product(geometry, { entity: "IfcTrackElement", predefinedType: "SLEEPER", ambiguousPredefinedType: true }),
    ).ok,
  ).toBe(false);
  expect(
    convert(
      cls.clearanceEnvelope,
      product(geometry, { entity: "IfcVirtualElement", predefinedType: "CLEARANCE", positioningAlignmentId: "align" }),
      false,
    ).ok,
  ).toBe(false);
  const displaced = convert(
    cls.signal,
    product(geometry, { positioningAlignmentId: "align", positioningStation: { distanceAlongMm: 900 }, placement: { origin } }),
  );
  expect(displaced.ok && displaced.records[0]).toMatchObject({ railSignal: { mark: "object", mesh } });
  if (displaced.ok) expect(displaced.records[0]).not.toHaveProperty("railSignal.linearPlacement");
});
test("tiny balise and minimum-width mast keep the same extents when imported and moved", () =>
  withPackSet(packs, () => {
    const m = exec(exec(line(), { ...mast, mastWidthMm: 150 }), {
      ...signal,
      category: "etcs_balise",
      widthMm: 60,
      depthMm: 70,
      heightMm: 40,
      offsetLateralMm: 0,
    });
    const text = file(m);
    const records = importIfc(text, { ...opts, model: makeBaseModel() }).records;
    expect(records).toContainEqual(expect.objectContaining({ railOle: expect.objectContaining({ mastWidthMm: 150 }) }));
    const sensor = records.find((r) => String(r.kind) === kind.signalingAsset)!;
    expect(sensor).toMatchObject({ railSignal: { widthMm: 60, depthMm: 70, heightMm: 40 } });
    const model = {
      ...makeBaseModel(),
      elements: { ...makeBaseModel().elements, ...Object.fromEntries(records.map((r) => [r.id, r])) },
    };
    const before = solid(sensor, model);
    const moved = exec(model, { type: RAIL_COMMAND.moveSignalingAsset, id: sensor.id, distanceAlongMm: 7000 });
    const after = solid(moved.elements[sensor.id]!, moved);
    if (before?.form !== "mesh" || after?.form !== "mesh") throw new Error("Missing imported geometry");
    expect(after.positionsMm).toEqual(Array.from(before.positionsMm, (v, i) => (i % 3 ? v : v + 2000)));
    const b = readIfcSource(file(moved), opts).products.find((p) => p.entity === "IfcSensor")!.geometry.bounds!;
    expect(b.min.x).toBeCloseTo(6970);
    expect(b.max.x).toBeCloseTo(7030);
  }));
test("partial legacy records never manufacture a shape, parameters or label", () =>
  withPackSet(packs, () => {
    const m = makeBaseModel();
    for (const row of RAIL_ELEMENT_KINDS) {
      const el = item({ ...m.elements["lv-rail"], kind: row.kind });
      expect([null, { x: 0, y: 0 }]).toContainEqual(row.anchor?.(el) ?? null);
      expect(row.ifcAlignment?.(el) ?? null).toBeNull();
      expect(row.ifcParameters?.(el) ?? null).toBeNull();
      expect(row.solid!(el, { elements: m.elements, floorMm: 0, detail: "coarse", whole: false })).toBeNull();
      expect(solid(el)).toBeNull();
      expect(row.tagText?.(el, m.elements, "metric") ?? null).toBeNull();
      expect(runPackLint({ ...m, elements: { [el.id]: el } }, packs)).toEqual([]);
    }
    expect(solid(item({ kind: kind.oleWire, railWire: { paths: [] } }))).toBeNull();
    expect(solid(item({ kind: kind.oleWire, railWire: { paths: [], mesh } }))).toMatchObject({ form: "mesh" });
    expect(solid(item({ kind: kind.clearanceEnvelope, railEnvelope: {} }))).toBeNull();
    expect(solid(item({ kind: kind.turnout, railTurnout: { xMm: 0, yMm: 0, zMm: 0, lengthMm: 20000 } }))).toMatchObject({
      form: "prism",
    });
  }));
test("track rebuild requires a complete alignment and section; legacy gauge defaults are stable", () =>
  withPackSet(packs, () => {
    const m = exec(exec(line(), track), env);
    const { mesh: cache, ...dims } = decodeRailTrackCorridor(m.elements.track)!.railTrack;
    const rec = (patch: object) => item({ ...m.elements.track, railTrack: { ...dims, ...patch } });
    expect(solid(rec({ stepMm: undefined }), m)).toMatchObject(cache!);
    for (const patch of [
      { alignmentId: "gone" },
      { ballastDepthMm: undefined },
      { ballastSlopeRatio: undefined },
      { ballastTopWidthMm: undefined },
      { stepMm: 0 },
    ]) {
      expect(solid(rec(patch), m)).toBeNull();
    }
    const spec = Reflect.get(m.elements.env!, "railEnvelope");
    const legacy = { ...spec, stepMm: undefined };
    expect(buildClearanceMesh(legacy, findAlignmentSpec(m.elements, "align")!)).toMatchObject(spec.mesh);
    expect(
      RAIL_ELEMENT_KINDS.find((r) => r.kind === kind.clearanceEnvelope)!.ifcParameters!(
        item({ ...m.elements.env, railEnvelope: legacy }),
      ),
    ).toMatchObject({ [param.stepMm]: 5000 });
  }));
test("only proven droppers are excluded from wire quantities, including at the seam of a closed run", () => {
  const a = {
    radiusMm: 5,
    pointsMm: [origin, origin, { ...origin, x: 1000 }, { ...origin, x: 1000, y: 1000 }, { ...origin, y: 1000 }],
    closed: true,
  };
  const b = {
    radiusMm: 5,
    pointsMm: [
      { ...origin, z: 200 },
      { ...origin, z: 200, x: 1000 },
    ],
  };
  const drop = { radiusMm: 3, pointsMm: [origin, b.pointsMm[0]] };
  const p = (radiusMm: number) => product({ sweptDisks: [a, b, { ...drop, radiusMm }] });
  expect(convert(cls.oleContactWire, p(3), false).ok).toBe(false);
  for (const [radius, expected] of [
    [3, 5],
    [2, 5.2],
  ] as const) {
    const result = convert(cls.oleContactWire, p(radius));
    expect(result.ok && result.records[0]).toMatchObject({ railWire: { wireLengthM: expected } });
  }
});
test("legacy OLE defaults, metadata checks, missing positioning and schedule tie breaks", () =>
  withPackSet(packs, () => {
    const m = exec(exec(exec(exec(line(), mast), track), env), wire);
    const old = (id: string, field: string, patch: object) =>
      item({ ...m.elements[id], [field]: { ...Reflect.get(m.elements[id]!, field), ...patch } });
    const pole = old("mast", "railOle", { mastWidthMm: undefined, foundationType: undefined, linearPlacement: undefined });
    const poles = { mast: pole, b: item({ ...pole, id: "b" }) };
    expect(buildRailOleSchedule(poles).map((r) => r.id)).toEqual(["b", "mast"]);
    expect(solid(pole)).toMatchObject({ form: "prism" });
    const lint = (extra: object) => runPackLint({ ...m, elements: { ...m.elements, ...extra } }, packs);
    const legacy = old("wire", "railWire", { paths: [], contactHeightMm: undefined, meta: { requireAssetData: true } });
    expect(lint({ wire: legacy }).map((f) => f.rule)).toEqual(
      expect.arrayContaining([RAIL_LINT.uniclassAssetData, RAIL_LINT.oleStaggerHeight]),
    );
    const normal = old("wire", "railWire", { minContactHeightMm: undefined, maxContactHeightMm: undefined, maxStaggerMm: undefined });
    for (const patch of [{ alignmentId: "removed" }, { endDistanceMm: 100_001 }]) {
      const incomplete = lint({ wire: normal, track: old("track", "railTrack", patch), env: old("env", "railEnvelope", patch) });
      expect(incomplete).toHaveLength(2);
      expect(incomplete).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule: RAIL_LINT.cantDeficiency, severity: "warning" }),
        expect.objectContaining({ rule: RAIL_LINT.kinematicClearance, severity: "warning" }),
      ]));
    }
    const alignment = item({ ...m.elements.align, alignmentSpec: axis });
    const defaults = {
      align: alignment,
      mast: pole,
      track: old("track", "railTrack", { maxCantDeficiencyMm: undefined }),
      env: old("env", "railEnvelope", { stepMm: undefined }),
    };
    expect(lint(defaults).filter((f) => f.rule === RAIL_LINT.kinematicClearance)).toHaveLength(0);
    const missing = item({ kind: "bridge.substructure", id: "missing", version: 1, authoredRev: {} });
    const wide = old("mast", "railOle", { mastWidthMm: 1e12 });
    expect(lint({ mast: wide, missing }).filter((f) => f.rule === RAIL_LINT.kinematicClearance)).toHaveLength(1);
    for (const patch of [{ endDistanceMm: 1e14 }, { halfWidthMm: 1e12 }]) {
      expect(lint({ env: old("env", "railEnvelope", patch) })).toContainEqual(
        expect.objectContaining({ rule: RAIL_LINT.kinematicClearance, severity: "warning" }),
      );
    }
    const emit = jest.fn();
    const ctx = {
      model: m,
      once: (_key: string, make: () => unknown) => make(),
      coexists: () => false,
      emit,
    } as unknown as RuleContext;
    RAIL_LINT_RULES.find((r) => r.id === RAIL_LINT.kinematicClearance)!.run(ctx, m.elements.env!);
    expect(emit).not.toHaveBeenCalled();
  }));
test("labels, unnamed structures and assets without optional identification", () =>
  withPackSet(packs, () => {
    let model = line();
    for (const data of [track, env, wire, mast, signal, { ...turnout, meta: undefined }]) model = exec(model, data);
    const tie = convert(cls.trackElement, product({ meshes: [mesh] }, { entity: "IfcTrackElement", predefinedType: "SLEEPER" }));
    if (!tie.ok) throw new Error(tie.reason);
    const elements = { ...model.elements, tie: tie.records[0]! };
    for (const row of RAIL_ELEMENT_KINDS) {
      const el = Object.values(elements).find((v) => String(v.kind) === row.kind)!;
      expect(row.tagText!(el, elements, "metric")).toBeTruthy();
      expect(row.anchor!(el)).toEqual({ x: expect.any(Number), y: expect.any(Number) });
    }
    const products = readIfcSource(file(model), opts).products;
    for (const [id, prop] of [
      [cls.turnout, param.frogRatio],
      [cls.oleStructure, param.voltageKv],
    ] as const) {
      const p = products.find((v) => v.properties.MutinyBIM_Parameters?.[prop] !== undefined)!;
      const r = convert(id, { ...p, tag: null, name: null } as unknown as ImportProduct);
      expect(r.ok && r.records[0]).toMatchObject({ values: { mark: p.sourceId } });
    }
    const sub = exec(model, {
      type: BRIDGE_COMMAND.placeSubstructure,
      id: "pier",
      levelId: span.levelId,
      name: "Pier",
      role: "bearing_plinth",
      baseOutlineMm: [
        { x: 0, y: 0 },
        { x: 1000, y: 0 },
        { x: 1000, y: 1000 },
        { x: 0, y: 1000 },
      ],
      baseZMm: 0,
      topZMm: 1000,
    });
    const pier = item({
      ...sub.elements.pier,
      bridgeSubstructure: { ...Reflect.get(sub.elements.pier!, "bridgeSubstructure"), name: undefined },
    });
    expect(runPackLint({ ...sub, elements: { ...sub.elements, pier } }, packs)).toContainEqual(
      expect.objectContaining({ rule: RAIL_LINT.kinematicClearance }),
    );
  }));
test("rail pack reads expose the same counts, station and identity as the authored model", () =>
  withPackSet(packs, () => {
    const model = exec(exec(line(), ballast), { ...mast, meta });
    const read = (id: string) => RAIL_PACK_READS.find((r) => r.id === id)!.run(model, {});
    expect(read(RAIL_READ.summary)).toMatchObject({ totalBallastM3: 172, oleStructureCount: 1 });
    expect(read(RAIL_READ.trackSchedule)).toMatchObject({ rows: [{ assetId: "A", ballastVolumeM3: 172 }] });
    expect(read(RAIL_READ.oleSchedule)).toEqual({ rows: buildRailOleSchedule(model.elements) });
  }));

test("Cartesian fallback locates a mast without inventing a station on a missing or foreign axis", () => withPackSet(packs, () => {
  const text = file(exec(line(), mast));
  const read = (input: string) => importIfc(input, { ...opts, model: makeBaseModel() }).records.find(el => String(el.kind) === kind.oleStructure);
  expect(read(text)).toMatchObject({ railOle: { linearPlacement: { distanceAlongMm: 50000 } } });
  for (const changed of [
    text.replace(/(IFCLINEARPLACEMENT\([^,]+,)#\d+,/, "$1$$,"),
    text.replace(/(IFCPOINTBYDISTANCEEXPRESSION\([^;]+,)#\d+\);/, "$1#5);"),
  ]) {
    expect(changed).not.toEqual(text);
    const imported = read(changed);
    expect(imported).toMatchObject({ railOle: { xMm: 50000, yMm: 3200 } });
    expect(imported).not.toHaveProperty("railOle.linearPlacement");
  }
}));
