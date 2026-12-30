/**
 * @jest-environment node
 *
 * Per-point `riseStyle` on `route_run` (#1278):
 * A route can mix height-change styles (e.g. a 45° drop under a beam and a
 * vertical rise into a stack) in one continuous `route_run` by setting
 * `points[i].riseStyle` (`"vertical" | "45" | "60" | "22.5"`).
 * Absent: falls back to the route's `riseStyle` (default `"vertical"`).
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  canonicalJson,
  commandSchema,
  planCommit,
  slopeInPerFt,
  validateModel,
  type Changeset,
  type Command,
  type CommandRequest,
  type ModelState,
  type RunFitting,
  type RunSegment,
} from "../src";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";

installFirstPartyAddOns();

const FT = 304.8;
const IN = 25.4;
const NOW = () => "2026-12-30T00:00:00.000Z";
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air 1" };
const RECT_DUCT = { shape: "rect" as const, width: 12 * IN, height: 8 * IN };
const ROUND_DUCT = { shape: "round" as const, diameter: 10 * IN };
const PVC_DRAIN = { shape: "pipe" as const, nominalMm: 3 * IN, material: "pvc" as const };
const COPPER_CW = { shape: "pipe" as const, nominalMm: 1 * IN, material: "copper" as const };
const EMT_CONDUIT = { shape: "conduit" as const, tradeSizeMm: 0.75 * IN, conduitType: "emt" as const };

let counter = 0;
function submit(head: ModelState, command: Command, log: Changeset[]) {
  counter += 1;
  const req: CommandRequest = {
    idempotencyKey: `rprs-${counter}`,
    baseRevision: head.revision,
    actor: { id: "avery", name: "Avery", kind: "human" },
    command,
    clientSessionId: "tab",
  };
  return planCommit(head, [], req, NOW, log);
}

function build(commands: readonly Command[]): ModelState {
  let head: ModelState = {
    modelId: "route-point-rise-style",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const log: Changeset[] = [];
  for (const command of [{ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 } as Command, ...commands]) {
    const d = submit(head, command, log);
    if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
    expect(canonicalJson(applyChangeset(head, d.changeset))).toBe(canonicalJson(d.model));
    head = d.model;
    log.push(d.changeset);
  }
  expect(validateModel(head)).toEqual([]);
  return head;
}

const segmentsOf = (m: ModelState, prefix: string): RunSegment[] =>
  Object.values(m.elements)
    .filter((el): el is RunSegment => el.kind === "run_segment" && el.id.startsWith(`${prefix}-s`))
    .sort((a, b) => Number(a.id.slice(prefix.length + 2)) - Number(b.id.slice(prefix.length + 2)));

const elbowsOf = (m: ModelState, prefix: string): RunFitting[] =>
  Object.values(m.elements)
    .filter((el): el is RunFitting => el.kind === "run_fitting" && el.fittingType === "elbow" && el.id.startsWith(`${prefix}-f`))
    .sort((a, b) => Number(a.id.slice(prefix.length + 2)) - Number(b.id.slice(prefix.length + 2)));

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const pt3 = (x: number, y: number, z: number) => ({ x: r3(x), y: r3(y), z: r3(z) });

describe("route_run per-point riseStyle (#1278)", () => {
  it("mixes a 45° drop under a beam and a vertical rise on one rectangular duct route", () => {
    const m = build([
      {
        type: "route_run",
        idPrefix: "sa",
        levelId: "lvl-1",
        domain: "duct",
        size: RECT_DUCT,
        elevationMm: 10 * FT,
        system: SA,
        points: [
          { x: 0, y: 0 },
          { x: 8 * FT, y: 0, elevationMm: 8 * FT, riseStyle: "45" },
          { x: 18 * FT, y: 0, elevationMm: 14 * FT },
          { x: 26 * FT, y: 0 },
        ],
      },
    ]);
    const segs = segmentsOf(m, "sa");
    expect(segs).toHaveLength(5);
    // Leg 1: level at 10' from x=0 to x=8'
    expect(segs[0]?.start).toEqual(pt3(0, 0, 10 * FT));
    expect(segs[0]?.end).toEqual(pt3(8 * FT, 0, 10 * FT));
    // Leg 2: 45° drop of 2' over 2' of plan run (x=8' -> 10', z=10' -> 8')
    expect(segs[1]?.start).toEqual(pt3(8 * FT, 0, 10 * FT));
    expect(segs[1]?.end.x).toBeCloseTo(10 * FT, 2);
    expect(segs[1]?.end.z).toBeCloseTo(8 * FT, 2);
    // Leg 3: level at 8' from x=10' to x=18'
    expect(segs[2]?.end).toEqual(pt3(18 * FT, 0, 8 * FT));
    // Leg 4: plumb vertical rise at x=18' from z=8' to z=14'
    expect(segs[3]?.start).toEqual(pt3(18 * FT, 0, 8 * FT));
    expect(segs[3]?.end).toEqual(pt3(18 * FT, 0, 14 * FT));
    // Leg 5: level at 14' from x=18' to x=26'
    expect(segs[4]?.end).toEqual(pt3(26 * FT, 0, 14 * FT));
    expect(elbowsOf(m, "sa").map((e) => e.angleDeg)).toEqual([45, 45, 90, 90]);
  });

  it("lets a point override route riseStyle: \"45\" back to \"vertical\" at the final point", () => {
    const m = build([
      {
        type: "route_run",
        idPrefix: "stack",
        levelId: "lvl-1",
        domain: "duct",
        size: ROUND_DUCT,
        elevationMm: 10 * FT,
        riseStyle: "45",
        system: SA,
        points: [
          { x: 0, y: 0 },
          { x: 8 * FT, y: 0, elevationMm: 8 * FT }, // inherits route "45"
          { x: 18 * FT, y: 0, elevationMm: 16 * FT, riseStyle: "vertical" }, // overrides to plumb vertical stack
        ],
      },
    ]);
    const segs = segmentsOf(m, "stack");
    expect(segs).toHaveLength(4);
    expect(segs[1]?.end.x).toBeCloseTo(10 * FT, 2);
    expect(segs[1]?.end.z).toBeCloseTo(8 * FT, 2);
    expect(segs[3]?.start).toEqual(pt3(18 * FT, 0, 8 * FT));
    expect(segs[3]?.end).toEqual(pt3(18 * FT, 0, 16 * FT));
    expect(elbowsOf(m, "stack").map((e) => e.angleDeg)).toEqual([45, 45, 90]);
  });

  it("combines 22.5°, 45°, 60°, and vertical height changes on one PVC DWV drain and preserves grade", () => {
    const m = build([
      {
        type: "route_run",
        idPrefix: "san",
        levelId: "lvl-1",
        domain: "pipe",
        size: PVC_DRAIN,
        elevationMm: 14 * FT,
        slopeInPerFt: 0.25,
        system: { id: "sys-san", kind: "sanitary", name: "Sanitary" },
        points: [
          { x: 0, y: 0 },
          { x: 4 * FT, y: 0, elevationMm: 12 * FT, riseStyle: "22.5" },
          { x: 14 * FT, y: 0, elevationMm: 10 * FT, riseStyle: "45" },
          { x: 22 * FT, y: 0, elevationMm: 7 * FT, riseStyle: "60" },
          { x: 30 * FT, y: 0, elevationMm: 2 * FT, riseStyle: "vertical" },
        ],
      },
    ]);
    const segs = segmentsOf(m, "san");
    // Level, 22.5° drop, level, 45° drop, level, 60° drop, level, vertical drop = 8 segments
    expect(segs).toHaveLength(8);
    expect(elbowsOf(m, "san").map((e) => e.angleDeg)).toEqual([22.5, 22.5, 45, 45, 60, 60, 90]);
    // Every graded level leg keeps its 1/4 in/ft slope.
    for (const idx of [0, 2, 4, 6]) {
      const seg = segs[idx];
      if (!seg) throw new Error(`missing segment ${idx}`);
      expect(slopeInPerFt(seg)).toBeCloseTo(0.25, 2);
      expect(seg.start.z).toBeGreaterThan(seg.end.z);
    }
  });

  it("works on EMT conduit with mixed 22.5°, 60°, and vertical offsets", () => {
    const m = build([
      {
        type: "route_run",
        idPrefix: "emt",
        levelId: "lvl-1",
        domain: "conduit",
        size: EMT_CONDUIT,
        elevationMm: 8 * FT,
        system: { id: "pwr-1", kind: "power", name: "Power" },
        points: [
          { x: 0, y: 0 },
          { x: 4 * FT, y: 0, elevationMm: 9 * FT, riseStyle: "22.5" },
          { x: 12 * FT, y: 0, elevationMm: 11 * FT, riseStyle: "60" },
          { x: 20 * FT, y: 0, elevationMm: 14 * FT, riseStyle: "vertical" },
        ],
      },
    ]);
    expect(elbowsOf(m, "emt").map((e) => e.angleDeg)).toEqual([22.5, 22.5, 60, 60, 90]);
  });

  it("works on copper water pipe and respects per-point fitting together with per-point riseStyle", () => {
    const m = build([
      {
        type: "route_run",
        idPrefix: "cw",
        levelId: "lvl-1",
        domain: "pipe",
        size: COPPER_CW,
        elevationMm: 10 * FT,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "DCW" },
        points: [
          { x: 0, y: 0 },
          { x: 6 * FT, y: 0, elevationMm: 8 * FT, riseStyle: "45" },
          { x: 14 * FT, y: 0, elevationMm: 12 * FT, riseStyle: "vertical", fitting: { family: "pipe.water.elbow_90_lr" } },
          { x: 20 * FT, y: 0 },
        ],
      },
    ]);
    const bends = elbowsOf(m, "cw");
    expect(bends.map((e) => e.angleDeg)).toEqual([45, 45, 90, 90]);
    expect(bends[2]?.family).toBe("pipe.water.elbow_90_lr");
    expect(bends[3]?.family).toBe("pipe.water.elbow_90_lr");
  });

  it("falls back identically to the route riseStyle when points[i].riseStyle is absent", () => {
    const route = (riseStyle?: "vertical" | "45"): Command => ({
      type: "route_run",
      idPrefix: "fb",
      levelId: "lvl-1",
      domain: "duct",
      size: ROUND_DUCT,
      elevationMm: 10 * FT,
      system: SA,
      ...(riseStyle ? { riseStyle } : {}),
      points: [
        { x: 0, y: 0 },
        { x: 8 * FT, y: 0, elevationMm: 14 * FT },
        { x: 20 * FT, y: 0 },
      ],
    });
    const implicitVert = build([route()]);
    const explicitVert = build([route("vertical")]);
    expect(canonicalJson(implicitVert)).toBe(canonicalJson(explicitVert));
    expect(elbowsOf(build([route("45")]), "fb").map((e) => e.angleDeg)).toEqual([45, 45]);
  });

  it("refuses invalid riseStyle values at schema validation", () => {
    for (const bad of ["30", "vertices", "90", ""]) {
      const parsed = commandSchema.safeParse({
        type: "route_run",
        idPrefix: "bad",
        levelId: "lvl-1",
        domain: "duct",
        size: ROUND_DUCT,
        elevationMm: 10 * FT,
        system: SA,
        points: [
          { x: 0, y: 0 },
          { x: 8 * FT, y: 0, elevationMm: 8 * FT, riseStyle: bad },
          { x: 18 * FT, y: 0 },
        ],
      });
      expect(parsed.success).toBe(false);
    }
  });

  it("refuses points[i].riseStyle without a height, with route riseStyle vertices, unsupported pipe slope, or too little run", () => {
    const head = build([]);

    // No elevationMm on the point that sets riseStyle
    const noHeight = submit(head, {
      type: "route_run",
      idPrefix: "nh",
      levelId: "lvl-1",
      domain: "duct",
      size: ROUND_DUCT,
      elevationMm: 10 * FT,
      system: SA,
      points: [
        { x: 0, y: 0 },
        { x: 8 * FT, y: 0, elevationMm: 8 * FT },
        { x: 18 * FT, y: 0, riseStyle: "45" },
      ],
    }, []);
    expect(noHeight.ok).toBe(false);
    if (!noHeight.ok) expect(noHeight.error.message).toMatch(/Point 3 sets riseStyle without a height/);

    // Combined with route riseStyle: "vertices"
    const withVertices = submit(head, {
      type: "route_run",
      idPrefix: "vx",
      levelId: "lvl-1",
      domain: "conduit",
      size: EMT_CONDUIT,
      elevationMm: 200,
      riseStyle: "vertices",
      system: { id: "pwr", kind: "power" },
      points: [
        { x: 0, y: 0, elevationMm: 200 },
        { x: 0, y: 0, elevationMm: 800, riseStyle: "45" },
      ],
    }, []);
    expect(withVertices.ok).toBe(false);
    if (!withVertices.ok) expect(withVertices.error.message).toMatch(/riseStyle "vertices"/);

    // Unsupported pipe slope (60° on copper water pipe)
    const unsupportedPipe = submit(head, {
      type: "route_run",
      idPrefix: "cu60",
      levelId: "lvl-1",
      domain: "pipe",
      size: COPPER_CW,
      elevationMm: 10 * FT,
      system: { id: "cw", kind: "domestic_cold_water" },
      points: [
        { x: 0, y: 0 },
        { x: 8 * FT, y: 0, elevationMm: 8 * FT, riseStyle: "60" },
        { x: 18 * FT, y: 0 },
      ],
    }, []);
    expect(unsupportedPipe.ok).toBe(false);
    if (!unsupportedPipe.ok) expect(unsupportedPipe.error.message).toMatch(/can't rise or drop on a 60° slope/);

    // Sloped rise at last point with no point after it
    const noNext = submit(head, {
      type: "route_run",
      idPrefix: "nn",
      levelId: "lvl-1",
      domain: "duct",
      size: ROUND_DUCT,
      elevationMm: 10 * FT,
      system: SA,
      points: [
        { x: 0, y: 0 },
        { x: 8 * FT, y: 0, elevationMm: 12 * FT, riseStyle: "45" },
      ],
    }, []);
    expect(noNext.ok).toBe(false);
    if (!noNext.ok) expect(noNext.error.message).toMatch(/point 2 needs a point after it to slope towards/);

    // Insufficient run before the next point
    const shortRun = submit(head, {
      type: "route_run",
      idPrefix: "sr",
      levelId: "lvl-1",
      domain: "duct",
      size: ROUND_DUCT,
      elevationMm: 10 * FT,
      system: SA,
      points: [
        { x: 0, y: 0 },
        { x: 8 * FT, y: 0, elevationMm: 14 * FT, riseStyle: "45" },
        { x: 10 * FT, y: 0 },
      ],
    }, []);
    expect(shortRun.ok).toBe(false);
    if (!shortRun.ok) {
      expect(shortRun.error.code).toBe("min_straight_length");
      expect(shortRun.error.message).toMatch(/A 45° rise of 4'-0" at point 2 needs 4'-0" of run/);
    }
  });
});
