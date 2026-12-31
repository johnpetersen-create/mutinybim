/**
 * @jest-environment node
 *
 * `plumbing.moveStack`, `routes.moveRiser` and `routes.riser` (#1115): a
 * script names a stack by any one piece (or a named stack's number) and the
 * kit collects the whole of it and sends one `move_elements`. The kernel
 * re-fits the lateral on the sloped building drain.
 */
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type Revision, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, equipment, plumbing, routes, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const SLOPE = { rise: units.in(0.25), per: ft(1) };
const READS = { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "vertical_run"] };

function apply(m: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let cur = m;
    for (const c of cmds) {
      const r = executeCommand(cur, c);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  });
}

interface Ran {
  readonly model: ModelState;
  readonly batches: readonly Command[];
  readonly report: readonly { label: string; value: unknown }[];
}

/** Runs `body` as a route script on `m` and applies what it sends. */
async function run(m: ModelState, body: (ctx: ScriptContext) => void): Promise<Ran> {
  const script = defineScript({ kind: "route", reads: READS, parameters: {}, run: body });
  const r = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "move-stack-test" });
  if (r.kind === "edits") return { model: apply(m, r.batches), batches: r.batches, report: r.report ?? [] };
  throw new Error(`unexpected script result ${r.kind}`);
}

const refusalOf = async (m: ModelState, body: (ctx: ScriptContext) => void): Promise<string> => {
  try {
    await run(m, body);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected the script to stop");
};

const seg = (m: ModelState, id: string): RunSegment => {
  const el = m.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
  return el;
};
const fit = (m: ModelState, id: string): RunFitting => {
  const el = m.elements[id];
  if (el?.kind !== "run_fitting") throw new Error(`${id} is not a fitting`);
  return el;
};
const lastPiece = (ctx: ScriptContext, prefix: string): string => {
  let n = 1;
  while (ctx.model.find(`${prefix}-s${n + 1}`)) n += 1;
  return `${prefix}-s${n}`;
};

const san = { id: "san-1", kind: "sanitary", name: "Sanitary" } as const;
const pipe = (inches: number) => routes.pipe(units.in(inches), "pvc");

/** The drain, a two-storey stack with a stub per floor and a vent, and the lateral on its wye. */
async function stackModel(): Promise<ModelState> {
  const empty: ModelState = { modelId: "move-stack-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const { model } = await run(empty, (ctx) => {
    const l1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(12) });
    const base = { domain: "pipe" as const, system: san };
    routes.along(ctx, { ...base, id: "bd", level: l1, size: pipe(4), height: ft(-3), slope: SLOPE, flow: "with_points", points: [at(0, 0), at(40, 0)] });
    routes.along(ctx, { ...base, id: "stk1", level: l1, size: pipe(3), height: ft(-2), points: [at(10, 6), { ...at(10, 6), height: ft(12) }] });
    routes.along(ctx, { ...base, id: "stk2", level: l2, size: pipe(3), height: ft(8), from: routes.atRunEnd(lastPiece(ctx, "stk1"), "end"), points: [{ ...at(10, 6), height: ft(8) }] });
    routes.along(ctx, { ...base, id: "vtr", level: l2, size: pipe(3), height: ft(14), from: routes.atRunEnd(lastPiece(ctx, "stk2"), "end"), points: [{ ...at(10, 6), height: ft(14) }] });
    routes.branch(ctx, { ...base, id: "stub1", trunk: lastPiece(ctx, "stk1"), level: l1, size: pipe(3), height: ft(1), points: [at(10, 6), at(11, 6)] });
    routes.branch(ctx, { ...base, id: "stub2", trunk: lastPiece(ctx, "stk2"), level: l2, size: pipe(3), height: ft(1), points: [at(10, 6), at(11, 6)] });
    routes.branch(ctx, { ...base, id: "lat", trunk: "bd-s1", level: l1, size: pipe(3), slope: SLOPE, points: [at(10, 0), at(10, 6)], to: routes.atRunEnd("stk1-s1", "start") });
  });
  expect(validateModel(model)).toEqual([]);
  return model;
}

const STACK = ["lat-s2", "stk1-s1", "stk1-s2", "stk2-s1", "vtr-s1"];
const WHOLE = [...STACK, "stub1-f1", "stub2-f1", "stub1-s1", "stub2-s1"];
const planOf = (m: ModelState, id: string) => ({ x: seg(m, id).start.x, y: seg(m, id).start.y });
const slopeOf = (s: RunSegment) => (s.end.z - s.start.z) / Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);

describe("plumbing.moveStack (#1115)", () => {
  it("moves a stack named by one stub to a point, in one move_elements, and the lateral follows the sloped drain", async () => {
    const before = await stackModel();
    let result: ReturnType<typeof plumbing.moveStack> | undefined;
    const { model: m, batches } = await run(before, (ctx) => {
      result = plumbing.moveStack(ctx, { stack: "stub2-s1", to: at(11, 6) });
    });
    // One command, naming every piece of the stack and nothing of the lateral or the drain.
    const sent = batches.flatMap((b) => (b.type === "batch_edits" ? b.commands : [b]));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ type: "move_elements", ids: result?.elementIds, delta: { x: 304.8, y: 0 } });
    expect([...(result?.movedIds ?? [])].sort()).toEqual([...WHOLE].sort());
    expect(result?.segmentIds).toEqual(STACK);
    expect(result?.delta).toEqual({ x: 304.8, y: 0 });

    for (const id of STACK) expect(planOf(m, id)).toEqual({ x: 3352.8, y: 1828.8 });
    for (const id of ["stub1-s1", "stub2-s1"]) expect(planOf(m, id)).toEqual({ x: 3352.8, y: 1828.8 });
    // The wye went 1 ft downstream on the drain and dropped 1/4 in. with it; the lateral kept its slope.
    const wye = fit(m, "lat-f2");
    expect(wye.label).toBe("Combination wye & 1/8 bend");
    expect(wye.position.x).toBeCloseTo(3352.8, 2);
    expect(wye.position.z - fit(before, "lat-f2").position.z).toBeCloseTo(-6.35, 2);
    expect(slopeOf(seg(m, "lat-s1"))).toBeCloseTo(0.25 / 12, 5);
    expect(seg(m, "lat-s1").end).toEqual(seg(m, "lat-s2").start);
    // The stack's own heights did not change.
    expect(seg(m, "stk1-s1").start.z).toBe(seg(before, "stk1-s1").start.z);
    expect(seg(m, "vtr-s1").end.z).toBe(seg(before, "vtr-s1").end.z);
    expect(validateModel(m)).toEqual([]);
  });

  it("moves it by a distance, away from the drain: the lateral gets longer on its slope", async () => {
    const before = await stackModel();
    const { model: m } = await run(before, (ctx) => {
      plumbing.moveStack(ctx, { stack: "stk1-s2", by: { x: ft(0), y: ft(1) } });
    });
    expect(planOf(m, "stk2-s1")).toEqual({ x: 3048, y: 2133.6 });
    expect(fit(m, "lat-f2")).toEqual(fit(before, "lat-f2"));
    expect(slopeOf(seg(m, "lat-s1"))).toBeCloseTo(0.25 / 12, 5);
    expect(validateModel(m)).toEqual([]);
  });

  it("finds a named stack by its number, its name or its id", async () => {
    let m = await stackModel();
    ({ model: m } = await run(m, (ctx) => {
      plumbing.manageStack(ctx, { action: "name", stackId: "stack-s1", pipeId: "stk2-s1", number: "S-1", name: "Core Soil Stack" });
    }));
    for (const [i, name] of ["S-1", "core soil stack", "stack-s1"].entries()) {
      ({ model: m } = await run(m, (ctx) => {
        plumbing.moveStack(ctx, { stack: name, by: { x: ft(1), y: ft(0) } });
      }));
      expect(planOf(m, "stk1-s1").x).toBeCloseTo(3048 + 304.8 * (i + 1), 3);
    }
    expect(validateModel(m)).toEqual([]);
  });

  it("sends nothing when the stack is already there", async () => {
    const before = await stackModel();
    const { batches, report } = await run(before, (ctx) => {
      const r = plumbing.moveStack(ctx, { stack: "vtr-s1", to: at(10, 6) });
      ctx.report("moved", { ids: r.movedIds.length, pieces: r.segmentIds.length });
    });
    expect(batches).toEqual([]);
    expect(report).toEqual([{ label: "moved", value: { ids: 0, pieces: 5 } }]);
  });

  it("says what to give when it cannot find the stack, or is given both a point and a distance", async () => {
    const m = await stackModel();
    expect(await refusalOf(m, (ctx) => void plumbing.moveStack(ctx, { stack: "S-9", to: at(1, 1) }))).toContain(
      'plumbing.moveStack found no stack "S-9". Give one of its pipes\' ids, or a named stack\'s id, number or name',
    );
    expect(await refusalOf(m, (ctx) => void plumbing.moveStack(ctx, { stack: "bd-s1", to: at(1, 1) }))).toContain(
      "routes.moveRiser found no plumb run at bd-s1. Name a piece that runs straight up and down, a takeoff on it or a stub off it",
    );
    expect(await refusalOf(m, (ctx) => void plumbing.moveStack(ctx, { stack: "stk1-s1", to: at(1, 1), by: at(1, 0) }))).toContain("needs `to` (where the riser goes) or `by` (how far), one of the two");
    expect(await refusalOf(m, (ctx) => void plumbing.moveStack(ctx, { stack: "stk1-s1" }))).toContain("needs `to`");
  });

  it("rejects a conflicting riser option instead of moving a different stack", async () => {
    const { model } = await run(await stackModel(), (ctx) => {
      routes.along(ctx, { id: "other", domain: "pipe", system: san, level: "L1", size: pipe(3), height: ft(1), points: [at(30, 6), { ...at(30, 6), height: ft(8) }] });
    });
    const spec = { stack: "stk1-s1", riser: "other-s1", by: at(1, 0) };
    expect(await refusalOf(model, (ctx) => void plumbing.moveStack(ctx, spec))).toContain('Unknown plumbing.moveStack option "riser"');
  });

  it("passes on the kernel's refusal when a move would pull the wye past the drain's end", async () => {
    const m = await stackModel();
    expect(await refusalOf(m, (ctx) => void plumbing.moveStack(ctx, { stack: "stk1-s1", by: { x: ft(-12), y: ft(0) } }))).toContain(
      "(move_elements) was refused: The Combination wye & 1/8 bend (3\" PVC) needs 0'-9 1/2\" of straight 4\" PVC sanitary pipe",
    );
  });
});

describe("routes.riser and routes.moveRiser: the same for any riser (#1115)", () => {
  it("routes.riser reads the whole stack from a route handle and tells a stub from a connected branch", async () => {
    let m = await stackModel();
    // A lavatory on Level 2 drained into the stack: that branch ends on a fixture, so it is not a stub.
    ({ model: m } = await run(m, (ctx) => {
      const lav = equipment.place(ctx, { level: "L2", type: "builtin:plumbing-lavatory@1", at: at(10, 9), height: ft(3), mark: "L-1" });
      routes.connectInto(ctx, { id: "lavdrain", from: [{ elementId: lav.id, port: "w" }], into: "stk2-s1" });
    }));
    const { report } = await run(m, (ctx) => {
      const r = routes.riser(ctx, "stub1-f1");
      ctx.report("riser", { segments: r.segmentIds, stubs: [...r.stubIds].sort(), connected: r.connectedTakeoffIds.length, takeoffs: r.takeoffIds.length });
    });
    expect(report).toEqual([{ label: "riser", value: { segments: STACK, stubs: ["stub1-s1", "stub2-s1"], connected: 1, takeoffs: 3 } }]);
  });

  it("a fixture's drain stretches when the stack moves along it, and the move is refused, naming the fixture, when it would drag the fixture sideways", async () => {
    const empty: ModelState = { modelId: "move-stack-fixture", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const { model: m } = await run(empty, (ctx) => {
      const l1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      routes.along(ctx, { id: "stk", level: l1, domain: "pipe", size: pipe(3), system: san, height: ft(0.5), points: [at(10, 6), { ...at(10, 6), height: ft(10) }] });
      const lav = equipment.place(ctx, { level: l1, type: "builtin:plumbing-lavatory@1", at: at(10, 9), height: ft(3), mark: "L-1" });
      routes.connectInto(ctx, { id: "lavdrain", from: [{ elementId: lav.id, port: "w" }], into: "stk-s1" });
    });
    // Towards the lavatory: its drain gets a foot shorter and the lavatory stays.
    const lavAt = Object.values(m.elements).find((e) => e.kind === "part");
    const { model: nearer } = await run(m, (ctx) => void plumbing.moveStack(ctx, { stack: "stk-s1", by: { x: ft(0), y: ft(1) } }));
    expect(planOf(nearer, "stk-s1")).toEqual({ x: 3048, y: 2133.6 });
    expect(nearer.elements[lavAt?.id ?? ""]).toEqual(lavAt);
    expect(seg(nearer, "lavdrain-1-s2").end.y).toBeCloseTo(2133.6, 3);
    expect(planOf(nearer, "lavdrain-1-s2")).toEqual(planOf(m, "lavdrain-1-s2"));
    expect(slopeOf(seg(nearer, "lavdrain-1-s2"))).toBeCloseTo(slopeOf(seg(m, "lavdrain-1-s2")), 5);
    expect(validateModel(nearer)).toEqual([]);
    // Sideways: the drain would have to drag the lavatory. Refused; the script moves the fixture too or re-lays that drain.
    expect(await refusalOf(m, (ctx) => void plumbing.moveStack(ctx, { stack: "stk-s1", by: { x: ft(1), y: ft(0) } }))).toContain(
      "(move_elements) was refused: L-1 is connected and stays where it is; this would drag it along. Move it too, or disconnect it first",
    );
    // Pass `also` to move the square-connected lavatory together with the stack in one atomic edit.
    if (!lavAt) throw new Error("missing lavatory part");
    let carried: ReturnType<typeof plumbing.moveStack> | undefined;
    const { model: together, batches } = await run(m, (ctx) => {
      carried = plumbing.moveStack(ctx, { stack: "stk-s1", by: { x: ft(1), y: ft(0) }, also: [lavAt.id] });
    });
    const sent = batches.flatMap((b) => (b.type === "batch_edits" ? b.commands : [b]));
    expect(sent).toHaveLength(1);
    expect(carried?.movedIds).toContain(lavAt.id);
    expect(planOf(together, "stk-s1")).toEqual({ x: 3352.8, y: 1828.8 });
    const movedLav = together.elements[lavAt.id];
    expect(movedLav?.kind === "part" && movedLav.position.x).toBeCloseTo(3352.8, 2);
    expect(validateModel(together)).toEqual([]);
  });

  it("moves a stack with an L-shaped sloped fixture drain while keeping the fixture fixed and the lateral on its sloped drain", async () => {
    let m = await stackModel();
    ({ model: m } = await run(m, (ctx) => {
      const lav = equipment.place(ctx, { level: "L1", type: "builtin:plumbing-lavatory@1", at: at(13, 10), height: ft(3), mark: "L-1" });
      routes.connectInto(ctx, { id: "lavl", from: [{ elementId: lav.id, port: "w" }], into: "stk1-s2", points: [at(13, 10), at(13, 6), at(10, 6)] });
    }));
    const lavBefore = Object.values(m.elements).find((e) => e.kind === "part");
    if (!lavBefore) throw new Error("missing lavatory part");
    const { model: after } = await run(m, (ctx) => {
      plumbing.moveStack(ctx, { stack: "stk1-s2", by: { x: ft(1), y: ft(1) } });
    });
    expect(after.elements[lavBefore.id]).toEqual(lavBefore);
    expect(planOf(after, "stk1-s2")).toEqual({ x: 3352.8, y: 2133.6 });
    expect(fit(after, "lat-f2").position.x).toBeCloseTo(3352.8, 2);
    expect(fit(after, "lat-f2").position.z - fit(m, "lat-f2").position.z).toBeCloseTo(-6.35, 2);
    expect(validateModel(after)).toEqual([]);
  });

  it("moves a round duct riser with its tap and open branch (a second trade, the same call)", async () => {
    const empty: ModelState = { modelId: "move-riser-duct", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const sa = { id: "sa-1", kind: "supply_air", name: "Supply Air" } as const;
    let { model: m } = await run(empty, (ctx) => {
      const l1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      const riser = routes.along(ctx, { id: "riser", level: l1, domain: "duct", size: routes.round(units.in(14)), system: sa, height: ft(1), points: [at(20, 20), { ...at(20, 20), height: ft(11) }] });
      routes.branch(ctx, { id: "tap", trunk: riser.segment(1), level: l1, domain: "duct", size: routes.round(units.in(8)), system: sa, height: ft(9), points: [at(20, 20), at(26, 20)] });
    });
    expect(validateModel(m)).toEqual([]);
    const before = m;
    let moved: ReturnType<typeof routes.moveRiser> | undefined;
    ({ model: m } = await run(m, (ctx) => {
      moved = routes.moveRiser(ctx, { riser: "tap-s1", by: { x: ft(2), y: ft(-3) } });
    }));
    expect(moved?.segmentIds).toEqual(["riser-s1"]);
    expect(moved?.takeoffIds).toEqual(["tap-f1"]);
    expect(moved?.stubIds).toEqual(["tap-s1"]);
    // Every piece moved by the same 2 ft and -3 ft, at the height it had.
    for (const id of ["riser-s1", "tap-s1"]) {
      for (const end of ["start", "end"] as const) {
        expect(seg(m, id)[end].x - seg(before, id)[end].x).toBeCloseTo(609.6, 3);
        expect(seg(m, id)[end].y - seg(before, id)[end].y).toBeCloseTo(-914.4, 3);
        expect(seg(m, id)[end].z).toBe(seg(before, id)[end].z);
      }
    }
    expect(fit(m, "tap-f1").host?.s).toBe(fit(before, "tap-f1").host?.s);
    expect(validateModel(m)).toEqual([]);
  });
});
