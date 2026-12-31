/** @jest-environment node */
import {
  asElementId,
  DEFAULT_SETTINGS,
  executeCommand,
  planCommit,
  validateModel,
  type Command,
  type ModelState,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { END_INVERT_KEY, OUTER_DIAMETER_KEY, START_INVERT_KEY } from "@permitzip/bim-pack/runtime";
import {
  ADD_CAD_SURVEY_PIPE_COMMAND,
  planCadSurveyNewPipe,
  type CadSurveyNewPipePlan,
} from "../src/cad-survey-new-pipe";
import { CIVIL_PACK } from "../src/pack";
import { CIVIL_PACK_READS } from "../src/pack-reads";
import { UTILITY_PARAM, UTILITY_SERVICE } from "../src/utility-catalog";

const set = PackSet.create([CIVIL_PACK]);
const level = asElementId("L1");
const base = { version: 1, authoredRev: {} };

function waterSystem(id = "sys-water", kind: string = UTILITY_SERVICE.water, name = "Site Water") {
  return { ...base, id: asElementId(id), kind: "mep_system", domain: "pipe", systemKind: kind, name };
}

function templatePipe(extra: Partial<RunSegment> = {}): RunSegment {
  return {
    ...base,
    id: asElementId("w-existing"),
    kind: "run_segment",
    domain: "pipe",
    systemId: asElementId("sys-water"),
    levelId: level,
    start: { x: 0, y: 0, z: -1200 },
    end: { x: 10_000, y: 0, z: -1200 },
    size: { shape: "pipe", nominalMm: 200, material: "cast_iron" },
    links: {},
    branches: [],
    flow: 0,
    values: {
      [OUTER_DIAMETER_KEY]: 230,
      [UTILITY_PARAM.pipeClass]: "Class 52",
      [UTILITY_PARAM.hazenWilliamsC]: 130,
    },
    ...extra,
  } as RunSegment;
}

type Line = readonly [number, number, number, number, number, number];

function survey(lines: readonly Line[], opts: { flat?: number; layer?: string; unit?: "m" | "ft" } = {}) {
  const unit = opts.unit ?? "m";
  const mmPerUnit = unit === "ft" ? 304.8 : 1000;
  const flat = opts.flat ?? 0;
  const layer = opts.layer ?? "W-NEW";
  return {
    ...base,
    id: asElementId("rev-b"),
    kind: "drawing_underlay",
    levelId: level,
    hidden: true,
    source: { format: "dxf", provider: "local.cad", ref: "rev-b.dxf", name: "rev-b.dxf" },
    placement: { kind: "level", levelId: level },
    calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit, rotationDeg: 0, method: "cad_units" },
    vectors: {
      cadUnit: unit,
      layers: [{ name: layer }],
      segments: Array.from({ length: flat }, (_, k) => [10, k, 20, k, 0] as const),
      segments3d: lines.map((l) => [...l, 0] as const),
      bounds: { minX: 0, minY: 0, maxX: 25, maxY: 5 },
    },
  };
}

function makeModel(
  drawing: object,
  segment: RunSegment = templatePipe(),
  opts: { levelElevMm?: number; system?: object } = {},
): ModelState {
  const sys = opts.system ?? waterSystem(segment.systemId);
  const elements: Record<string, unknown> = {
    [level]: { ...base, id: level, kind: "level", name: "Ground", elevationMm: opts.levelElevMm ?? 0 },
    [(sys as { id: string }).id]: sys,
    ["rev-b"]: drawing,
    [segment.id]: segment,
  };
  return {
    modelId: "cad-new-pipe",
    revision: 0 as ModelState["revision"],
    settings: DEFAULT_SETTINGS,
    elements: elements as ModelState["elements"],
    connections: [],
  };
}

const plan = (m: ModelState, input: Record<string, unknown> = {}) =>
  withPackSet(set, () =>
    planCadSurveyNewPipe(m, {
      underlayId: "rev-b",
      unit: "m",
      layer: "W-NEW",
      z: "invert",
      templateSegmentId: "w-existing",
      ...input,
    }),
  );

function added(p: CadSurveyNewPipePlan) {
  if (p.state !== "add") throw new Error(`expected add, got ${p.state}: ${p.message}`);
  return p;
}

function refused(p: CadSurveyNewPipePlan) {
  if (p.state !== "refused") throw new Error(`expected refused, got ${p.state}`);
  return p;
}

describe("civil.cad_survey_new_pipe & civil.add_cad_survey_pipe", () => {
  it("registers the civil read and command", () => {
    expect(CIVIL_PACK_READS.map((r) => r.id)).toContain("civil.cad_survey_new_pipe");
    expect(ADD_CAD_SURVEY_PIPE_COMMAND.type).toBe("civil.add_cad_survey_pipe");
  });

  it("converts invert, centerline, and crown heights using the template pipe's OD and accounts for level elevation", () => {
    // Template OD = 230 mm (half = 115 mm). Level elevation = 5000 mm.
    // Underlay sits on Level 1 (elevation 5000 mm), so local z = -1.315 m -> model z = 3685 mm.
    const m = makeModel(survey([[10, 0, -1.315, 22, 0, -1.435]]), templatePipe(), { levelElevMm: 5000 });

    const byInvert = added(plan(m, { z: "invert" }));
    expect(byInvert.invertsMm).toEqual([3685, 3565]);
    expect(byInvert.startMm).toEqual({ x: 10_000, y: 0, z: -1200 });
    expect(byInvert.endMm).toEqual({ x: 22_000, y: 0, z: -1320 });
    expect(byInvert.connected).toBe(false);
    expect(byInvert.planLengthMm).toBe(12_000);
    expect(byInvert.slope).toBeCloseTo(-0.01, 6);

    const byCenter = added(plan(makeModel(survey([[10, 0, -1.2, 22, 0, -1.32]]), templatePipe(), { levelElevMm: 5000 }), { z: "centerline" }));
    expect(byCenter.invertsMm).toEqual([3685, 3565]);
    expect(byCenter.startMm).toEqual({ x: 10_000, y: 0, z: -1200 });
    expect(byCenter.endMm).toEqual({ x: 22_000, y: 0, z: -1320 });

    const byCrown = added(plan(makeModel(survey([[10, 0, -1.085, 22, 0, -1.205]]), templatePipe(), { levelElevMm: 5000 }), { z: "crown" }));
    expect(byCrown.invertsMm).toEqual([3685, 3565]);
    expect(byCrown.startMm).toEqual({ x: 10_000, y: 0, z: -1200 });
    expect(byCrown.endMm).toEqual({ x: 22_000, y: 0, z: -1320 });
  });

  it("applies explicit model-space offset to endpoints and recorded inverts", () => {
    const m = makeModel(survey([[10, 0, -1.2, 20, 0, -1.2]]));
    const p = added(plan(m, { z: "centerline", offset: { xMm: 500, yMm: -250, zMm: 100 } }));
    expect(p.startMm).toEqual({ x: 10_500, y: -250, z: -1100 });
    expect(p.endMm).toEqual({ x: 20_500, y: -250, z: -1100 });
    expect(p.invertsMm).toEqual([-1215, -1215]);
  });

  it("places a new unconnected pipe copying template size, material, service, OD, and recording start/end inverts, with undo round-trip", () => {
    // Surveyed pipe starts right at existing pipe's end (10_000, 0, -1200), yet MUST stay unconnected!
    const m = makeModel(survey([[10, 0, -1.2, 22, 0, -1.2]]));
    const res = withPackSet(set, () =>
      executeCommand(m, {
        type: "civil.add_cad_survey_pipe",
        segmentId: "w-new-1",
        underlayId: "rev-b",
        unit: "m",
        layer: "W-NEW",
        z: "centerline",
        templateSegmentId: "w-existing",
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error.message);

    const addedSeg = res.model.elements["w-new-1"];
    expect(addedSeg?.kind).toBe("run_segment");
    if (addedSeg?.kind !== "run_segment") throw new Error("expected run_segment");
    expect(addedSeg.systemId).toBe("sys-water");
    expect(addedSeg.levelId).toBe("L1");
    expect(addedSeg.size).toEqual({ shape: "pipe", nominalMm: 200, material: "cast_iron" });
    expect(addedSeg.start).toEqual({ x: 10_000, y: 0, z: -1200 });
    expect(addedSeg.end).toEqual({ x: 22_000, y: 0, z: -1200 });
    expect(addedSeg.links).toEqual({});
    expect(addedSeg.values?.[OUTER_DIAMETER_KEY]).toBe(230);
    expect(addedSeg.values?.[UTILITY_PARAM.pipeClass]).toBe("Class 52");
    expect(addedSeg.values?.[UTILITY_PARAM.hazenWilliamsC]).toBe(130);
    expect(addedSeg.values?.[START_INVERT_KEY]).toBe(-1315);
    expect(addedSeg.values?.[END_INVERT_KEY]).toBe(-1315);

    // Existing template pipe remains untouched and unconnected.
    const orig = res.model.elements["w-existing"];
    expect(orig?.kind === "run_segment" && orig.links).toEqual({});

    // Model passes kernel validation cleanly.
    const validation = withPackSet(set, () => validateModel(res.model));
    expect(validation).toEqual([]);

    // Undo round-trip via planCommit removes the added segment and leaves the model intact.
    const addCmd = {
      type: "civil.add_cad_survey_pipe",
      segmentId: "w-new-1",
      underlayId: "rev-b",
      unit: "m",
      layer: "W-NEW",
      z: "centerline",
      templateSegmentId: "w-existing",
    } as unknown as Command;
    const actor = { id: "tester", name: "Tester", kind: "human" as const };
    const committed = withPackSet(set, () =>
      planCommit(m, [], { idempotencyKey: "cmd-add-1", baseRevision: m.revision, actor, command: addCmd }),
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) throw new Error(committed.error.message);
    const undone = withPackSet(set, () =>
      planCommit(
        committed.model,
        [],
        { idempotencyKey: "cmd-undo-1", baseRevision: committed.model.revision, actor, command: { type: "undo", revision: committed.changeset.revision } },
        undefined,
        [committed.changeset],
      ),
    );
    expect(undone.ok).toBe(true);
    if (!undone.ok) throw new Error(undone.error.message);
    expect(undone.model.elements["w-new-1"]).toBeUndefined();
    expect(undone.model.elements["w-existing"]).toBeDefined();
  });

  it("supports sanitary and storm site pipe templates (arbitrary plan headings)", () => {
    const sanSeg = templatePipe({
      id: asElementId("san-1"),
      systemId: asElementId("sys-san"),
      size: { shape: "pipe", nominalMm: 200, material: "pvc" },
      values: { [OUTER_DIAMETER_KEY]: 214 },
    });
    const mSan = makeModel(survey([[0, 0, -2.0, 8, 6, -2.1]]), sanSeg, {
      system: waterSystem("sys-san", UTILITY_SERVICE.sanitary, "Site Sanitary"),
    });
    const resSan = withPackSet(set, () =>
      executeCommand(mSan, {
        type: "civil.add_cad_survey_pipe",
        segmentId: "san-new-1",
        underlayId: "rev-b",
        unit: "m",
        layer: "W-NEW",
        z: "invert",
        templateSegmentId: "san-1",
      }),
    );
    expect(resSan.ok).toBe(true);
    if (resSan.ok) {
      expect(withPackSet(set, () => validateModel(resSan.model))).toEqual([]);
      const seg = resSan.model.elements["san-new-1"];
      expect(seg?.kind === "run_segment" && seg.values?.[START_INVERT_KEY]).toBe(-2000);
      expect(seg?.kind === "run_segment" && seg.values?.[END_INVERT_KEY]).toBe(-2100);
    }

    const stormSeg = templatePipe({
      id: asElementId("stm-1"),
      systemId: asElementId("sys-stm"),
      size: { shape: "pipe", nominalMm: 300, material: "pe" },
      values: { [OUTER_DIAMETER_KEY]: 360 },
    });
    const mStm = makeModel(survey([[0, 0, -1.5, 10, 5, -1.65]]), stormSeg, {
      system: waterSystem("sys-stm", "civil.storm", "Site Storm"),
    });
    const resStm = withPackSet(set, () =>
      executeCommand(mStm, {
        type: "civil.add_cad_survey_pipe",
        segmentId: "stm-new-1",
        underlayId: "rev-b",
        unit: "m",
        layer: "W-NEW",
        z: "invert",
        templateSegmentId: "stm-1",
      }),
    );
    expect(resStm.ok).toBe(true);
    if (resStm.ok) expect(withPackSet(set, () => validateModel(resStm.model))).toEqual([]);
  });

  it("refuses missing layer, multiple lines, 2D lines, zero-length/vertical lines, and too-short lines", () => {
    expect(refused(plan(makeModel(survey([[10, 0, -1.2, 20, 0, -1.2]])), { layer: "MISSING" })).reason).toBe("no_line");
    expect(refused(plan(makeModel(survey([])))).reason).toBe("no_line");
    expect(refused(plan(makeModel(survey([[10, 0, -1.2, 20, 0, -1.2], [10, 2, -1.2, 20, 2, -1.2]])))).reason).toBe("several_lines");
    expect(refused(plan(makeModel(survey([], { flat: 1 })))).reason).toBe("flat_line");
    expect(refused(plan(makeModel(survey([[10, 0, -1.2, 10, 0, -1.2]])))).reason).toBe("zero_length");
    expect(refused(plan(makeModel(survey([[10, 0, -1.2, 10, 0, -2.5]])))).reason).toBe("zero_length");
    expect(refused(plan(makeModel(survey([[10, 0, -1.2, 10.01, 0, -1.2]])))).reason).toBe("too_short");
  });

  it("refuses missing, non-pipe, non-site-pipe, or unknown-OD template segments, and duplicate segment ids", () => {
    const m = makeModel(survey([[10, 0, -1.2, 20, 0, -1.2]]));
    expect(refused(plan(m, { templateSegmentId: "no-such-pipe" })).reason).toBe("not_found");
    expect(refused(plan(m, { segmentId: "w-existing" })).reason).toBe("already_exists");

    const duct = templatePipe({
      id: asElementId("d-1"),
      domain: "duct",
      size: { shape: "round", diameter: 200 },
    } as Partial<RunSegment>);
    expect(refused(plan(makeModel(survey([[10, 0, -1.2, 20, 0, -1.2]]), duct), { templateSegmentId: "d-1" })).reason).toBe("not_a_straight_pipe");

    const gasPipe = templatePipe({ id: asElementId("g-1"), systemId: asElementId("sys-gas") });
    const mGas = makeModel(survey([[10, 0, -1.2, 20, 0, -1.2]]), gasPipe, {
      system: waterSystem("sys-gas", "natural_gas", "Natural Gas"),
    });
    expect(refused(plan(mGas, { templateSegmentId: "g-1" })).reason).toBe("not_a_site_pipe");

    const noOdPipe = templatePipe({
      id: asElementId("odd-1"),
      size: { shape: "pipe", nominalMm: 999, material: "cast_iron" },
      values: {},
    });
    expect(refused(plan(makeModel(survey([[10, 0, -1.2, 20, 0, -1.2]]), noOdPipe), { templateSegmentId: "odd-1" })).reason).toBe("outer_diameter_unknown");
  });

  it("never reads heights without a stated unit that matches the drawing", () => {
    const m = makeModel(survey([[10, 0, -1.2, 20, 0, -1.2]]));
    expect(() =>
      withPackSet(set, () =>
        planCadSurveyNewPipe(m, { underlayId: "rev-b", layer: "W-NEW", z: "centerline", templateSegmentId: "w-existing" }),
      ),
    ).toThrow(/State the drawing's unit/);
    expect(() => plan(m, { unit: "ft" })).toThrow(/linked in m, not ft/);
  });
});
