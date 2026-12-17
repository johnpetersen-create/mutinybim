/**
 * @jest-environment node
 *
 * A condensate stack on a four-storey building whose foot lateral has more
 * than one leg: it leaves a sloped drain on a combination wye, runs north,
 * turns east, and turns up into the stack. `plumbing.moveStack` takes up the
 * move by stretching or shrinking the legs that run in the move's direction
 * (each keeps its slope), and refuses naming the leg when none can.
 */
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type Revision, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, plumbing, routes, runScript, sliceModel, units, type ScriptContext } from "../src";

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

async function run(m: ModelState, body: (ctx: ScriptContext) => void): Promise<{ model: ModelState; batches: readonly Command[] }> {
  const script = defineScript({ kind: "route", reads: READS, parameters: {}, run: body });
  const r = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "move-stack-multi-leg" });
  if (r.kind === "edits") return { model: apply(m, r.batches), batches: r.batches };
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
const planLength = (s: RunSegment) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
const slopeOf = (s: RunSegment) => (s.end.z - s.start.z) / planLength(s);

const cd = { id: "cd-1", kind: "condensate", name: "Condensate" } as const;
const pipe = routes.pipe(units.in(1), "pvc");

/**
 * A 2" condensate drain under Level 1 falling east, and stack A rising through
 * four storeys from a lateral that leaves the drain on a combination wye at
 * x = 10 ft, runs north 4 ft, east 6 ft, and turns up into the stack at (16, 4).
 */
async function stackModel(): Promise<ModelState> {
  const empty: ModelState = { modelId: "move-stack-multi-leg", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const { model } = await run(empty, (ctx) => {
    const levels = [0, 1, 2, 3].map((n) => building.level(ctx, { id: `L${n + 1}`, name: `Level ${n + 1}`, elevation: ft(n * 12) }));
    const base = { domain: "pipe" as const, system: cd };
    routes.along(ctx, { ...base, id: "cd-main", level: levels[0]!, size: routes.pipe(units.in(2), "pvc"), height: ft(-3), slope: SLOPE, flow: "with_points", points: [at(0, 0), at(40, 0)] });
    routes.along(ctx, { ...base, id: "cd-1a", level: levels[0]!, size: pipe, height: ft(-2), points: [at(16, 4), { ...at(16, 4), height: ft(44) }] });
    routes.branch(ctx, { ...base, id: "cd-1a-stub", trunk: lastPiece(ctx, "cd-1a"), level: levels[0]!, size: pipe, height: ft(37), points: [at(16, 4), at(17, 4)] });
    routes.branch(ctx, { ...base, id: "cd-1a-lat", trunk: "cd-main-s1", level: levels[0]!, size: pipe, slope: SLOPE, points: [at(10, 0), at(10, 4), at(16, 4)], to: routes.atRunEnd("cd-1a-s1", "start") });
  });
  expect(validateModel(model)).toEqual([]);
  return model;
}

describe("plumbing.moveStack with a multi-leg foot lateral (#1266)", () => {
  it("builds the lateral as two sloped legs, north then east, on a combination wye", async () => {
    const m = await stackModel();
    const legs = Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("cd-1a-lat-s"));
    expect(legs.map((l) => l.id).sort()).toEqual(["cd-1a-lat-s1", "cd-1a-lat-s2", "cd-1a-lat-s3"]);
    expect(fit(m, "cd-1a-lat-f3").label).toBe("Combination wye & 1/8 bend");
  });

  it.each([
    ["north", { x: ft(0), y: ft(1) }],
    ["east", { x: ft(1), y: ft(0) }],
    ["south and west", { x: ft(-1), y: ft(-0.5) }],
  ])("moves the stack %s: the legs that run that way stretch or shrink, keep their slope, and the wye stays", async (_name, by) => {
    const before = await stackModel();
    const { model: m } = await run(before, (ctx) => void plumbing.moveStack(ctx, { stack: "cd-1a-s1", by }));
    expect(validateModel(m)).toEqual([]);
    const wyeId = Object.values(before.elements).find((e) => e.kind === "run_fitting" && e.host?.segmentId === "cd-main-s1")!.id;
    expect(fit(m, wyeId).position).toEqual(fit(before, wyeId).position);
    const dx = by.x.value * 1000;
    const dy = by.y.value * 1000;
    const legs = Object.values(before.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("cd-1a-lat-s") && planLength(e) > 1);
    for (const leg of legs) {
      const now = seg(m, leg.id);
      expect(slopeOf(now)).toBeCloseTo(slopeOf(leg), 6);
      const north = Math.abs(leg.end.x - leg.start.x) < 1;
      expect(planLength(now) - planLength(leg)).toBeCloseTo(north ? dy : dx, 2);
    }
    const foot = seg(m, "cd-1a-s1");
    expect(foot.start.x - seg(before, "cd-1a-s1").start.x).toBeCloseTo(dx, 2);
    expect(foot.start.y - seg(before, "cd-1a-s1").start.y).toBeCloseTo(dy, 2);
    // The lateral rises 1/4 in. per foot to the stack: the foot rises by what the legs gained, and the plumb piece above it takes that up.
    const gained = legs.reduce((sum, leg) => sum + planLength(seg(m, leg.id)) - planLength(leg), 0);
    const riser = seg(m, "cd-1a-lat-s3");
    expect(riser.start.z - seg(before, "cd-1a-lat-s3").start.z).toBeCloseTo((gained * 0.25) / 12, 2);
    expect(riser.end.z).toBe(seg(before, "cd-1a-lat-s3").end.z);
  });

  it("a cleanout on a leg rides along at its distance from the turn", async () => {
    const drawn = await stackModel();
    const { model: before } = await run(drawn, (ctx) => void ctx.edit({ type: "place_run_accessory", accessoryId: "cd-1a-co", segmentId: "cd-1a-lat-s2", atMm: 2 * 304.8, family: "dwv.cleanout_wye" }));
    const { model: m } = await run(before, (ctx) => void plumbing.moveStack(ctx, { stack: "cd-1a-s1", by: { x: ft(1), y: ft(1) } }));
    expect(validateModel(m)).toEqual([]);
    const east = seg(m, "cd-1a-lat-s2");
    const co = fit(m, "cd-1a-co");
    expect(co.host).toEqual(fit(before, "cd-1a-co").host);
    const along = { x: co.position.x - east.start.x, y: co.position.y - east.start.y, z: co.position.z - east.start.z };
    expect(Math.hypot(along.x, along.y, along.z)).toBeCloseTo(2 * 304.8, 2);
    expect(along.y).toBeCloseTo(0, 3);
    expect(along.z / along.x).toBeCloseTo(slopeOf(east), 5);
  });

  it("refuses, naming the leg, when the move would shrink a leg shorter than its fittings need", async () => {
    const m = await stackModel();
    const why = await refusalOf(m, (ctx) => void plumbing.moveStack(ctx, { stack: "cd-1a-s1", by: { x: ft(-5.9), y: ft(0) } }));
    expect(why).toContain("(move_elements) was refused: 1\" PVC condensate pipe (cd-1a-lat-s2) would shrink to");
    expect(why).toContain("Move the stack less that way, or re-route the lateral");
  });
});
