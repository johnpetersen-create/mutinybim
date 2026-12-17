/**
 * @jest-environment node
 *
 * `routes.branch({ trunk: <vertical riser>, face: "top", to })` goes on up out
 * of the riser's top, straight into a connector directly above it:
 *
 * - a top that is an elbow turning into the trap arm becomes the system's
 *   sanitary tee (`elbow_to_tee`, `runOn: "shortest"`), and the vent rises
 *   straight up into an air admittance valve, through a reducer;
 * - an open top routes straight up, as `routes.along` from the open end does.
 *
 * Refused in words: a top joined to something other than a two-way elbow,
 * points given (the run is straight), no `to`, and a valve too close above
 * the corner for the tee and the shortest straight piece.
 */
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type Revision, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, checks, defineScript, equipment, parts, routes, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const ft = units.ft;
const inch = units.in;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const READS = { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system"] };
const san = { id: "san-1", kind: "sanitary", name: "Sanitary" } as const;
const vent = { id: "vent-1", kind: "vent", name: "Vent" } as const;
const pipe = (inches: number) => routes.pipe(inch(inches), "pvc");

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

async function run(m: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "route", reads: READS, parameters: {}, run: body });
  const r = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "branch-riser-top" });
  if (r.kind === "edits") return apply(m, r.batches);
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

/** A lavatory's 2 in. riser from 1 ft up to 2 ft, turning there into a 2 ft trap arm (or open at the top), and a 1½ in. valve `gapIn` above the top. */
async function lavatory(gapIn: number, top: "elbow" | "open" = "elbow"): Promise<ModelState> {
  const empty: ModelState = { modelId: "riser-top", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(empty, (ctx) => {
    const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const valve = parts.part("Air admittance valve", { type: "1½ in.", category: "generic" });
    valve.box({ length: inch(3), width: inch(3), height: inch(3) });
    valve.connector("bottom", { id: "vent_in", label: "Vent inlet", domain: "pipe", systemKind: "vent", shape: "round", diameter: inch(1.5), flowDirection: "in" });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "t.aav", definition: valve.build() }] });
    const points = top === "elbow" ? [at(0, 0), { ...at(0, 0), height: ft(2) }, at(2, 0)] : [at(0, 0), { ...at(0, 0), height: ft(2) }];
    routes.along(ctx, { id: "lav", level, domain: "pipe", size: pipe(2), system: san, height: ft(1), flow: "against_points", points });
    equipment.place(ctx, { id: "aav", level, type: "t.aav", at: at(0, 0), height: units.mm(2 * 304.8 + gapIn * 25.4), mark: "AAV-1" });
  });
}
const upOutOfTop = (ctx: ScriptContext, extra: Record<string, unknown> = {}) =>
  routes.branch(ctx, { id: "v", trunk: "lav-s1", face: "top", level: "L1", domain: "pipe", size: pipe(1.5), system: vent, to: routes.atConnector("aav", "vent_in"), ...extra });

describe("routes.branch face top out of a vertical riser", () => {
  it("makes the riser's top elbow the sanitary tee and rises straight into the valve 6 in. above", async () => {
    const before = await lavatory(6);
    expect(Object.values(before.elements).some((e) => e.kind === "run_fitting" && e.fittingType === "elbow")).toBe(true);
    const m = await run(before, (ctx) => {
      upOutOfTop(ctx);
      const open = checks.openEnds(ctx, { ids: ["aav"] });
      if (open.total !== 0) throw new Error(open.summary);
    });
    const tee = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.host?.segmentId === "lav-s1");
    expect(tee).toMatchObject({ family: "dwv.sanitary_tee", systemId: "san-1" });
    expect(Object.values(m.elements).some((e) => e.kind === "run_fitting" && e.fittingType === "elbow")).toBe(false);
    const riser = m.elements["lav-s1"] as RunSegment;
    expect(riser.end.z - 2 * 304.8).toBeCloseTo(100, 3);
    expect(m.elements["v-s1"]).toMatchObject({ systemId: "vent-1", start: { x: 0, y: 0, z: riser.end.z }, end: { x: 0, y: 0, z: 2 * 304.8 + 6 * 25.4 }, links: { end: { elementId: "aav", port: "vent_in" } } });
    expect(m.elements["v-f1"]).toMatchObject({ fittingType: "transition" });
    expect(validateModel(m)).toEqual([]);
  });

  it("rises straight up from an open top, as routes.along does", async () => {
    const m = await run(await lavatory(4, "open"), (ctx) => void upOutOfTop(ctx));
    expect(m.elements["v-s1"]).toMatchObject({ start: { z: 2 * 304.8 }, end: { z: 2 * 304.8 + 4 * 25.4 }, links: { start: { elementId: "v-f1" }, end: { elementId: "aav", port: "vent_in" } } });
  });

  it.each([false, true])("continues a valid plumb piece with a small plan residual (reversed %s)", async (reversed) => {
    const before = await lavatory(4, "open");
    const seg = before.elements["lav-s1"] as RunSegment;
    // A plumb piece may retain a few micrometres of plan residual. Its connector
    // may also be within the separate 0.5 mm mating tolerance of the other end.
    const lower = { ...seg.start, x: 0.259 };
    const upper = { ...seg.end, x: 0.25 };
    const riser = { ...seg, start: reversed ? upper : lower, end: reversed ? lower : upper };
    const source = { ...before, elements: { ...before.elements, [seg.id]: riser } };
    expect(validateModel(source)).toEqual([]);
    const routed = await run(source, (ctx) => void upOutOfTop(ctx));
    expect(routed.elements["v-s1"]).toMatchObject({ start: upper, end: { x: upper.x, y: upper.y }, links: { end: { elementId: "aav" } } });
    expect(validateModel(routed)).toEqual([]);
  });

  it("refuses a valve too close above the corner for the tee and the shortest straight piece, with both heights", async () => {
    expect(await refusalOf(await lavatory(4), (ctx) => void upOutOfTop(ctx))).toMatch(/AAV-1's vent inlet is 0'-[\d /]+" above the end of .*straight piece joining them is too short/);
  });

  it("refuses points, and a top joined to something other than a two-way elbow", async () => {
    const m = await lavatory(6);
    expect(await refusalOf(m, (ctx) => void upOutOfTop(ctx, { points: [at(0, 0)] }))).toMatch(/rises straight into `to`: leave out points/);
    const teed = await run(m, (ctx) => void upOutOfTop(ctx));
    // Its top is now the vent's reducer: nothing more goes up out of it.
    expect(await refusalOf(teed, (ctx) => void upOutOfTop(ctx, { id: "v2" }))).toMatch(/The top of lav-s1 joins a transition, so a run can't go on up out of it/);
  });
});
