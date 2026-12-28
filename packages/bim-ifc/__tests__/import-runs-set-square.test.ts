/**
 * @jest-environment node
 *
 * A run the file draws a hair off square (Revit's export writes risers 0.03° off plumb and level pipes 0.05° off
 * their heading) is set square: within 0.1° of plumb, plumb; a pipe within 0.1° of a 45° heading in plan, on it. One
 * end moves, by at most the model's connector tolerance, preferring a free end (an end
 * the file joins counts though what it joins stays on the linked model). A run further off,
 * or one no end of which can move without opening a join, stays as the file draws it. The report says how many were
 * set square.
 *
 * Fails before the fix: these runs came in as drawn, and the model refused them as at an angle routing doesn't
 * support.
 */
import type { RunSegment } from "@permitzip/bim-kernel";
import { fitting, join, linkedReasons, material, plan, segment, start, type P3 } from "./revit-mep-fixtures";

const COLD = { "System Classification": "Domestic Cold Water", "System Name": "Domestic Cold Water 1" };
const R = 22.225 / 2;
const r1 = (v: { x: number; y: number; z: number }) => ({ x: Math.round(v.x * 1000) / 1000, y: Math.round(v.y * 1000) / 1000, z: Math.round(v.z * 1000) / 1000 });

function pipes(pieces: readonly (readonly [P3, P3])[], joins: readonly (readonly [number, number])[] = []) {
  const t = start();
  const made = pieces.map(([a, b], i) => segment(t, "IFCPIPESEGMENT", `Pipe ${i}`, a, b, { r: R }));
  t.pset("Mechanical", made.map((m) => m.id), COLD);
  material(t, "Copper", made.map((m) => m.id));
  // Each join: the end of one piece to the start of the next.
  for (const [a, b] of joins) join(t, made[a]!.ports[1]!, made[b]!.ports[0]!);
  const p = plan(t);
  return { p, runs: p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => ({ start: r1(r.start), end: r1(r.end) })) };
}

describe("runs drawn a hair off square", () => {
  it("sets a riser 0.03° off plumb plumb, and a pipe 0.05° off its heading onto it; the report says so", () => {
    const { p, runs } = pipes([
      [[0, 0, 0], [0.3, 0, 600]],
      [[0, 5000, 3000], [500, 5000.4, 3000]],
    ]);
    expect(linkedReasons(p)).toEqual([]);
    expect(runs).toEqual([
      { start: { x: 0, y: 0, z: 0 }, end: { x: 0, y: 0, z: 600 } },
      { start: { x: 0, y: 5000, z: 3000 }, end: { x: r1({ x: Math.hypot(500, 0.4), y: 0, z: 0 }).x, y: 5000, z: 3000 } },
    ]);
    expect(p.report.notes.some((n) => n.startsWith("2 runs the file draws within 0.1° of straight up and down, or of a 45° heading in plan, were set square"))).toBe(true);
  });

  it("keeps the supplied coordinates when even a free end would exceed connector tolerance", () => {
    const { p, runs } = pipes([
      [[0, 0, 0], [1.5, 0, 3000]],
      [[0, 5000, 3000], [3000, 5002.6, 3000]],
      [[0, 8000, 3000], [100000, 8155, 3000]],
    ]);
    expect(runs.map((r) => r.end)).toEqual([
      { x: 1.5, y: 0, z: 3000 },
      { x: 3000, y: 5002.6, z: 3000 },
      { x: 100000, y: 8155, z: 3000 },
    ]);
    expect(p.report.notes.some((n) => n.includes("set square"))).toBe(false);
  });

  it("leaves a run further off than 0.1° as the file draws it", () => {
    const { p, runs } = pipes([[[0, 0, 0], [30, 0, 3000]]]);
    expect(runs).toEqual([{ start: { x: 0, y: 0, z: 0 }, end: { x: 30, y: 0, z: 3000 } }]);
    expect(p.report.notes.some((n) => n.includes("set square"))).toBe(false);
  });

  it("moves the end that keeps its joins, and leaves a run that can't move without opening one", () => {
    const { runs } = pipes(
      [
        [[0, 0, 0], [0, 0, 3000]],
        // Joined below: its top moves.
        [[0, 0, 3000], [0.3, 0, 6000]],
        // Joined at both ends, 1.5 mm off: either end would leave its join 1.5 mm open.
        [[0, 3000, 0], [0, 3000, 3000]],
        [[0, 3000, 3000], [1.5, 3000, 6000]],
        [[1.5, 3000, 6000], [1.5, 3000, 9000]],
      ],
      [[0, 1], [2, 3], [3, 4]],
    );
    expect(runs[1]).toEqual({ start: { x: 0, y: 0, z: 3000 }, end: { x: 0, y: 0, z: 6000 } });
    expect(runs[3]).toEqual({ start: { x: 0, y: 3000, z: 3000 }, end: { x: 1.5, y: 3000, z: 6000 } });
  });

  it("counts an end the file joins to a fitting that stays linked as joined: it moves only within the join tolerance", () => {
    const t = start();
    const pieces: readonly (readonly [P3, P3])[] = [
      // 0.3 mm off plumb: either end may move that far.
      [[0, 0, 0], [0.3, 0, 3000]],
      // 1.5 mm off plumb: neither end may.
      [[0, 3000, 0], [1.5, 3000, 3000]],
      // 0.064° off its heading over 5,640: 6.3 mm, neither end may.
      [[0, 6000, 3000], [5640, 6006.3, 3000]],
    ];
    const made = pieces.map(([a, b], i) => segment(t, "IFCPIPESEGMENT", `Pipe ${i}`, a, b, { r: R }));
    t.pset("Mechanical", made.map((m) => m.id), COLD);
    material(t, "Copper", made.map((m) => m.id));
    // A fitting with one opening at each end, its body to one side of that end (so not an end cap), of no kind the
    // import reads: each stays on the linked model.
    pieces.forEach(([a, b], i) => {
      const below = fitting(t, "IFCPIPEFITTING", `Below ${i}`, [a[0], a[1] - 10, a[2]], [a]);
      const above = fitting(t, "IFCPIPEFITTING", `Above ${i}`, [b[0], b[1] - 10, b[2]], [b]);
      join(t, made[i]!.ports[0]!, below.ports[0]!);
      join(t, made[i]!.ports[1]!, above.ports[0]!);
    });
    const p = plan(t);
    expect(linkedReasons(p)).toHaveLength(6);
    const runs = p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => ({ start: r1(r.start), end: r1(r.end) }));
    expect(runs).toEqual([
      { start: { x: 0, y: 0, z: 0 }, end: { x: 0, y: 0, z: 3000 } },
      { start: { x: 0, y: 3000, z: 0 }, end: { x: 1.5, y: 3000, z: 3000 } },
      { start: { x: 0, y: 6000, z: 3000 }, end: { x: 5640, y: 6006.3, z: 3000 } },
    ]);
  });
});
