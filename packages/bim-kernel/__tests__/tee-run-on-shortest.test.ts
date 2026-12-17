/**
 * @jest-environment node
 *
 * `elbow_to_tee` with `runOn: "shortest"` (feature `routing:tee_run_on`): an
 * elbow on a riser's top, where the riser turns into a level arm, becomes the
 * system's tee with the riser running on only as far as a branch has to stay
 * from a run's end (100 mm for this 2 in. pipe). A connector facing down close above the
 * corner is then reached straight up from the riser's new open top. Without
 * `runOn` the riser runs on a straight piece past the branch (~175 mm for
 * 2 in. pipe), as before.
 *
 * An older model server (no `routing:tee_run_on`) is refused in words, and a
 * connector below the riser's new top is refused with both heights.
 */
import { DEFAULT_SETTINGS, ROUTING_TEE_RUN_ON_FEATURE, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type RunFitting, type RunSegment, type RunSize } from "../src";
import { segmentCutback } from "../src/routing/fittings/geometry";
import { noRoomForTakeoffWords } from "../src/routing/connect-commands";
import { hostedPipeLayout } from "../src/routing/pipe/run-checks";

const IN = 25.4;
const FT = 304.8;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SYS = { id: "vent-1", kind: "vent" as const, name: "Vent" };
/** Where the riser turns into its arm. */
const CORNER = 2 * FT;

const VALVE: PartTypeDefinition = {
  familyName: "Valve",
  typeName: "1½ in.",
  category: "generic",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [{ id: "vent_in", label: "Vent inlet", domain: "pipe", systemKind: "vent", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 1.5 * IN, flowDirection: "in" }],
  geometry: [{ kind: "box", center: [0, 0, 40], size: [80, 80, 80] }],
  symbol: [{ kind: "circle", center: [0, 0], radius: 40 }],
  source: { kind: "builtin", libraryVersion: "test" },
};

const all = () => true;
const run = (m: ModelState, c: Command, policy: (f: string) => boolean = all) => withUpgradePolicy(policy, () => executeCommand(m, c));
function commit(m: ModelState, c: Command, policy: (f: string) => boolean = all): ModelState {
  const r = run(m, c, policy);
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return r.model;
}

/** A 2 in. riser from 1 ft up to `CORNER`, turning into a 2 ft level arm; a valve straight above the corner, `gapIn` up. */
function riserWithArm(gapIn: number): { m: ModelState; elbow: RunFitting } {
  let m: ModelState = { modelId: "tee-run-on", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "route_run", idPrefix: "r", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: FT, system: SYS, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: CORNER }, { x: 2 * FT, y: 0 }] });
  m = commit(m, { type: "place_part", partId: "aav-1", typeId: "pt-valve", partType: VALVE, levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: CORNER + gapIn * IN, rotationDeg: 0, mark: "AAV-1", values: {} });
  const elbow = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow");
  if (!elbow) throw new Error("no elbow");
  return { m, elbow };
}
const riserPort = (elbow: RunFitting) => elbow.ports.find((p) => p.link?.elementId === "r-s1")?.id ?? "";
const toTee = (elbow: RunFitting, runOn?: "shortest"): Command => ({ type: "elbow_to_tee", fittingId: elbow.id, through: riserPort(elbow), idPrefix: "t", ...(runOn ? { runOn } : {}) });
const upIntoValve: Command = { type: "route_run", idPrefix: "v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), system: SYS, from: { kind: "run_end", elementId: "r-s1", port: "end" }, to: { kind: "part", partId: "aav-1", connectorId: "vent_in" }, points: [] };

describe("elbow_to_tee runOn: \"shortest\" on a riser's top", () => {
  it("runs the riser on 100 mm past the corner, and a valve 6 in. above the corner is reached straight up", () => {
    const { m, elbow } = riserWithArm(6);
    const teed = commit(m, toTee(elbow, "shortest"));
    const riser = teed.elements["r-s1"] as RunSegment;
    expect(riser.end).toMatchObject({ x: 0, y: 0 });
    expect(riser.end.z - CORNER).toBeCloseTo(100, 3);
    // The arm leaves the riser as a branch on the system's tee, at the corner.
    const tee = Object.values(teed.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.host?.segmentId === "r-s1");
    expect(tee?.host?.s).toBeCloseTo(CORNER - FT, 3);
    expect(teed.elements[elbow.id]).toBeUndefined();
    const done = commit(teed, upIntoValve);
    expect(done.elements["v-s1"]).toMatchObject({ start: { x: 0, y: 0, z: CORNER + 100 }, end: { x: 0, y: 0, z: CORNER + 6 * IN }, links: { end: { elementId: "aav-1", port: "vent_in" } } });
    expect(done.elements["v-f1"]).toMatchObject({ fittingType: "transition" });
    expect(validateModel(done)).toEqual([]);
  });

  it("clears a large riser's tee body when it extends beyond the 100 mm end clearance", () => {
    let m: ModelState = { modelId: "large-tee", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    const corner = 8 * FT;
    m = commit(m, { type: "route_run", idPrefix: "r", levelId: "lvl-1", domain: "pipe", size: PVC(6), elevationMm: FT, system: SYS, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: corner }, { x: 8 * FT, y: 0 }] });
    const elbow = m.elements["r-f1"];
    if (elbow?.kind !== "run_fitting" || elbow.fittingType !== "elbow") throw new Error("missing riser elbow");
    const teed = commit(m, toTee(elbow, "shortest"));
    const riser = teed.elements["r-s1"] as RunSegment;
    const { spans } = hostedPipeLayout(teed.elements, riser);
    expect(spans).toHaveLength(1);
    const [tee] = spans;
    if (!tee) throw new Error("missing hosted tee");
    expect(tee.s).toBeCloseTo(corner - FT, 3);
    expect(tee.half).toBeGreaterThan(100);
    const arm = m.elements["r-s2"] as RunSegment;
    const branch = teed.elements["t-b-s1"] as RunSegment;
    expect(Math.abs(branch.end.x - branch.start.x)).toBeGreaterThanOrEqual(segmentCutback(m.elements, arm, "start"));
    expect(riser.end.z - corner).toBeCloseTo(tee.half, 2);
    expect(teed.elements[elbow.id]).toBeUndefined();
    expect(validateModel(teed)).toEqual([]);
  });

  it.each([false, true])("keeps a pitched 6 in. sanitary arm on its corner when replacing the elbow (arm first: %s)", (armFirst) => {
    let m: ModelState = { modelId: "pitched-tee", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    const points = [{ x: 0, y: 0, elevationMm: FT }, { x: 0, y: 0, elevationMm: 8 * FT }, { x: 9 * FT, y: 0, elevationMm: 8 * FT }];
    if (armFirst) points.reverse();
    const system = { id: "san", kind: "sanitary" as const, name: "Sanitary" };
    m = commit(m, { type: "route_run", idPrefix: "r", levelId: "lvl-1", domain: "pipe", size: PVC(6), elevationMm: armFirst ? 8 * FT : FT, system, points, flow: armFirst ? "with_points" : "against_points", slopeInPerFt: 0.25 });
    const elbow = m.elements["r-f1"];
    if (elbow?.kind !== "run_fitting") throw new Error("missing riser elbow");
    const riserId = armFirst ? "r-s2" : "r-s1";
    const through = elbow.ports.find((p) => p.link?.elementId === riserId)?.id ?? "";
    const teed = commit(m, { type: "elbow_to_tee", fittingId: elbow.id, through, idPrefix: "t", runOn: "shortest" });
    const riser = teed.elements[riserId] as RunSegment;
    const { spans } = hostedPipeLayout(teed.elements, riser);
    const [span] = spans;
    if (!span) throw new Error("missing hosted tee");
    const tee = teed.elements[span.id];
    if (tee?.kind !== "run_fitting") throw new Error("missing tee");
    expect(tee.family).toBe("dwv.sanitary_tee");
    expect(tee.position.z).toBeCloseTo(elbow.position.z, 2);
    expect(Math.max(riser.start.z, riser.end.z) - tee.position.z).toBeCloseTo(span.half, 2);
    expect(validateModel(teed)).toEqual([]);
  });

  it("leaves room for a 6 inch tee on a level run too", () => {
    let m: ModelState = { modelId: "level-tee", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    const corner = 8 * FT;
    m = commit(m, { type: "route_run", idPrefix: "r", levelId: "lvl-1", domain: "pipe", size: PVC(6), elevationMm: FT, system: SYS, points: [{ x: 0, y: 0 }, { x: corner, y: 0 }, { x: corner, y: 8 * FT }] });
    const elbow = m.elements["r-f1"];
    if (elbow?.kind !== "run_fitting" || elbow.fittingType !== "elbow") throw new Error("missing level elbow");
    const teed = commit(m, toTee(elbow, "shortest"));
    const trunk = teed.elements["r-s1"] as RunSegment;
    const { spans } = hostedPipeLayout(teed.elements, trunk);
    expect(spans).toHaveLength(1);
    const [tee] = spans;
    if (!tee) throw new Error("missing hosted tee");
    expect(tee.s).toBeCloseTo(corner, 3);
    expect(tee.half).toBeGreaterThan(100);
    expect(trunk.end.x - corner).toBeCloseTo(tee.half, 2);
    expect(validateModel(teed)).toEqual([]);
  });

  it("without runOn, the riser runs on a straight piece past the branch, as before", () => {
    const { m, elbow } = riserWithArm(6);
    const teed = commit(m, toTee(elbow));
    expect((teed.elements["r-s1"] as RunSegment).end.z - CORNER).toBeCloseTo(150 + 25.4, 3);
    // So the same valve sits below the riser's new top: refused, with both heights.
    const r = run(teed, upIntoValve);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/faces up, so AAV-1's vent inlet has to sit above it by at least the shortest straight piece; AAV-1's vent inlet is at 2'-6", 0'-0 \d+\/\d+" below the end of .* at 2'-6 \d+\/\d+"/);
  });

  it("refuses runOn in words on a model server that doesn't read it", () => {
    const { m, elbow } = riserWithArm(6);
    const r = run(m, toTee(elbow, "shortest"), (f) => f !== ROUTING_TEE_RUN_ON_FEATURE);
    expect(r).toMatchObject({ ok: false, error: { code: "unsupported_geometry", message: expect.stringMatching(/older version\. Leave out runOn/) } });
  });
});

describe("elbow_to_tee: a refusal for want of room says how much straight pipe is needed and how much there is", () => {
  it("states both lengths for a riser-top arm used up by its end fittings", () => {
    let m: ModelState = { modelId: "no-room", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    // An 11 in. arm off the riser's top, turning again at its far end: its two elbows take most of it.
    m = commit(m, { type: "route_run", idPrefix: "r", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: FT, system: SYS, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: CORNER }, { x: 11 * IN, y: 0 }, { x: 11 * IN, y: 2 * FT }] });
    const arm = m.elements["r-s2"] as RunSegment;
    const words = noRoomForTakeoffWords(m, arm, "start", 4 * IN);
    const match = /no room for the takeoff: it needs (.+) of straight pipe on the 2" PVC vent pipe from the corner and the leg has (.+) before the fitting at its far end\. Lengthen the leg by (.+), or choose a shorter fitting there/.exec(words);
    expect(match).not.toBeNull();
    // The leg has its length less the far elbow's take-out; the corner elbow goes, so its take-out counts.
    const have = 11 * IN - segmentCutback(m.elements, arm, "end");
    expect(have).toBeGreaterThan(0);
    expect(have).toBeLessThan(11 * IN);
    expect(match![1]).not.toBe(match![2]);
  });
});
