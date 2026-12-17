/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, slopeInPerFt, withUpgradePolicy, type Command, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/vent-header-slope";
import { defineScript, resolveValues, routes, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

function emptyModel(): ModelState {
  const m: ModelState = { modelId: "vent-slope", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const r = withUpgradePolicy(() => true, () => executeCommand(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

function apply(m: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let cur = m;
    for (const c of commands) {
      const r = executeCommand(cur, c);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      cur = r.model;
    }
    return cur;
  });
}

async function run(script: typeof example, m: ModelState) {
  const output = await runScript(script, { slice: sliceModel(m, script.manifest.reads, [], SERVER_FEATURES), values: resolveValues(script.manifest), scriptHash: "sha256:vent-header-slope" });
  return output;
}

const seg = (m: ModelState, id: string): RunSegment => {
  const el = m.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
  return el;
};

describe("vent headers graded back to their stack (IPC 905.2)", () => {
  it("routes one header with a slope and grades the level one in place, in drain order", async () => {
    const m = emptyModel();
    const output = await run(example, m);
    if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
    const commands = output.batches.flatMap((b) => b.commands);
    expect(commands.find((c) => c.type === "route_run" && c.idPrefix === "demo-graded-new")).toMatchObject({ slopeInPerFt: 0.125 });
    expect(commands.filter((c) => c.type === "set_slope")).toEqual([
      { type: "set_slope", segmentId: "demo-graded-old-s1", inPerFt: 0.125, keep: "downstream" },
      { type: "set_slope", segmentId: "demo-graded-old-s2", inPerFt: 0.125, keep: "downstream", flow: "toward_start" },
      { type: "set_slope", segmentId: "demo-graded-branch-1-s1", inPerFt: 0.125, keep: "downstream", flow: "toward_start" },
      { type: "set_slope", segmentId: "demo-graded-branch-2-s1", inPerFt: 0.125, keep: "downstream", flow: "toward_start" },
    ]);
    const after = apply(m, commands);
    for (const id of ["demo-graded-new-s1", "demo-graded-old-s1", "demo-graded-old-s2"]) expect(slopeInPerFt(seg(after, id))).toBeCloseTo(0.125, 3);
    // Each falls toward the stack: the end nearer it is the lower one.
    const stack = seg(after, "demo-graded-stack-s1").start;
    const plan = (p: { x: number; y: number }) => Math.hypot(p.x - stack.x, p.y - stack.y);
    const old2 = seg(after, "demo-graded-old-s2");
    const old1 = seg(after, "demo-graded-old-s1");
    expect(Math.max(old2.start.z, old2.end.z)).toBeGreaterThan(Math.max(old1.start.z, old1.end.z) - 0.01);
    const near = plan(old1.start) < plan(old1.end) ? old1.start : old1.end;
    expect(near.z).toBeCloseTo(11 * 304.8, 1);
    // #1358: the double vent tee on the second piece rode up the graded centreline; both branch vents rose with it.
    const tee = Object.values(after.elements).find((el) => el.kind === "run_fitting" && el.host?.segmentId === "demo-graded-old-s2");
    if (tee?.kind !== "run_fitting" || !tee.host) throw new Error("no tee on the regraded header");
    expect(tee.family).toBe("dwv.double_vent_tee");
    const t = tee.host.s / Math.hypot(old2.end.x - old2.start.x, old2.end.y - old2.start.y, old2.end.z - old2.start.z);
    expect(tee.position.z).toBeCloseTo(old2.start.z + (old2.end.z - old2.start.z) * t, 2);
    expect(tee.position.z).toBeGreaterThan(11 * 304.8 + 1);
    expect(tee.ports.map((p) => p.link?.elementId).sort()).toEqual(["demo-graded-branch-1-s1", "demo-graded-branch-2-s1"]);
    for (const port of tee.ports) {
      const branch = seg(after, port.link!.elementId);
      const end = branch[port.link!.port as "start" | "end"];
      expect(Math.hypot(end.x - port.position.x, end.y - port.position.y, end.z - port.position.z)).toBeLessThan(0.01);
      expect(branch.end.z).toBeGreaterThan(branch.start.z);
      expect(slopeInPerFt(branch)).toBeCloseTo(0.125, 3);
      // Its drop stretched: the foot stayed at 5 ft.
      const drop = seg(after, port.link!.elementId.replace(/-s1$/, "-s2"));
      expect(Math.min(drop.start.z, drop.end.z)).toBeCloseTo(5 * 304.8, 1);
    }
  });

  it("leaves a piece already at the slope alone, and refuses pieces out of drain order", async () => {
    const graded = defineScript({
      kind: "route",
      reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
      run(ctx) {
        const base = { level: "L1", domain: "pipe" as const, system: { id: "v", kind: "vent" as const }, size: routes.pipe(units.in(2), "pvc") };
        const slope = { rise: units.in(0.125), per: units.ft(1) };
        const h = routes.along(ctx, { ...base, id: "h", height: units.ft(9), slope, points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(12), y: units.ft(0) }] });
        const done = routes.slope(ctx, { segments: [h.segment(1)], slope, toward: "end" });
        if (done.length !== 0) throw new Error(`regraded ${done.join(", ")}, which was already at the slope`);
        const far = routes.along(ctx, { ...base, id: "far", height: units.ft(9), points: [{ x: units.ft(40), y: units.ft(0) }, { x: units.ft(50), y: units.ft(0) }] });
        routes.slope(ctx, { segments: [h.segment(1), far.segment(1)], slope });
      },
    });
    await expect(run(graded as typeof example, emptyModel())).rejects.toThrow(/doesn't join h-s1; list the pieces in the order the run drains/);
  });
});
