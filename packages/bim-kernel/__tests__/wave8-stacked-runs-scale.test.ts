/**
 * @jest-environment node
 *
 * Wave 8 (#1068): verifies O(N + G) spatial-grid part-clearance lookup in
 * `computePlanRunLayout`, multi-trade parity across pipe and conduit stacked
 * runs inside host walls, and linear scaling from 2,000 to 16,000 parts/groups.
 */
import { performance } from "node:perf_hooks";
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  type BimElement,
  type Level,
  type MepSystem,
  type ModelState,
  type PartInstance,
  type RunSegment,
  type RunSize,
  type Wall,
} from "../src";
import { buildStackedRunCalloutLines, computePlanRunLayout, type StackedRunLayoutInput } from "../src/drawing/stacked-runs";

const FT = 304.8;
const IN = 25.4;
const LEVEL_ID = asElementId("lvl-1");

function makeLevel(): Level {
  return {
    id: LEVEL_ID,
    version: 1,
    authoredRev: {},
    kind: "level",
    name: "Level 1",
    elevationMm: 0,
  };
}

function makeSystem(id: string, name: string, systemKind: MepSystem["systemKind"], domain: MepSystem["domain"]): MepSystem {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "mep_system",
    name,
    systemKind,
    domain,
  };
}

function makeWall(id: string, x0: number, y0: number, x1: number, y1: number, thickness = 6 * IN): Wall {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "wall",
    start: { x: x0, y: y0 },
    end: { x: x1, y: y1 },
    thickness,
    height: 10 * FT,
    wallType: "partition",
  };
}

function makePart(id: string, x: number, y: number): PartInstance {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "part",
    typeId: asElementId("pt-generic"),
    levelId: LEVEL_ID,
    position: { x, y },
    offsetMm: 0,
    rotationDeg: 0,
    mark: id,
    values: {},
  };
}

function makeRun(
  id: string,
  domain: RunSegment["domain"],
  systemId: string,
  size: RunSize,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z: number,
): RunSegment {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "run_segment",
    domain,
    systemId: asElementId(systemId),
    levelId: LEVEL_ID,
    start: { x: x0, y: y0, z },
    end: { x: x1, y: y1, z },
    size,
    links: {},
    branches: [],
    flow: 0,
  };
}

function buildLayoutInput(elements: Record<string, BimElement>, candidates: BimElement[], scale = 48): StackedRunLayoutInput {
  const model: ModelState = {
    modelId: "wave8-stacked-scale",
    revision: asRevision(1),
    elements,
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem: "imperial" },
  };
  return {
    model,
    scale,
    detail: "medium",
    ceiling: false,
    offsetStackedRuns: true,
    floor: 0,
    reached: new Map(),
    candidates,
    isIncluded: () => true,
    lookOf: () => ({ visible: true, detailLevel: "medium" }),
  };
}

function buildWallClusterWorkload(groupCount: number): {
  readonly input: StackedRunLayoutInput;
  readonly expectedSideBySegId: ReadonlyMap<string, 1 | -1>;
} {
  const elements: Record<string, BimElement> = { [LEVEL_ID]: makeLevel() };
  const sysA = makeSystem("sys-a", "CW-1", "domestic_cold_water", "pipe");
  const sysB = makeSystem("sys-b", "HW-1", "domestic_hot_water", "pipe");
  elements[sysA.id] = sysA;
  elements[sysB.id] = sysB;

  const candidates: BimElement[] = [];
  const expectedSideBySegId = new Map<string, 1 | -1>();

  const cols = Math.ceil(Math.sqrt(groupCount));
  const pitchX = 12 * FT;
  const pitchY = 12 * FT;
  const segLen = 6 * FT;
  const pipeA: RunSize = { shape: "pipe", nominalMm: 2 * IN, material: "copper" };
  const pipeB: RunSize = { shape: "pipe", nominalMm: 0.75 * IN, material: "copper" };

  for (let g = 0; g < groupCount; g++) {
    const cx = (g % cols) * pitchX;
    const cy = Math.floor(g / cols) * pitchY;
    const wall = makeWall(`w-${g}`, cx, cy, cx + segLen, cy);
    const rA = makeRun(`ra-${g}`, "pipe", sysA.id, pipeA, cx + 100, cy, cx + segLen - 100, cy, 600);
    const rB = makeRun(`rb-${g}`, "pipe", sysB.id, pipeB, cx + 100, cy, cx + segLen - 100, cy, 900);
    // Alternate blocking side (+Y vs -Y): if part is on +Y, runs must fan to -Y (-1); if part is on -Y, fan to +Y (+1).
    const blockPlus = g % 2 === 0;
    const partY = cy + (blockPlus ? 200 : -200);
    const part = makePart(`p-${g}`, cx + segLen / 2, partY);
    expectedSideBySegId.set(rA.id, blockPlus ? -1 : 1);
    expectedSideBySegId.set(rB.id, blockPlus ? -1 : 1);

    elements[wall.id] = wall;
    elements[rA.id] = rA;
    elements[rB.id] = rB;
    elements[part.id] = part;
    candidates.push(wall, rA, rB, part);
  }

  return { input: buildLayoutInput(elements, candidates), expectedSideBySegId };
}

describe("stacked-runs spatial part grid and multi-trade parity (#1068)", () => {
  it.each(["pipe", "conduit"] as const)("spaces nearly coincident %s lines from the highest run", (domain) => {
    const size: RunSize = domain === "pipe" ? { shape: "pipe", nominalMm: 20, material: "copper" } : { shape: "conduit", tradeSizeMm: 20, conduitType: "emt" };
    const run = (id: string, y: number, z: number) => makeRun(id, domain, id, size, 0, y, 3000, y, z);
    const stack = [run("low", 0, 520), run("middle", 0, 700), run("high", 72, 860)];
    const draw = (runs: RunSegment[]) => {
      const input = buildLayoutInput(Object.fromEntries(runs.map(r => [r.id, r])), runs, 48);
      const layout = computePlanRunLayout({ ...input, stackedRunSpacingMm: 3 });
      return {
        positions: runs.map(r => r.start.y + (layout.offsets.get(r.id)?.y ?? 0)),
        anchor: layout.groups[0]?.calloutAnchor.y,
      };
    };

    // One paper step is 144 mm. The high run is within the 85 mm grouping tolerance.
    expect(draw(stack)).toEqual({ positions: [216, -72, 72], anchor: -72 });
    expect(draw([...stack].reverse())).toEqual({ positions: [72, -72, 216], anchor: -72 });
    // The +144 slot would leave only 84 mm to this independent line.
    expect(draw([...stack, run("neighbor", 300, 800)])).toEqual({ positions: [-216, -72, 72, 300], anchor: -216 });
    expect(stack.map(r => r.start.y)).toEqual([0, 0, 72]);
  });

  it.each(["pipe", "conduit"] as const)("keeps a third stacked %s clear of an adjacent run", (domain) => {
    const size: RunSize = domain === "pipe" ? { shape: "pipe", nominalMm: 20, material: "copper" } : { shape: "conduit", tradeSizeMm: 20, conduitType: "emt" };
    const stack = [3050, 2800, 2550].map((z, i) => makeRun("stack-" + i, domain, "a", size, 0, 0, 0, 3000, z));
    const draw = (x: number, offsetStackedRuns = true, start = 0, opposite?: number, count = stack.length) => {
      const neighbors = opposite === undefined ? [x] : [x, opposite];
      const runs = [...stack.slice(0, count), ...neighbors.map((at, i) => makeRun("parallel-" + i, domain, "b", size, at, start, at, start + 3000, 2850))];
      const input = buildLayoutInput(Object.fromEntries(runs.map(r => [r.id, r])), runs, 50);
      const layout = computePlanRunLayout({
        ...input, detail: "fine", lookOf: () => ({ visible: true, singleLineBelowMm: 60 }),
        offsetStackedRuns, stackedRunSpacingMm: 3,
      });
      return runs.map(r => r.start.x + (layout.offsets.get(r.id)?.x ?? 0));
    };

    // At 1:50 one paper step projects to 150 mm. Only overlapping neighbors occupy space.
    expect(draw(150, false)).toEqual([0, 0, 0, 150]);
    expect(draw(150, true, 3500)).toEqual([0, -150, 150, 150]);
    expect(draw(150)).toEqual([0, -150, -300, 150]);
    expect(draw(-150)).toEqual([0, 150, 300, -150]);
    // A neighbour just beyond the last possible slot still needs one full step.
    expect(draw(-250, true, 0, undefined, 2)).toEqual([0, 150, -250]);
    expect(draw(250, true, 0, undefined, 2)).toEqual([0, -150, 250]);
    expect(draw(300, true, 0, -300)).toEqual([0, -150, 150, 300, -300]);

    // Neither side has a free slot. The compact fallback can still overlap
    // a neighbor, but must not fan through it or move either outside run.
    const pinched = draw(150, true, 0, -150);
    expect(pinched.slice(3)).toEqual([150, -150]);
    expect(pinched.slice(0, 3).every(x => Math.abs(x) <= 150)).toBe(true);
    expect(stack.map(r => r.start.x)).toEqual([0, 0, 0]);
  });

  it.each(["pipe", "conduit"] as const)("reserves the printed positions of the previous %s stack", (domain) => {
    const size: RunSize = domain === "pipe" ? { shape: "pipe", nominalMm: 20, material: "copper" } : { shape: "conduit", tradeSizeMm: 20, conduitType: "emt" };
    const stack = (system: string, x: number, count: number) => Array.from({ length: count }, (_, i) =>
      makeRun(system + i, domain, system, size, x, 0, x, 3000, 3050 - 250 * i));
    const printed = (runs: RunSegment[]) => {
      const input = buildLayoutInput(Object.fromEntries(runs.map(r => [r.id, r])), runs, 50);
      const layout = computePlanRunLayout({
        ...input, detail: "fine", lookOf: () => ({ visible: true, singleLineBelowMm: 60 }), stackedRunSpacingMm: 3,
      });
      return runs.map(r => r.start.x + (layout.offsets.get(r.id)?.x ?? 0));
    };
    // Both third members would otherwise occupy X = 150 mm.
    expect(printed([...stack("a", 0, 3), ...stack("b", 300, 3)])).toEqual([0, -150, 150, 300, 450, 600]);
    expect(printed([...stack("b", 300, 3), ...stack("a", 0, 3)])).toEqual([300, 450, 150, 0, -150, -300]);
    // The long stack's origin is outside the second stack's search band.
    expect(printed([...stack("a", 0, 13), ...stack("b", 1050, 2)]).slice(-2)).toEqual([1050, 1200]);
  });

  it("produces identical wall-clearance fan-out parity for pipe and conduit stacked runs", () => {
    const runScenario = (domain: "pipe" | "conduit", sizeA: RunSize, sizeB: RunSize, sysKindA: MepSystem["systemKind"], sysKindB: MepSystem["systemKind"], blockSign: 1 | -1) => {
      const elements: Record<string, BimElement> = { [LEVEL_ID]: makeLevel() };
      const sysA = makeSystem("sys-1", "S1", sysKindA, domain);
      const sysB = makeSystem("sys-2", "S2", sysKindB, domain);
      const wall = makeWall("w-1", 0, 10 * FT, 16 * FT, 10 * FT);
      const rA = makeRun("r-1", domain, sysA.id, sizeA, 2 * FT, 10 * FT, 14 * FT, 10 * FT, 600);
      const rB = makeRun("r-2", domain, sysB.id, sizeB, 2 * FT, 10 * FT, 14 * FT, 10 * FT, 900);
      const blocker = makePart("part-blocker", 8 * FT, 10 * FT + blockSign * 220);
      for (const el of [sysA, sysB, wall, rA, rB, blocker]) elements[el.id] = el;
      const input = buildLayoutInput(elements, [wall, rA, rB, blocker]);
      const layout = computePlanRunLayout(input);
      return { layout, model: input.model };
    };

    const pipePlusBlocked = runScenario(
      "pipe",
      { shape: "pipe", nominalMm: 2 * IN, material: "copper" },
      { shape: "pipe", nominalMm: 1 * IN, material: "copper" },
      "domestic_cold_water",
      "domestic_hot_water",
      1,
    );
    const conduitPlusBlocked = runScenario(
      "conduit",
      { shape: "conduit", tradeSizeMm: 1 * IN, conduitType: "emt" },
      { shape: "conduit", tradeSizeMm: 0.75 * IN, conduitType: "emt" },
      "power",
      "lighting",
      1,
    );
    const conduitMinusBlocked = runScenario(
      "conduit",
      { shape: "conduit", tradeSizeMm: 1 * IN, conduitType: "emt" },
      { shape: "conduit", tradeSizeMm: 0.75 * IN, conduitType: "emt" },
      "power",
      "lighting",
      -1,
    );

    expect(pipePlusBlocked.layout.groups).toHaveLength(1);
    expect(conduitPlusBlocked.layout.groups).toHaveLength(1);
    expect(pipePlusBlocked.layout.groups[0]?.wallCleared).toBe(true);
    expect(conduitPlusBlocked.layout.groups[0]?.wallCleared).toBe(true);
    // Both trades fan away from the +Y blocking part onto the -Y side with identical offset vectors.
    expect(pipePlusBlocked.layout.groups[0]?.calloutNormal.x).toBeCloseTo(0, 6);
    expect(pipePlusBlocked.layout.groups[0]?.calloutNormal.y).toBeCloseTo(-1, 6);
    expect(conduitPlusBlocked.layout.groups[0]?.calloutNormal.x).toBeCloseTo(0, 6);
    expect(conduitPlusBlocked.layout.groups[0]?.calloutNormal.y).toBeCloseTo(-1, 6);
    expect(conduitPlusBlocked.layout.offsets.get("r-1")).toEqual(pipePlusBlocked.layout.offsets.get("r-1"));
    expect(conduitPlusBlocked.layout.offsets.get("r-2")).toEqual(pipePlusBlocked.layout.offsets.get("r-2"));
    // Flipping the blocking part to -Y flips the conduit fan-out cleanly to +Y.
    expect(conduitMinusBlocked.layout.groups[0]?.calloutNormal.x).toBeCloseTo(0, 6);
    expect(conduitMinusBlocked.layout.groups[0]?.calloutNormal.y).toBeCloseTo(1, 6);
    expect(conduitMinusBlocked.layout.offsets.get("r-2")?.y).toBeGreaterThan(0);

    // Callouts render cleanly for both trades.
    const pipeLines = buildStackedRunCalloutLines(pipePlusBlocked.model, pipePlusBlocked.layout.groups[0]!);
    const conduitLines = buildStackedRunCalloutLines(conduitPlusBlocked.model, conduitPlusBlocked.layout.groups[0]!);
    expect(pipeLines).toHaveLength(2);
    expect(conduitLines).toHaveLength(2);
  });

  it("matches exact per-group wall-clearance output and scales linearly from 2,000 to 16,000 groups/parts", () => {
    const GROWTH = 8;
    const small = buildWallClusterWorkload(2000);
    const large = buildWallClusterWorkload(2000 * GROWTH);

    // Verify exact deterministic side-selection on every single group at both scales.
    // These layouts also warm up the code before it is timed.
    for (const { input, expectedSideBySegId } of [small, large]) {
      const layout = computePlanRunLayout(input);
      expect(layout.groups).toHaveLength(expectedSideBySegId.size / 2);
      for (const [segId, expectedSign] of expectedSideBySegId) {
        const off = layout.offsets.get(segId);
        expect(off).toBeDefined();
        expect(Math.sign(off!.y)).toBe(expectedSign);
      }
    }

    // Each sample lays out 16,000 groups in all: the large model once, or the small one
    // eight times, so garbage collection skews the comparison far less. One layout of
    // each let a small one finish between two collections when a large one couldn't, and
    // linear work failed now and then. Taking the fastest of five interleaved rounds keeps
    // pauses on a shared runner from deciding the result. A scan of every part per group
    // adds work in every round.
    const timeLayouts = (input: StackedRunLayoutInput, count: number): number[] => {
      const kept: unknown[] = []; // Small layouts stay in memory for the whole sample, as a large one does.
      return Array.from({ length: count }, () => {
        const t0 = performance.now();
        kept.push(computePlanRunLayout(input));
        return performance.now() - t0;
      });
    };
    const smallSamples: number[][] = [];
    const largeSamples: number[][] = [];
    for (let round = 0; round < 5; round++) {
      smallSamples.push(timeLayouts(small.input, GROWTH));
      largeSamples.push(timeLayouts(large.input, 1));
    }
    const fastest = (samples: readonly number[][]) => Math.min(...samples.map((sample) => sample.reduce((sum, ms) => sum + ms, 0)));
    const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

    // The same number of groups, so O(N+G) takes about as long either way. O(G*P) takes about 8x
    // as long once it outweighs the rest.
    expect(fastest(largeSamples) / fastest(smallSamples)).toBeLessThan(2.5);
    expect(median(smallSamples.flat())).toBeLessThan(1000);
  });
});
