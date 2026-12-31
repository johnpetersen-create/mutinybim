/**
 * @jest-environment node
 *
 * Ducts filed on different levels, joined where they really meet. A duct may slope at any angle, so the slope check no
 * longer catches one that a join or a later edit tilts. Each case is built twice: with the two ducts on two levels, and
 * with both on one. Both must give the same true heights, tilt no duct, and move nothing when refused.
 */
import { FIRST_PARTY_ADDONS } from "../../bim-first-party/src";
import { DEFAULT_SETTINGS, planCommit, validateModel, withUpgradePolicy, type Changeset, type Command, type ModelState, type RunSize } from "../src";
import { PackSet, withPackSet } from "../src/packs";

const PACKS = PackSet.create(FIRST_PARTY_ADDONS);
const RAD = Math.PI / 180;
const RECT: RunSize = { shape: "rect", width: 500, height: 400 };
const ROUND: RunSize = { shape: "round", diameter: 400 };
const system = { id: "sa", kind: "supply_air", name: "Supply" } as const;
type P = readonly [x: number, y: number, z: number];

/** Level elevations: a storey apart, a storey below, and one that isn't a whole number of millimetres. */
const LEVELS = { A: 0, B: 3657.6, C: -4000, D: 1234.567 } as const;
type Level = keyof typeof LEVELS;

let n = 0;
class Model {
  head: ModelState = { modelId: "levels", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  log: Changeset[] = [];
  copy(): Model {
    const m = new Model();
    m.head = this.head;
    m.log = [...this.log];
    return m;
  }
  /** The words it was refused with, or null when it was made. */
  try(command: Command): string | null {
    const request = { idempotencyKey: `level-${++n}`, baseRevision: this.head.revision, actor: { id: "eng", name: "Eng", kind: "human" as const }, command };
    const d = withPackSet(PACKS, () => withUpgradePolicy(() => true, () => planCommit(this.head, [], request, () => "2026-12-30T00:00:00.000Z", this.log)));
    if (!d.ok) return d.error.message;
    this.head = d.model;
    this.log.push(d.changeset);
    expect(validateModel(this.head)).toEqual([]);
    return null;
  }
  ok(command: Command) {
    expect(this.try(command)).toBeNull();
  }
  /** A duct through true heights, filed on `level`. */
  duct(idPrefix: string, level: Level, size: RunSize, points: readonly P[]) {
    const own = (z: number) => z - LEVELS[level];
    this.ok({ type: "route_run", idPrefix, levelId: level, domain: "duct", size, system, riseStyle: "vertices", elevationMm: own(points[0]![2]), points: points.map(([x, y, z]) => ({ x, y, elevationMm: own(z) })) });
  }
  /** Each run's ends, with true heights, mm. */
  runs(): Map<string, readonly [P, P]> {
    return new Map(Object.values(this.head.elements).flatMap((el) => {
      if (el.kind !== "run_segment") return [];
      const up = LEVELS[el.levelId as Level];
      return [[el.id, [[el.start.x, el.start.y, el.start.z + up], [el.end.x, el.end.y, el.end.z + up]]] as const];
    }));
  }
}

const vector = ([a, b]: readonly [P, P]): P => [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
/** How far a run's far end is off the line it had, mm. */
function offLine(was: readonly [P, P], now: readonly [P, P]): number {
  const [u, v] = [vector(was), vector(now)];
  const l = Math.hypot(...u);
  const along = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / l;
  return Math.hypot(v[0] - (u[0] / l) * along, v[1] - (u[1] / l) * along, v[2] - (u[2] / l) * along);
}
/** How far a new run is from level or upright, whichever is less, mm. */
const lean = (run: readonly [P, P]): number => {
  const [x, y, z] = vector(run);
  return Math.min(Math.abs(z), Math.hypot(x, y));
};

const slope = (deg: number): readonly P[] => [[-3000, 0, 3000 - 3000 * Math.tan(deg * RAD)], [3000, 0, 3000 + 3000 * Math.tan(deg * RAD)]];
const TRUNKS: Readonly<Record<string, readonly P[]>> = {
  level: [[-3000, 0, 3000], [3000, 0, 3000]],
  upright: [[0, 0, 1000], [0, 0, 5000]],
  "sloped 20°": slope(20),
  "sloped 1.2°": slope(1.2),
};
/** The other duct: ends 2 m short of the trunk, `off` mm above where it would meet it. */
const PIECES: Readonly<Record<string, (off: number) => readonly P[]>> = {
  level: (off) => [[0, 6000, 3000 + off], [0, 2000, 3000 + off]],
  "sloped 20° to it": (off) => [[0, 6000, 3000 + off + 6000 * Math.tan(20 * RAD)], [0, 2000, 3000 + off + 2000 * Math.tan(20 * RAD)]],
  "sloped 20°, then level": (off) => [[0, 6000, 3000 + off + 2000 * Math.tan(20 * RAD)], [0, 4000, 3000 + off], [0, 2000, 3000 + off]],
  "sloped 1.2°, then level": (off) => [[0, 6000, 3000 + off + 2000 * Math.tan(1.2 * RAD)], [0, 4000, 3000 + off], [0, 2000, 3000 + off]],
  "upright under it": (off) => [[off, 0, -3000], [off, 0, -500]],
};
type End = { readonly elementId: string; readonly port: "end" };
const JOINS: Readonly<Record<string, (level: Level, size: RunSize, off: number, from: End) => Command>> = {
  stretch_to_side: (_level, _size, _off, from) => ({ type: "stretch_to_side", from, onto: "t-s1", idPrefix: "j" }),
  connect_into: (_level, _size, _off, from) => ({ type: "connect_into", from: [from], into: "t-s1", idPrefix: "j" }),
  "a route from the end to the trunk": (level, size, _off, from) => ({ type: "route_run", idPrefix: "j", levelId: level, domain: "duct", size, system, from: { kind: "run_end", ...from }, to: { kind: "run_branch", segmentId: "t-s1" }, points: [{ x: 0, y: 0 }] }),
  "a branch from the trunk": (level, size, off) => ({ type: "route_run", idPrefix: "j", levelId: level, domain: "duct", size, system, elevationMm: 3000 + off - LEVELS[level], from: { kind: "run_branch", segmentId: "t-s1" }, points: [{ x: 0, y: 0 }, { x: 0, y: -2000 }] }),
  auto_connect_runs: (_level, _size, _off, from) => ({ type: "auto_connect_runs", idPrefix: "j", a: from, b: { elementId: "t-s1", port: "end" } }),
  connect_runs: (_level, _size, _off, from) => ({ type: "connect_runs", a: from, b: { elementId: "t-s1", port: "end" } }),
};

/** Each end pulled 3 m out along the run, with 0.49 mm of height or a step aside in it: near enough to its line to pass for a stretch. */
function lengthen(m: Model, elementId: string): readonly Command[] {
  const [x, y, z] = vector(m.runs().get(elementId)!);
  const l = Math.hypot(x, y, z);
  const hair: P = Math.hypot(x, y) < 1 ? [0.49, 0, 0] : [0, 0, 0.49];
  return ([["end", 3000 / l], ["start", -3000 / l]] as const).map(([grip, k]) => ({ type: "drag_run", elementId, grip, delta: { x: x * k + hair[0], y: y * k + hair[1], z: z * k + hair[2] } }));
}

/** What is done to the pieces after they are joined. */
function edits(m: Model): readonly Command[] {
  const tap = Object.values(m.head.elements).find((el) => el.kind === "run_fitting" && el.host?.segmentId === "t-s1");
  const pushes = [{ x: 150, y: 0, z: 0 }, { x: 0, y: 150, z: 0 }, { x: 0, y: 0, z: 200 }, { x: 0, y: 0, z: -0.4 }, { x: 90, y: 60, z: 0.4 }];
  return [
    ...["t-s1", "p-s1", "p-s2", "j-s1", "j-s2"].filter((id) => m.head.elements[id]).flatMap((elementId) => [
      ...pushes.map((delta): Command => ({ type: "drag_run", elementId, delta })),
      ...(["start", "end"] as const).map((grip): Command => ({ type: "drag_run", elementId, grip, delta: { x: 0.3, y: 200, z: 0.4 } })),
      { type: "move_elements", ids: [elementId], delta: { x: 120, y: 80 } } satisfies Command,
      ...lengthen(m, elementId),
    ]),
    ...(tap?.kind === "run_fitting" && tap.host ? [tap.host.s + 250, tap.host.s - 250].map((s): Command => ({ type: "slide_branch", tapId: tap.id, s })) : []),
  ];
}

/** Do it. Whether it was made; no duct tilts, and nothing moves when refused. */
function checked(m: Model, command: Command, what: string): boolean {
  const before = m.runs();
  const said = m.try(command);
  const name = `${what}: ${said}`;
  if (said !== null) expect([name, m.runs()]).toEqual([name, before]);
  else for (const [id, run] of m.runs()) {
    const was = before.get(id);
    const off = was ? offLine(was, run) : lean(run);
    if (off >= 0.02) throw new Error(`${name}: ${id} is ${off.toFixed(3)} mm off its line`);
  }
  return said === null;
}
/** Do it to both models: the same answer and the same true heights. */
function both(across: Model, same: Model, command: (own: boolean) => Command, what: string): boolean {
  const joined = checked(across, command(true), what);
  const alike = checked(same, command(false), `${what}, on one level`);
  expect([what, joined]).toEqual([what, alike]);
  const [here, there] = [across.runs(), same.runs()];
  expect([what, [...here.keys()].sort()]).toEqual([what, [...there.keys()].sort()]);
  for (const [id, run] of here) {
    const apart = Math.max(...run.flatMap((p, i) => p.map((v, k) => Math.abs(v - there.get(id)![i]![k]!))));
    if (apart >= 0.01) throw new Error(`${what}: ${id} is ${apart.toFixed(3)} mm from where it is on one level`);
  }
  return joined;
}

describe.each([["rectangular", RECT], ["round", ROUND]] as const)("%s ducts on two levels", (_, size) => {
  describe.each(Object.keys(TRUNKS))("a trunk that is %s", (trunk) => {
    it.each(Object.keys(PIECES))("and a duct that is %s: joined and edited as on one level, with none tilted", (piece) => {
      const done = new Set<string>();
      for (const [mine, theirs] of [["A", "B"], ["B", "A"], ["D", "C"]] as const) {
        for (const off of [0, 0.4, 600]) {
          for (const [join, command] of Object.entries(JOINS)) {
            const build = (level: Level) => {
              const m = new Model();
              for (const id of Object.keys(LEVELS) as Level[]) m.ok({ type: "create_level", levelId: id, name: id, elevationMm: LEVELS[id] });
              m.duct("t", theirs, size, TRUNKS[trunk]!);
              m.duct("p", level, size, PIECES[piece]!(off));
              return m;
            };
            const [across, same] = [build(mine), build(theirs)];
            const what = `${join}, ${mine} to ${theirs}, ${off} mm off`;
            const joined = both(across, same, (own) => command(own ? mine : theirs, size, off, { elementId: across.runs().has("p-s2") ? "p-s2" : "p-s1", port: "end" }), what);
            if (joined) done.add(join);
            if (!joined) continue;
            for (const edit of edits(across)) if (both(across.copy(), same.copy(), () => edit, `${what}, then ${JSON.stringify(edit)}`)) done.add(edit.type);
          }
        }
      }
      // The cases above say something: a branch leaves these trunks, and is moved and slid afterwards. None leaves a sloping one.
      if (trunk === "level" || trunk === "upright") expect([...done]).toEqual(expect.arrayContaining(["a branch from the trunk", "drag_run", "move_elements", "slide_branch"]));
      else expect([...done]).toEqual([]);
    });
  });
});

describe("two ducts at a corner on two levels", () => {
  it.each([["rectangular", RECT], ["round", ROUND]] as const)("%s: joined or refused, with none tilted", (_, size) => {
    for (const [mine, theirs] of [["A", "B"], ["B", "A"], ["D", "C"]] as const) for (const off of [0, 0.005, 0.4, 0.9, 5, 900]) for (const deg of [0, 1.2, 20]) {
      const m = new Model();
      for (const id of Object.keys(LEVELS) as Level[]) m.ok({ type: "create_level", levelId: id, name: id, elevationMm: LEVELS[id] });
      m.duct("p", mine, size, [[0, 6000, 3000 + off + 4000 * Math.tan(deg * RAD)], [0, 2000, 3000 + off]]);
      m.duct("t", theirs, size, [[1500, 0, 3000], [6000, 0, 3000]]);
      const [a, b] = [{ elementId: "p-s1", port: "end" }, { elementId: "t-s1", port: "start" }] as const;
      for (const command of [{ type: "auto_connect_runs", idPrefix: "j", a, b }, { type: "auto_connect_runs", idPrefix: "j", a: b, b: a }, { type: "trim_extend_runs", mode: "corner", primaryId: "p-s1", targetIds: ["t-s1"], idPrefix: "j" }] satisfies Command[]) {
        checked(m.copy(), command, `${command.type}, ${mine} to ${theirs}, ${off} mm off, at ${deg}°`);
      }
    }
  });
});

describe("two ducts end to end on two levels", () => {
  const run = (deg: number, mm: number, at: P): P => [at[0] + mm * Math.cos(deg * RAD), at[1], at[2] + mm * Math.sin(deg * RAD)];
  it.each([[0, 0], [1.2, 1.2], [20, 20], [90, 90], [1.2, 0], [0, 1.2], [20, 0], [90, 88]] as const)("at %d° and %d°: joined and edited as on one level, with none tilted", (first, second) => {
    for (const size of [RECT, ROUND]) for (const [mine, theirs] of [["A", "B"], ["B", "A"], ["D", "C"]] as const) for (const off of [0, 0.005, 0.4, 0.9, 300]) for (const gap of [0, 1500]) {
      const meet: P = [0, 0, 3000];
      const build = (level: Level) => {
        const m = new Model();
        for (const id of Object.keys(LEVELS) as Level[]) m.ok({ type: "create_level", levelId: id, name: id, elevationMm: LEVELS[id] });
        const start = run(second, gap, [0, 0, 3000 + off]);
        m.duct("p", level, size, [run(first, -4000, meet), meet]);
        m.duct("t", theirs, size, [start, run(second, 4000, start)]);
        return m;
      };
      for (const type of ["connect_runs", "auto_connect_runs"] as const) {
        const [across, same] = [build(mine), build(theirs)];
        const command = { type, ...(type === "auto_connect_runs" ? { idPrefix: "j" } : {}), a: { elementId: "p-s1", port: "end" }, b: { elementId: "t-s1", port: "start" } } as Command;
        const what = `${type}, ${mine} to ${theirs}, ${off} mm off, ${gap} mm apart`;
        const joined = both(across, same, () => command, what);
        if (joined) for (const edit of edits(across)) both(across.copy(), same.copy(), () => edit, `${what}, then ${JSON.stringify(edit)}`);
      }
    }
  });
});
