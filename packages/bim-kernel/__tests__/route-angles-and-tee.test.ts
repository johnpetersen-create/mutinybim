/**
 * @jest-environment node
 *
 * Regression tests for discipline-neutral legal angle snapping, orthogonal L-route
 * auto-bending, and short-leg `elbow_to_tee` ("+" extend) across pipes, ducts, and conduit.
 */
import { PackSet, withPackSet } from "../src/packs";
import { FIRST_PARTY_ADDONS } from "../../bim-first-party/src";
import {
  DEFAULT_SETTINGS,
  ROUTING_TAP_FACES_FEATURE,
  ductLegPlanIssue,
  effectiveSnapHeadings,
  executeCommand,
  isLegalTurnAngle,
  legalRunAngles,
  planCommit,
  planOrthogonalLRoute,
  snapRouteWaypoint,
  validateModel,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type RunFitting,
  type RunSegment,
  type RunSize,
} from "../src";

const FT = 304.8;
const IN = 25.4;
const ALL_PACKS = PackSet.create(FIRST_PARTY_ADDONS);

const CW = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "DCW" };
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "SAN" };
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air" };

const PIPE2: RunSize = { shape: "pipe", nominalMm: 2 * IN, material: "copper" };
const PVC4: RunSize = { shape: "pipe", nominalMm: 4 * IN, material: "pvc" };
const DUCT12: RunSize = { shape: "rect", width: 12 * IN, height: 12 * IN };
const DUCT8R: RunSize = { shape: "round", diameter: 8 * IN };

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  const d = withPackSet(ALL_PACKS, () =>
    withUpgradePolicy(
      () => true,
      () =>
        planCommit(
          model,
          [],
          { idempotencyKey: `rat-${++seq}`, baseRevision: model.revision, actor: { id: "eng", name: "Eng", kind: "human" }, command },
          () => "2026-11-29T00:00:00.000Z",
        ),
    ),
  );
  if (!d.ok) throw new Error(`${command.type} failed: ${d.error.message}`);
  return d.model;
}

function emptyModel(): ModelState {
  const m: ModelState = { modelId: "rat", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
}

describe("legalRunAngles, effectiveSnapHeadings & snapRouteWaypoint (pipes, ducts, conduit)", () => {
  it("computes legal headings for pipe (discrete), duct (arbitrary up to 135°), and conduit (arbitrary up to 90°)", () => {
    const pipeBare = legalRunAngles({ domain: "pipe", systemKind: "domestic_cold_water", size: PIPE2 });
    expect(pipeBare.allowsAnyAngle).toBe(false);
    expect(pipeBare.turnAnglesDeg).toContain(45);
    expect(pipeBare.turnAnglesDeg).toContain(90);
    expect(pipeBare.planStepsDeg.length).toBeGreaterThan(0);

    const pipeWithPacks = withPackSet(ALL_PACKS, () => legalRunAngles({ domain: "pipe", systemKind: "domestic_cold_water", size: PIPE2 }));
    expect(pipeWithPacks.allowsAnyAngle).toBe(false);
    expect(pipeWithPacks.turnAnglesDeg).toContain(45);
    expect(pipeWithPacks.turnAnglesDeg).toContain(90);

    const ductLegal = legalRunAngles({ domain: "duct", systemKind: "supply_air", size: DUCT12 });
    expect(ductLegal.allowsAnyAngle).toBe(true);
    expect(ductLegal.maxTurnDeg).toBe(135);

    const ductDiscrete = legalRunAngles({ domain: "duct", systemKind: "supply_air", size: DUCT12, discreteTurnAngles: [45, 90] });
    expect(ductDiscrete.allowsAnyAngle).toBe(false);
    expect(ductDiscrete.turnAnglesDeg).toEqual([45, 90]);

    // Conduit bends are made to any angle up to 90° (the Electrical add-on's field bend).
    const conduitLegal = withPackSet(ALL_PACKS, () => legalRunAngles({ domain: "conduit" }));
    expect(conduitLegal.allowsAnyAngle).toBe(true);
    expect(conduitLegal.maxTurnDeg).toBe(90);
    expect(effectiveSnapHeadings(conduitLegal, "free")).toBeNull();
    expect(effectiveSnapHeadings(conduitLegal, "90")).toEqual([0, 90, 180, 270]);
  });

  it("never emits an illegal 209° or 74° pipe heading even in 'free' ('Any angle') mode", () => {
    const pipeLegal = withPackSet(ALL_PACKS, () => legalRunAngles({ domain: "pipe", systemKind: "domestic_cold_water", size: PIPE2 }));
    expect(effectiveSnapHeadings(pipeLegal, "free")).not.toBeNull();

    const from = { x: 1000, y: 1000 };
    // Raw pointers at 209°, 74°, 201° (exact huddle failure angles)
    for (const badDeg of [209, 74, 201, 13, 127]) {
      const rad = (badDeg * Math.PI) / 180;
      const raw = { x: from.x + Math.cos(rad) * 2000, y: from.y + Math.sin(rad) * 2000 };
      for (const mode of ["90", "45", "snap", "free"] as const) {
        const res = snapRouteWaypoint({ from, raw, legal: pipeLegal, mode, gridMm: 25.4 });
        expect(res.points.length).toBeGreaterThanOrEqual(1);
        const pt = res.points[0]!;
        const v = { x: pt.x - from.x, y: pt.y - from.y, z: 0 };
        expect(ductLegPlanIssue(0, v, true, pipeLegal.turnAnglesDeg)).toBeNull();
        // Verify real kernel route_run accepts it cleanly
        const runRes = withPackSet(ALL_PACKS, () =>
          executeCommand(emptyModel(), {
            type: "route_run",
            idPrefix: `p-${badDeg}-${mode}`,
            levelId: "lvl-1",
            domain: "pipe",
            size: PIPE2,
            elevationMm: 8 * FT,
            system: CW,
            points: [from, ...res.points],
          }),
        );
        expect(runRes.ok).toBe(true);
      }
    }
  });

  it("keeps discrete pipe legs legal on skewed work frames (non-legal building angle)", () => {
    const pipeLegal = legalRunAngles({ domain: "pipe", systemKind: "domestic_cold_water", size: PIPE2 });
    const from = { x: 0, y: 0 };
    const raw = { x: 2000, y: 600 };
    const res = snapRouteWaypoint({ from, raw, legal: pipeLegal, mode: "90", gridMm: 25.4, workFrameDeg: 17 });
    const pt = res.points[0]!;
    expect(ductLegPlanIssue(0, { x: pt.x - from.x, y: pt.y - from.y, z: 0 }, true, pipeLegal.turnAnglesDeg)).toBeNull();
  });

  it("allows ducts at arbitrary headings in 'free' mode while snapping in '90' and '45' modes", () => {
    const ductLegal = legalRunAngles({ domain: "duct", systemKind: "supply_air", size: DUCT8R });
    const from = { x: 0, y: 0 };
    const rad = (209 * Math.PI) / 180;
    const raw = { x: Math.cos(rad) * 2000, y: Math.sin(rad) * 2000 };

    const freeRes = snapRouteWaypoint({ from, raw, legal: ductLegal, mode: "free", gridMm: 0 });
    expect(freeRes.headingDeg).toBeCloseTo(209, 0);
    const execFree = withPackSet(ALL_PACKS, () =>
      executeCommand(emptyModel(), {
        type: "route_run",
        idPrefix: "d-free",
        levelId: "lvl-1",
        domain: "duct",
        size: DUCT8R,
        elevationMm: 10 * FT,
        system: SA,
        points: [from, ...freeRes.points],
      }),
    );
    expect(execFree.ok).toBe(true);

    const orthoRes = snapRouteWaypoint({ from, raw, legal: ductLegal, mode: "90", gridMm: 25.4 });
    expect(orthoRes.headingDeg).toBe(180);
  });

  it("auto-bends a clean 2-leg L-route when leaving a branch takeoff or connector off-axis (pipes & ducts)", () => {
    // Trunk runs east-west at y = 0; branch leaves north (0, +1) from (2000, 0) toward diagonal cursor (3500, 1200)
    const pipeLegal = legalRunAngles({ domain: "pipe", systemKind: "domestic_cold_water", size: PIPE2 });
    let m = commit(emptyModel(), {
      type: "route_run",
      idPrefix: "trunk",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      elevationMm: 8 * FT,
      system: CW,
      points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }],
    });

    const solved = snapRouteWaypoint({
      from: { x: 2000, y: 0 },
      raw: { x: 3500, y: 1200 },
      legal: pipeLegal,
      mode: "45",
      gridMm: 25.4,
      incomingDir: { x: 0, y: 1 },
      mustLeaveAlongIncoming: true,
      autoLRoute: "when_blocked",
      minLegMm: 152.4,
    });
    expect(solved.autoBent).toBe(true);
    expect(solved.points).toHaveLength(2);
    // Leg 1 leaves strictly perpendicular (+Y) from (2000, 0), leg 2 turns 90° east
    expect(solved.points[0]!.x).toBeCloseTo(2000, 1);
    expect(solved.points[0]!.y).toBeGreaterThan(1000);
    expect(solved.points[1]!.x).toBeGreaterThan(3000);

    m = commit(m, {
      type: "route_run",
      idPrefix: "br",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      elevationMm: 8 * FT,
      system: CW,
      from: { kind: "run_branch", segmentId: "trunk-s1" },
      points: [{ x: 2000, y: 0 }, ...solved.points],
    });
    expect(validateModel(m)).toEqual([]);
  });

  it("supports optional 2-leg orthogonal L-route fallback for off-axis clicks in 90° mode", () => {
    const pipeLegal = legalRunAngles({ domain: "pipe", systemKind: "domestic_cold_water", size: PIPE2 });
    const res = snapRouteWaypoint({
      from: { x: 0, y: 0 },
      raw: { x: 1800, y: 1200 },
      legal: pipeLegal,
      mode: "90",
      gridMm: 25.4,
      autoLRoute: "off_axis",
      minLegMm: 152.4,
    });
    expect(res.autoBent).toBe(true);
    expect(res.points).toHaveLength(2);
    const m = commit(emptyModel(), {
      type: "route_run",
      idPrefix: "lroute",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      elevationMm: 8 * FT,
      system: CW,
      points: [{ x: 0, y: 0 }, ...res.points],
    });
    expect(validateModel(m)).toEqual([]);
  });

  it("planOrthogonalLRoute builds clean L-bends and Z-jogs for target arrival", () => {
    // Arriving from (0, 0) into a horizontal east-west trunk's north side at (2000, 1200) -> outward = (0, -1)
    const arrival = planOrthogonalLRoute({
      from: { x: 0, y: 0 },
      to: { x: 2000, y: 1200 },
      endDir: { x: 0, y: -1 },
      minLegMm: 152.4,
    });
    expect(arrival).toEqual([{ x: 2000, y: 0 }, { x: 2000, y: 1200 }]);

    // Preventing illegal 135° single-elbow turns on 45/90 pipe
    const pipe45 = legalRunAngles({ domain: "pipe", discreteTurnAngles: [45, 90] });
    expect(isLegalTurnAngle(pipe45, 90)).toBe(true);
    expect(isLegalTurnAngle(pipe45, 135)).toBe(false);
    const backTurn = snapRouteWaypoint({
      from: { x: 2000, y: 0 },
      raw: { x: 800, y: 1000 }, // 140° back-left from +X
      legal: pipe45,
      mode: "45",
      gridMm: 25.4,
      incomingDir: { x: 1, y: 0 },
      autoLRoute: "when_blocked",
      minLegMm: 152.4,
    });
    expect(backTurn.autoBent).toBe(true);
    expect(backTurn.points).toHaveLength(2);
  });
});

describe("elbow_to_tee ('+' extend on elbows) succeeds on short pipe & duct legs", () => {
  it("converts a 2\" copper elbow with a short 12\" branch leg into a valid tee (previously failed)", () => {
    let m = commit(emptyModel(), {
      type: "route_run",
      idPrefix: "p",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      elevationMm: 8 * FT,
      system: CW,
      points: [
        { x: 0, y: 0 },
        { x: 6 * FT, y: 0 },
        { x: 6 * FT, y: 12 * IN }, // short 12" leg!
      ],
    });
    const elbow = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow")!;
    const through = elbow.ports.find((p) => p.link?.elementId === "p-s1")!;
    m = commit(m, { type: "elbow_to_tee", fittingId: elbow.id, through: through.id, idPrefix: "tee" });
    expect(m.elements[elbow.id]).toBeUndefined();
    const tee = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.host?.segmentId === "p-s1");
    expect(tee?.fittingType).toBe("tee");
    const trunk = m.elements["p-s1"] as RunSegment;
    expect(trunk.end.x).toBeGreaterThan(6 * FT);
    expect(trunk.links.end).toBeUndefined();
    expect(validateModel(m)).toEqual([]);
  });

  it("converts a 12\"x12\" same-size supply duct elbow with a 3.5 ft branch leg into a valid tap/tee", () => {
    let m = commit(emptyModel(), {
      type: "route_run",
      idPrefix: "d",
      levelId: "lvl-1",
      domain: "duct",
      size: DUCT12,
      elevationMm: 10 * FT,
      system: SA,
      points: [
        { x: 0, y: 0 },
        { x: 10 * FT, y: 0 },
        { x: 10 * FT, y: 3.5 * FT },
      ],
    });
    const elbow = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow")!;
    const through = elbow.ports.find((p) => p.link?.elementId === "d-s1")!;
    m = commit(m, { type: "elbow_to_tee", fittingId: elbow.id, through: through.id, idPrefix: "dtee" });
    expect(m.elements[elbow.id]).toBeUndefined();
    expect(Object.values(m.elements).some((e) => e.kind === "run_fitting" && e.host?.segmentId === "d-s1")).toBe(true);
    expect(validateModel(m)).toEqual([]);
  });

  it("keeps gravity drain uphill refusal intact while allowing valid drain + stack-base elbow_to_tee", () => {
    let m = commit(emptyModel(), {
      type: "route_run",
      idPrefix: "s",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC4,
      elevationMm: 8 * FT,
      system: SAN,
      points: [
        { x: 0, y: 0, elevationMm: -2 * FT },
        { x: 15 * FT, y: 0 },
      ],
    });
    const elbow = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow")!;
    const drainPort = elbow.ports.find((p) => Math.abs(p.direction.z) < 0.1)!;
    m = withUpgradePolicy(
      (f) => f === ROUTING_TAP_FACES_FEATURE,
      () => commit(m, { type: "elbow_to_tee", fittingId: elbow.id, through: drainPort.id, idPrefix: "stee", face: "top" }),
    );
    expect(validateModel(m)).toEqual([]);
  });
});

describe("explicit riser vertices", () => {
  const points = [
    { x: 0, y: 0, elevationMm: 200 }, { x: 0, y: 0, elevationMm: 650 },
    { x: 63.5, y: 0, elevationMm: 886.985 }, { x: 63.5, y: 0, elevationMm: 1750 },
  ];
  const path = {
    type: "route_run", idPrefix: "shallow", levelId: "lvl-1", domain: "conduit",
    size: { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" },
    system: { id: "riser", kind: "power" }, elevationMm: 200, riseStyle: "vertices", points,
  } as const;
  it("makes two 15 degree bends on a plumb run instead of a short horizontal leg", () => {
    const m = commit(emptyModel(), path);
    const mid = m.elements["shallow-s2"] as RunSegment;
    expect(mid.start).toEqual({ x: 0, y: 0, z: 650 });
    expect(mid.end).toEqual({ x: 63.5, y: 0, z: 886.985 });
    for (const id of ["shallow-f1", "shallow-f2"]) expect(m.elements[id]).toMatchObject({ family: "conduit.bend", angleDeg: 15 });
    expect(m.elements["shallow-s4"]).toBeUndefined();
  });
  it("supports round duct and leaves the default, shortest straight and discrete fittings alone", () => {
    const m = commit(emptyModel(), { ...path, domain: "duct", system: SA, size: DUCT8R });
    expect(m.elements["shallow-f1"]).toMatchObject({ angleDeg: 15 });
    expect(() => commit(emptyModel(), { ...path, riseStyle: "vertical" })).toThrow(/shortest straight/);
    expect(() => commit(emptyModel(), { ...path, points: [...points.slice(0, 2), { x: 25, y: 0, elevationMm: 675 }] })).toThrow(/shortest straight/);
    expect(() => commit(emptyModel(), { ...path, domain: "pipe", size: PIPE2, system: CW })).toThrow(/any.angle/);
    expect(() => commit(emptyModel(), { ...path, points: [...points, { x: 100, y: 0 }] })).toThrow(/height/);
    expect(() => commit(emptyModel(), { ...path, points: [...points.slice(0, 2), { x: 400, y: 0, elevationMm: 250 }] })).toThrow(/at most/);
  });
});
