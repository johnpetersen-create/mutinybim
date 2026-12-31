/** @jest-environment node */
import {
  asElementId,
  DEFAULT_SETTINGS,
  executeCommand,
  planCommit,
  validateModel,
  type ModelState,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { OUTER_DIAMETER_KEY } from "@permitzip/bim-pack/runtime";
import { planCadSurveyJoin, type CadSurveyJoinPlan } from "../src/cad-survey-join";
import { CIVIL_PACK } from "../src/pack";
import { CIVIL_PACK_READS } from "../src/pack-reads";
import { UTILITY_SERVICE } from "../src/utility-catalog";

const set = PackSet.create([CIVIL_PACK]);
const level1 = asElementId("L1");
const level2 = asElementId("L2");
const base = { version: 1, authoredRev: {} };

function makeSystem(id: string, kind: string, name: string) {
  return { ...base, id: asElementId(id), kind: "mep_system", domain: "pipe", systemKind: kind, name };
}

function seg(id: string, start: { x: number; y: number; z: number }, end: { x: number; y: number; z: number }, extra: Partial<RunSegment> = {}): RunSegment {
  return {
    ...base,
    id: asElementId(id),
    kind: "run_segment",
    domain: "pipe",
    systemId: asElementId("sys-water"),
    levelId: level1,
    start,
    end,
    size: { shape: "pipe", nominalMm: 200, material: "cast_iron" },
    links: {},
    branches: [],
    flow: 0,
    values: { [OUTER_DIAMETER_KEY]: 230 },
    ...extra,
  } as RunSegment;
}

function makeModel(segments: readonly RunSegment[], systems: readonly object[] = [makeSystem("sys-water", UTILITY_SERVICE.water, "Site Water")], extra: Record<string, unknown> = {}): ModelState {
  const elements: Record<string, unknown> = {
    [level1]: { ...base, id: level1, kind: "level", name: "Ground", elevationMm: 0 },
    [level2]: { ...base, id: level2, kind: "level", name: "Datum 2", elevationMm: 1000 },
    ...extra,
  };
  for (const s of systems) elements[(s as { id: string }).id] = s;
  for (const p of segments) elements[p.id] = p;
  return {
    modelId: "cad-join",
    revision: 0 as ModelState["revision"],
    settings: DEFAULT_SETTINGS,
    elements: elements as ModelState["elements"],
    connections: [],
  };
}

const plan = (m: ModelState, input: Record<string, unknown> = {}) =>
  withPackSet(set, () =>
    planCadSurveyJoin(m, {
      fromSegmentId: "w-new",
      fromEnd: "start",
      toSegmentId: "w-existing",
      toEnd: "end",
      ...input,
    }),
  );

function joinPlan(p: CadSurveyJoinPlan) {
  if (p.state !== "join") throw new Error(`expected join, got ${p.state}: ${p.message}`);
  return p;
}

function refused(p: CadSurveyJoinPlan) {
  if (p.state !== "refused") throw new Error(`expected refused, got ${p.state}`);
  return p;
}

describe("civil.cad_survey_join", () => {
  it("is a registered civil read", () => {
    expect(CIVIL_PACK_READS.map((r) => r.id)).toContain("civil.cad_survey_join");
  });

  it("plans and executes a valid join via connect_runs with full undo round-trip", () => {
    const a = seg("w-existing", { x: 0, y: 0, z: -1200 }, { x: 10_000, y: 0, z: -1200 });
    const b = seg("w-new", { x: 10_000, y: 0, z: -1200 }, { x: 22_000, y: 0, z: -1200 });
    const m = makeModel([a, b]);

    const p = joinPlan(plan(m));
    expect(p).toMatchObject({
      from: { segmentId: "w-new", end: "start" },
      to: { segmentId: "w-existing", end: "end" },
      systemId: "sys-water",
      systemKind: UTILITY_SERVICE.water,
      gapMm: 0,
      angleOffDeg: 0,
    });

    const connected = withPackSet(set, () =>
      executeCommand(m, {
        type: "connect_runs",
        a: { elementId: p.from.segmentId, port: p.from.end },
        b: { elementId: p.to.segmentId, port: p.to.end },
      }),
    );
    expect(connected.ok).toBe(true);
    if (!connected.ok) throw new Error(connected.error.message);

    const newA = connected.model.elements["w-existing"];
    const newB = connected.model.elements["w-new"];
    expect(newA?.kind === "run_segment" && newA.links.end).toEqual({ elementId: "w-new", port: "start" });
    expect(newB?.kind === "run_segment" && newB.links.start).toEqual({ elementId: "w-existing", port: "end" });
    expect(withPackSet(set, () => validateModel(connected.model))).toEqual([]);

    // Trying to plan the same join again refuses as already_connected.
    expect(refused(plan(connected.model)).reason).toBe("already_connected");

    // Undo round-trip via planCommit restores both open ends.
    const joinCmd = {
      type: "connect_runs" as const,
      a: { elementId: p.from.segmentId, port: p.from.end },
      b: { elementId: p.to.segmentId, port: p.to.end },
    };
    const actor = { id: "tester", name: "Tester", kind: "human" as const };
    const committed = withPackSet(set, () =>
      planCommit(m, [], { idempotencyKey: "cmd-join-1", baseRevision: m.revision, actor, command: joinCmd }),
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) throw new Error(committed.error.message);
    const undone = withPackSet(set, () =>
      planCommit(
        committed.model,
        [],
        { idempotencyKey: "cmd-undo-join-1", baseRevision: committed.model.revision, actor, command: { type: "undo", revision: committed.changeset.revision } },
        undefined,
        [committed.changeset],
      ),
    );
    expect(undone.ok).toBe(true);
    if (!undone.ok) throw new Error(undone.error.message);
    const revA = undone.model.elements["w-existing"];
    const revB = undone.model.elements["w-new"];
    expect(revA?.kind === "run_segment" && revA.links).toEqual({});
    expect(revB?.kind === "run_segment" && revB.links).toEqual({});
  });

  it("accounts for level elevation differences when checking if ends meet", () => {
    // L1 = 0 mm -> model z = -1200; L2 = 1000 mm -> local z = -2200 => model z = -1200.
    const a = seg("w-existing", { x: 0, y: 0, z: -1200 }, { x: 10_000, y: 0, z: -1200 }, { levelId: level1 });
    const b = seg("w-new", { x: 10_000, y: 0, z: -2200 }, { x: 20_000, y: 0, z: -2200 }, { levelId: level2 });
    const p = joinPlan(plan(makeModel([a, b])));
    expect(p.gapMm).toBe(0);
  });

  it("honors explicit tighter tolerance and refuses tolerance exceeding model connectorToleranceMm", () => {
    const halfTol = DEFAULT_SETTINGS.connectorToleranceMm * 0.5;
    const quarterTol = DEFAULT_SETTINGS.connectorToleranceMm * 0.25;
    const a = seg("w-existing", { x: 0, y: 0, z: -1200 }, { x: 10_000, y: 0, z: -1200 });
    const b = seg("w-new", { x: 10_000 + halfTol, y: 0, z: -1200 }, { x: 20_000, y: 0, z: -1200 });
    const m = makeModel([a, b]);
    expect(plan(m).state).toBe("join");
    expect(refused(plan(m, { toleranceMm: quarterTol })).reason).toBe("ends_do_not_meet");
    expect(refused(plan(m, { toleranceMm: DEFAULT_SETTINGS.connectorToleranceMm + 50 })).reason).toBe("tolerance_exceeded");
  });

  it("refuses ends that are already connected", () => {
    const a = seg("w-existing", { x: 0, y: 0, z: -1200 }, { x: 10_000, y: 0, z: -1200 }, {
      links: { end: { elementId: asElementId("other"), port: "start" } },
    });
    const b = seg("w-new", { x: 10_000, y: 0, z: -1200 }, { x: 20_000, y: 0, z: -1200 });
    const r = refused(plan(makeModel([a, b])));
    expect(r.reason).toBe("already_connected");
    expect(r.message).toContain("w-existing");
  });

  it("refuses ends that do not meet or do not face each other (90 deg turn, angled, or folded back)", () => {
    const a = seg("w-existing", { x: 0, y: 0, z: -1200 }, { x: 10_000, y: 0, z: -1200 });
    // Too far apart (500 mm gap).
    const far = seg("w-new", { x: 10_500, y: 0, z: -1200 }, { x: 20_000, y: 0, z: -1200 });
    expect(refused(plan(makeModel([a, far]))).reason).toBe("ends_do_not_meet");

    // Meets at (10_000, 0, -1200) but turns 90 deg north.
    const turn90 = seg("w-new", { x: 10_000, y: 0, z: -1200 }, { x: 10_000, y: 10_000, z: -1200 });
    expect(refused(plan(makeModel([a, turn90]))).reason).toBe("ends_do_not_face");

    // Meets at (10_000, 0, -1200) but runs back over w-existing (folded back 180 deg).
    const folded = seg("w-new", { x: 10_000, y: 0, z: -1200 }, { x: 0, y: 0, z: -1200 });
    expect(refused(plan(makeModel([a, folded]))).reason).toBe("ends_do_not_face");
  });

  it("refuses mismatched service, mismatched system, mismatched size/material, and non-site pipes", () => {
    const a = seg("w-existing", { x: 0, y: 0, z: -1200 }, { x: 10_000, y: 0, z: -1200 });
    const bSan = seg("w-new", { x: 10_000, y: 0, z: -1200 }, { x: 20_000, y: 0, z: -1200 }, { systemId: asElementId("sys-san") });
    expect(
      refused(
        plan(makeModel([a, bSan], [makeSystem("sys-water", UTILITY_SERVICE.water, "Water"), makeSystem("sys-san", UTILITY_SERVICE.sanitary, "Sanitary")])),
      ).reason,
    ).toBe("service_mismatch");

    const bSys2 = seg("w-new", { x: 10_000, y: 0, z: -1200 }, { x: 20_000, y: 0, z: -1200 }, { systemId: asElementId("sys-water-2") });
    expect(
      refused(
        plan(makeModel([a, bSys2], [makeSystem("sys-water", UTILITY_SERVICE.water, "Water 1"), makeSystem("sys-water-2", UTILITY_SERVICE.water, "Water 2")])),
      ).reason,
    ).toBe("system_mismatch");

    const bSmall = seg("w-new", { x: 10_000, y: 0, z: -1200 }, { x: 20_000, y: 0, z: -1200 }, {
      size: { shape: "pipe", nominalMm: 150, material: "cast_iron" },
    });
    expect(refused(plan(makeModel([a, bSmall]))).reason).toBe("size_mismatch");

    const bMat = seg("w-new", { x: 10_000, y: 0, z: -1200 }, { x: 20_000, y: 0, z: -1200 }, {
      size: { shape: "pipe", nominalMm: 200, material: "pvc" },
    });
    expect(refused(plan(makeModel([a, bMat]))).reason).toBe("size_mismatch");

    const g1 = seg("w-existing", { x: 0, y: 0, z: -1200 }, { x: 10_000, y: 0, z: -1200 }, { systemId: asElementId("sys-gas") });
    const g2 = seg("w-new", { x: 10_000, y: 0, z: -1200 }, { x: 20_000, y: 0, z: -1200 }, { systemId: asElementId("sys-gas") });
    expect(refused(plan(makeModel([g1, g2], [makeSystem("sys-gas", "natural_gas", "Gas")]))).reason).toBe("not_a_site_pipe");

    expect(refused(plan(makeModel([a]), { fromSegmentId: "w-existing", toSegmentId: "w-existing" })).reason).toBe("same_segment");
    expect(refused(plan(makeModel([a]), { fromSegmentId: "missing" })).reason).toBe("not_found");
  });

  it("full Step 2 + Step 3 round-trip: add surveyed pipe from CAD (unconnected) then join to open end", () => {
    const existing = seg("w-existing", { x: 0, y: 0, z: -1200 }, { x: 10_000, y: 0, z: -1200 });
    const underlay = {
      ...base,
      id: asElementId("rev-b"),
      kind: "drawing_underlay",
      levelId: level1,
      hidden: true,
      source: { format: "dxf", provider: "local.cad", ref: "rev-b.dxf", name: "rev-b.dxf" },
      placement: { kind: "level", levelId: level1 },
      calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit: 1000, rotationDeg: 0, method: "cad_units" },
      vectors: {
        cadUnit: "m",
        layers: [{ name: "W-NEW" }],
        segments: [],
        segments3d: [[10, 0, -1.2, 22, 0, -1.2, 0] as const],
        bounds: { minX: 10, minY: 0, maxX: 22, maxY: 0 },
      },
    };
    const m0 = makeModel([existing], [makeSystem("sys-water", UTILITY_SERVICE.water, "Site Water")], { "rev-b": underlay });

    // Step 2: add surveyed pipe (left unconnected)
    const added = withPackSet(set, () =>
      executeCommand(m0, {
        type: "civil.add_cad_survey_pipe",
        segmentId: "w-new",
        underlayId: "rev-b",
        unit: "m",
        layer: "W-NEW",
        z: "centerline",
        templateSegmentId: "w-existing",
      }),
    );
    expect(added.ok).toBe(true);
    if (!added.ok) throw new Error(added.error.message);
    const placed = added.model.elements["w-new"];
    expect(placed?.kind === "run_segment" && placed.links).toEqual({});

    // Step 3: plan and execute join to open end
    const jPlan = joinPlan(plan(added.model));
    expect(jPlan.gapMm).toBe(0);
    const joined = withPackSet(set, () =>
      executeCommand(added.model, {
        type: "connect_runs",
        a: { elementId: jPlan.from.segmentId, port: jPlan.from.end },
        b: { elementId: jPlan.to.segmentId, port: jPlan.to.end },
      }),
    );
    expect(joined.ok).toBe(true);
    if (!joined.ok) throw new Error(joined.error.message);
    expect(withPackSet(set, () => validateModel(joined.model))).toEqual([]);
  });
});
