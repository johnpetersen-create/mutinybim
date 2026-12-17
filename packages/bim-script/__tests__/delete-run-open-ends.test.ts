/**
 * @jest-environment node
 *
 * `routes.deleteRun` on some pieces of a run leaves no fitting joined to one
 * side only, and the apply summary's "run ends left open" agrees with
 * `checks.openEnds` on the saved model (a later step that routes to the
 * freed end isn't reported as leaving it open).
 */
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type Revision, type RunSegment } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, checks, defineScript, routes, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const ft = units.ft;
const READS = { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "load_point"] };

interface Applied {
  readonly model: ModelState;
  readonly summary: readonly string[];
  readonly report: readonly { label: string; value: unknown }[];
}

/** Runs `body` as a route script on `m`, applies each batch it sends as the server would, and keeps what each said. */
async function run(m: ModelState, body: (ctx: ScriptContext) => void): Promise<Applied> {
  const script = defineScript({ kind: "route", reads: READS, parameters: {}, run: body });
  const r = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "delete-run-open-ends" });
  if (r.kind !== "edits") throw new Error(`unexpected script result ${r.kind}`);
  const summary: string[] = [];
  const model = withUpgradePolicy(() => true, () => {
    let cur = m;
    for (const c of r.batches as readonly Command[]) {
      const res = executeCommand(cur, c);
      if (!res.ok) throw new Error(`${c.type}: ${res.error.message}`);
      summary.push(...(res.summary ?? []));
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  });
  return { model, summary, report: r.report ?? [] };
}

const refusalOf = async (m: ModelState, body: (ctx: ScriptContext) => void): Promise<string> => {
  try {
    await run(m, body);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected the script to stop");
};

const cd = { id: "cd-1", kind: "condensate", name: "Condensate" } as const;
const pipe = routes.pipe(units.in(1), "pvc");

/** A unit's condensate discharge: north 5 ft, east 5 ft, then down into the stack piece below (s1, f1, s2, f2, s3). */
async function dischargeModel(): Promise<ModelState> {
  const empty: ModelState = { modelId: "delete-run-open-ends", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const { model } = await run(empty, (ctx) => {
    const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    routes.along(ctx, {
      id: "cd-1a-dis", level, domain: "pipe", system: cd, size: pipe, height: ft(9), pumped: true,
      points: [{ x: ft(0), y: ft(0) }, { x: ft(0), y: ft(5) }, { x: ft(5), y: ft(5) }, { x: ft(5), y: ft(5), height: ft(1) }],
    });
  });
  expect(Object.keys(model.elements).filter((id) => id.startsWith("cd-1a-dis-")).sort()).toEqual(["cd-1a-dis-f1", "cd-1a-dis-f2", "cd-1a-dis-s1", "cd-1a-dis-s2", "cd-1a-dis-s3"]);
  return model;
}

const seg = (m: ModelState, id: string): RunSegment => {
  const el = m.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
  return el;
};

describe("routes.deleteRun leaves no one-sided fittings (#1267, #1268)", () => {
  it("deleting two pieces also takes the elbow joined only to the kept piece, and that end is open and can be routed to", async () => {
    const before = await dischargeModel();
    let removed: readonly string[] = [];
    const { model, summary } = await run(before, (ctx) => {
      removed = routes.deleteRun(ctx, { ids: ["cd-1a-dis-s1", "cd-1a-dis-s2"] }).removedIds;
    });
    expect([...removed].sort()).toEqual(["cd-1a-dis-f1", "cd-1a-dis-f2", "cd-1a-dis-s1", "cd-1a-dis-s2"]);
    expect(model.elements["cd-1a-dis-f2"]).toBeUndefined();
    expect(seg(model, "cd-1a-dis-s3").links.start).toBeUndefined();
    expect(validateModel(model)).toEqual([]);
    // The summary and the read-back agree: one run end left open, and it is the kept piece's top.
    expect(summary).toContain("1 run end is left open");
    const { report } = await run(model, (ctx) => ctx.report("open", checks.openEnds(ctx, { domains: ["pipe"] })));
    const open = report.find((r) => r.label === "open")?.value as { runEnds: { elementId: string; port: string }[] };
    expect(open.runEnds.map((e) => `${e.elementId}.${e.port}`).sort()).toEqual(["cd-1a-dis-s3.end", "cd-1a-dis-s3.start"]);

    // A route to that end lands (it was refused with "That end of 1" PVC condensate pipe is already connected").
    const rerouted = await run(model, (ctx) => {
      routes.along(ctx, { id: "cd-1a-new", level: "L1", domain: "pipe", system: cd, size: pipe, height: ft(10), pumped: true, from: routes.atRunEnd("cd-1a-dis-s3", "start"), points: [{ x: ft(5), y: ft(9) }] });
    });
    expect(seg(rerouted.model, "cd-1a-dis-s3").links.start).toBeDefined();
  });

  it("a script that deletes pieces and routes back to the freed end does not say that end is left open", async () => {
    const before = await dischargeModel();
    const { model, summary } = await run(before, (ctx) => {
      routes.deleteRun(ctx, { ids: ["cd-1a-dis-s1", "cd-1a-dis-s2"] });
      routes.along(ctx, { id: "cd-1a-new", level: "L1", domain: "pipe", system: cd, size: pipe, height: ft(10), pumped: true, from: routes.atRunEnd("cd-1a-dis-s3", "start"), points: [{ x: ft(5), y: ft(9) }] });
    });
    expect(summary.filter((line) => line.includes("left open"))).toEqual([]);
    expect(seg(model, "cd-1a-dis-s3").links.start).toBeDefined();
  });

  it("takes a run id with a trailing hyphen, and says what prefix means when nothing matches", async () => {
    const before = await dischargeModel();
    const { model } = await run(before, (ctx) => void routes.deleteRun(ctx, { prefix: "cd-1a-dis-" }));
    expect(Object.keys(model.elements).filter((id) => id.startsWith("cd-1a-dis"))).toEqual([]);
    const why = await refusalOf(before, (ctx) => void routes.deleteRun(ctx, { prefix: "cd-1a-di" }));
    expect(why).toContain("routes.deleteRun found no run segments or fittings matching cd-1a-di.");
    expect(why).toContain("`prefix` matches a run's id, the part before -s1 and -f1: for the pieces cd-1a-dis-s1 and cd-1a-dis-f1, pass { prefix: \"cd-1a-dis\" }.");
    expect(why).toContain('Runs whose pieces start with "cd-1a-di": cd-1a-dis.');
  });
});
