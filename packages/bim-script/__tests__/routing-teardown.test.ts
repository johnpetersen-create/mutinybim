/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  executeCommand,
  orphanedFittingReason,
  validateModel,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
  type RunFitting,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, equipment, routes, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

function baseModel(): ModelState {
  return {
    modelId: "script-routing-teardown",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function runCmds(m: ModelState, cmds: readonly Command[]): ModelState {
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

describe("@permitzip/bim-script routing teardown helpers and vertical bottom-face branch drops", () => {
  it("routes.removeBranch cleanly strips segments, elbows, and hosted takeoff while leaving trunk intact for re-routing", async () => {
    let m = runCmds(baseModel(), [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);

    const setup = defineScript({
      kind: "route",
      reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting"] },
      parameters: {},
      run(ctx) {
        const diff = equipment.place(ctx, {
          level: "L1",
          type: "builtin:supply-diffuser-24@1",
          at: { x: units.ft(18), y: units.ft(10) },
          height: units.ft(9),
          mark: "SD-1",
        });
        const main = routes.along(ctx, {
          id: "main",
          level: "L1",
          domain: "duct",
          size: routes.rect(units.in(16), units.in(10)),
          system: { id: "sa-1", kind: "supply_air" },
          height: units.ft(11),
          points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(30), y: units.ft(0) }],
        });
        routes.branch(ctx, {
          id: "br-old",
          trunk: main.segment(1),
          level: "L1",
          domain: "duct",
          size: routes.round(units.in(8)),
          system: { id: "sa-1", kind: "supply_air" },
          height: units.ft(11),
          points: [{ x: units.ft(10), y: units.ft(0) }, { x: units.ft(10), y: units.ft(10) }, { x: units.ft(18), y: units.ft(10) }],
          to: { kind: "part", partId: diff.id, connectorId: "neck" },
        });
      },
    });
    const r1 = await runScript(setup, {
      slice: { ...sliceModel(m, setup.manifest.reads), features: Object.values(PROTOCOL_FEATURES) },
      values: {},
      scriptHash: "setup-branch",
    });
    expect(r1.kind).toBe("edits");
    if (r1.kind !== "edits") throw new Error("expected edits");
    m = runCmds(m, r1.batches);

    const sd = Object.values(m.elements).find((e) => e.kind === "part" && e.mark === "SD-1");
    expect(sd).toBeDefined();

    // Remove the branch via `from: { part, connector }` and route a replacement branch!
    const reroute = defineScript({
      kind: "route",
      reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting"] },
      parameters: {},
      run(ctx) {
        const removed = routes.removeBranch(ctx, { from: { part: sd!.id, connector: "neck" } });
        ctx.report("removed", {
          removedCount: removed.removedIds.length,
          takeoffCount: removed.takeoffIds.length,
          trunkIds: removed.trunkIds,
          freedParts: removed.freedParts,
        });
        routes.branch(ctx, {
          id: "br-new",
          trunk: "main-s1",
          level: "L1",
          domain: "duct",
          size: routes.round(units.in(8)),
          system: { id: "sa-1", kind: "supply_air" },
          height: units.ft(11),
          points: [{ x: units.ft(14), y: units.ft(0) }, { x: units.ft(14), y: units.ft(10) }, { x: units.ft(18), y: units.ft(10) }],
          to: { kind: "part", partId: sd!.id, connectorId: "neck" },
        });
      },
    });
    const r2 = await runScript(reroute, {
      slice: { ...sliceModel(m, reroute.manifest.reads), features: Object.values(PROTOCOL_FEATURES) },
      values: {},
      scriptHash: "reroute-branch",
    });
    expect(r2.kind).toBe("edits");
    if (r2.kind !== "edits") throw new Error("expected edits");
    m = runCmds(m, r2.batches);

    // Zero old branch segments or fittings remain; zero orphaned fittings exist anywhere!
    expect(Object.keys(m.elements).filter((id) => id.startsWith("br-old-"))).toEqual([]);
    const orphans = Object.values(m.elements).filter(
      (e): e is RunFitting => e.kind === "run_fitting" && orphanedFittingReason(m.elements, e) !== null,
    );
    expect(orphans).toEqual([]);
    expect(validateModel(m)).toEqual([]);
  });

  it("routes.removeBranch keepTakeoff leaves the takeoff on the trunk and names its port for the next branch (#281)", async () => {
    let m = runCmds(baseModel(), [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);
    const script = defineScript({
      kind: "route",
      reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
      parameters: {},
      run(ctx) {
        const pipe = { level: "L1", domain: "pipe", size: routes.pipe(units.in(1), "copper"), system: { id: "cw", kind: "domestic_cold_water" }, height: units.ft(9) } as const;
        const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
        const main = routes.along(ctx, { ...pipe, id: "main", points: [at(0, 0), at(20, 0)] });
        const old = routes.branch(ctx, { ...pipe, id: "old", trunk: main.segment(1), points: [at(10, 0), at(10, 6), at(14, 6)] });
        const removed = routes.removeBranch(ctx, { from: old, keepTakeoff: true });
        ctx.report("removed", removed);
        const port = removed.openPorts[0]!;
        routes.along(ctx, { ...pipe, id: "new", from: routes.atRunEnd(port.elementId, port.port), points: [at(10, 4)] });
      },
    });
    const r = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "keep-takeoff" });
    if (r.kind !== "edits") throw new Error(JSON.stringify(r));
    m = runCmds(m, r.batches);
    const trunk = m.elements["main-s1"] as { branches: readonly string[] };
    expect(trunk.branches).toHaveLength(1);
    expect((m.elements[trunk.branches[0]!] as RunFitting).ports[0]!.link?.elementId).toMatch(/^new-/);
    expect(Object.keys(m.elements).filter((id) => id.startsWith("old-") && id !== trunk.branches[0])).toEqual([]);
    expect(validateModel(m)).toEqual([]);
  });

  it("refuses a typo before it can remove a takeoff", async () => {
    const script = defineScript({
      kind: "route", reads: { kinds: ["run_segment", "run_fitting"] }, parameters: {},
      run(ctx) {
        const spec = { from: "old-s1", keepTakeof: true };
        routes.removeBranch(ctx, spec);
      },
    });
    await expect(runScript(script, { slice: sliceModel(baseModel(), script.manifest.reads), values: {}, scriptHash: "bad-option" })).rejects.toThrow(/keepTakeof.*keepTakeoff/);
  });

  it.each(["cap", "cascade", "leave"] as const)("reports only ports left open on surviving trunks (%s)", async (mode) => {
    const m = runCmds(baseModel(), [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);
    let removed: ReturnType<typeof routes.removeBranch> | undefined;
    const script = defineScript({
      kind: "route", reads: { levels: true, kinds: ["run_segment", "run_fitting"] }, parameters: {},
      run(ctx) {
        const pipe = { level: "L1", domain: "pipe", size: routes.pipe(units.in(1), "copper"), system: { id: "cw", kind: "domestic_cold_water" }, height: units.ft(9) } as const;
        const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
        const main = routes.along(ctx, { ...pipe, id: "main", points: [at(0, 0), at(20, 0)] });
        const old = routes.branch(ctx, { ...pipe, id: "old", trunk: main.segment(1), points: [at(10, 0), at(10, 12)] });
        routes.branch(ctx, { ...pipe, id: "nested", trunk: old.segment(1), points: [at(10, 6), at(14, 6)] });
        removed = routes.removeBranch(ctx, { from: old, keepTakeoff: true, ...(mode === "cascade" ? { policy: "cascade" } : { openEnds: mode }) });
      },
    });
    const r = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "nested-takeoff" });
    if (r.kind !== "edits") throw new Error(JSON.stringify(r));
    const after = runCmds(m, r.batches);
    const tee = after.elements[(after.elements["main-s1"] as RunSegment).branches[0]!] as RunFitting;
    expect(removed?.takeoffIds).toEqual([tee.id]);
    expect(removed?.removedIds).toContain("nested-s1");
    expect(Object.keys(after.elements).filter((id) => id.startsWith("nested-"))).toEqual([]);
    expect(removed?.openPorts).toEqual(mode === "leave" ? [{ elementId: tee.id, port: tee.ports[0]!.id }] : []);
    const link = tee.ports[0]!.link;
    if (mode === "leave") expect(link).toBeUndefined();
    else expect(after.elements[link!.elementId]).toMatchObject({ fittingType: "cap" });
    expect(validateModel(after)).toEqual([]);
  });

  it("routes.deleteRun strips a run by prefix and routes.branch supports omitted points on vertical bottom-face drops", async () => {
    let m = runCmds(baseModel(), [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);

    const script = defineScript({
      kind: "route",
      reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting"] },
      parameters: {},
      run(ctx) {
        const diff = equipment.place(ctx, {
          level: "L1",
          type: "builtin:supply-diffuser-24@1",
          at: { x: units.ft(12), y: units.ft(0) },
          height: units.ft(9),
          mark: "SD-DROP",
        });
        const trunk = routes.along(ctx, {
          id: "flat-main",
          level: "L1",
          domain: "duct",
          size: routes.rect(units.in(12), units.in(6)),
          system: { id: "sa-1", kind: "supply_air" },
          height: units.ft(11),
          points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(24), y: units.ft(0) }],
        });
        // 10" round drop off bottom face of 12"×6" trunk with omitted `points`!
        routes.branch(ctx, {
          id: "vdrop",
          trunk: trunk.segment(1),
          face: "bottom",
          level: "L1",
          domain: "duct",
          size: routes.round(units.in(10)),
          system: { id: "sa-1", kind: "supply_air" },
          height: units.ft(11),
          to: { kind: "part", partId: diff.id, connectorId: "neck" },
        });
        const temp = routes.along(ctx, {
          id: "scratch-cw",
          level: "L1",
          domain: "pipe",
          size: routes.pipe(units.in(1), "copper"),
          system: { id: "cw-1", kind: "domestic_cold_water" },
          height: units.ft(9),
          points: [{ x: units.ft(0), y: units.ft(6) }, { x: units.ft(10), y: units.ft(6) }, { x: units.ft(10), y: units.ft(12) }],
        });
        routes.deleteRun(ctx, { prefix: temp.prefix });
      },
    });

    const res = await runScript(script, {
      slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) },
      values: {},
      scriptHash: "delete-run-and-vdrop",
    });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits") throw new Error("expected edits");
    m = runCmds(m, res.batches);

    // Scratch run and all its elbows are completely gone.
    expect(Object.keys(m.elements).filter((id) => id.startsWith("scratch-cw-"))).toEqual([]);
    // Vertical bottom-face drop succeeded with 1 segment and bottom-face tap.
    const dropSegs = Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("vdrop-"));
    expect(dropSegs).toHaveLength(1);
    const tap = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.id.startsWith("vdrop-"));
    expect(tap?.host?.face).toBe("bottom");
    expect(validateModel(m)).toEqual([]);
  });

  it("routes.deleteRun says what happens to the run end it leaves open: openEnds refuse stops, cap caps", async () => {
    let m = runCmds(baseModel(), [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);
    const setup = defineScript({
      kind: "route",
      reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
      parameters: {},
      run(ctx) {
        const cw = { id: "cw-1", kind: "domestic_cold_water" } as const;
        routes.along(ctx, { id: "main", level: "L1", domain: "pipe", size: routes.pipe(units.in(1), "copper"), system: cw, height: units.ft(9), points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(20), y: units.ft(0) }] });
        routes.along(ctx, { id: "ext", from: routes.atRunEnd("main-s1", "end"), level: "L1", domain: "pipe", size: routes.pipe(units.in(1), "copper"), system: cw, height: units.ft(9), points: [{ x: units.ft(30), y: units.ft(0) }] });
      },
    });
    const r1 = await runScript(setup, { slice: { ...sliceModel(m, setup.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "open-ends-setup" });
    if (r1.kind !== "edits") throw new Error(`expected edits, got ${JSON.stringify(r1)}`);
    m = runCmds(m, r1.batches);
    expect(Object.keys(m.elements).some((id) => id.startsWith("ext-"))).toBe(true);

    const remove = (openEnds: "refuse" | "cap") =>
      defineScript({
        kind: "route",
        reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
        parameters: {},
        run(ctx) {
          routes.deleteRun(ctx, { prefix: "ext", openEnds });
        },
      });
    const refusing = remove("refuse");
    await expect(runScript(refusing, { slice: { ...sliceModel(m, refusing.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "open-ends-refuse" })).rejects.toThrow(
      /Nothing deleted: this would leave 1 open end: .*\(main-s1\) at its end\. Cap the run end \(openEnds "cap"\).*checks\.openEnds/,
    );

    const capping = remove("cap");
    const capped = await runScript(capping, { slice: { ...sliceModel(m, capping.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "open-ends-cap" });
    if (capped.kind !== "edits") throw new Error(`expected edits, got ${JSON.stringify(capped)}`);
    m = runCmds(m, capped.batches);
    expect(Object.keys(m.elements).filter((id) => id.startsWith("ext-"))).toEqual([]);
    const main = m.elements["main-s1"] as RunSegment;
    expect(main.links.end?.elementId).toBe("main-s1-cap-end");
    expect(validateModel(m)).toEqual([]);
  });
});

it("keeps the stacks when a collector goes, and previews it first (#377)", async () => {
  const cond = { level: "L1", domain: "pipe", system: { id: "cond", kind: "condensate" } } as const;
  let m = runCmds(baseModel(), [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, { type: "create_sheet", sheetId: "s1", number: "P-1", name: "Plan" }]);
  const step = async (run: (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => void, all = true) => {
    const script = defineScript({ kind: "route", reads: all ? { all: true } : { kinds: ["run_segment", "run_fitting"] }, parameters: {}, run });
    return runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "keep-377" });
  };
  const drawn = await step((ctx) => {
    const main = routes.along(ctx, { ...cond, id: "col", size: routes.pipe(units.in(4), "pvc"), height: units.ft(5), points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(40), y: units.ft(0) }] });
    for (const x of [10, 20, 30]) {
      const at = { x: units.ft(x), y: units.ft(8) };
      const stack = routes.along(ctx, { ...cond, id: `st-${x}`, size: routes.pipe(units.in(2), "pvc"), height: units.ft(14), points: [{ ...at, height: units.ft(14) }, { ...at, height: units.ft(8) }] });
      routes.connectInto(ctx, { from: [{ elementId: stack.segment(1), port: "end" }], into: main.segment(1), id: `in-${x}` });
    }
  });
  if (drawn.kind !== "edits") throw new Error(JSON.stringify(drawn));
  m = runCmds(m, drawn.batches);
  const stackIds = Object.keys(m.elements).filter((id) => id.startsWith("st-"));

  let preview: ReturnType<typeof routes.previewDelete> | undefined;
  let removed: readonly string[] = [];
  const gone = await step((ctx) => {
    preview = routes.previewDelete(ctx, { segment: "col-s1", includeSubBranches: false });
    removed = routes.deleteRun(ctx, { segment: "col-s1", includeSubBranches: false }).removedIds;
  });
  if (gone.kind !== "edits") throw new Error(JSON.stringify(gone));
  expect(preview).toMatchObject({ refused: null, selected: [{ id: "col-s1" }] });
  expect(preview!.kept).toHaveLength(3);
  expect([...preview!.selected, ...preview!.alsoRemoved].map((p) => p.id).sort()).toEqual([...removed].sort());
  const after = runCmds(m, gone.batches);
  for (const id of stackIds) expect(after.elements[id]).toBeDefined();
  expect(Object.keys(m.elements).filter((id) => !after.elements[id]).sort()).toEqual([...removed].sort());

  // A misspelled option would quietly take every stack: it is refused instead.
  await expect(step((ctx) => { routes.deleteRun(ctx, { segment: "col-s1", includeSubBranch: false } as never); })).rejects.toThrow("includeSubBranch");
  // Tags outside what the script read would be missed, so a partial read is refused.
  await expect(step((ctx) => { ctx.report("preview", routes.previewDelete(ctx, { segment: "col-s1" }).refused ?? "ok"); }, false)).rejects.toThrow("reads: { all: true }");
});

it.each(["previewDelete", "deleteRun", "removeBranch"] as const)("routes.%s refuses a text branch switch before it can remove the stacks", async (helper) => {
  const m = runCmds(baseModel(), [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);
  const script = defineScript({
    kind: "route", reads: { all: true }, parameters: {},
    run(ctx) {
      const pipe = { level: "L1", domain: "pipe", size: routes.pipe(units.in(1), "copper"), system: { id: "cw-1", kind: "domestic_cold_water" }, height: units.ft(9) } as const;
      const main = routes.along(ctx, { ...pipe, id: "main", points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(20), y: units.ft(0) }] });
      routes.branch(ctx, { ...pipe, id: "arm", trunk: main.segment(1), points: [{ x: units.ft(10), y: units.ft(0) }, { x: units.ft(10), y: units.ft(6) }] });
      // A choice parameter or an imported value can arrive as text at runtime.
      const includeSubBranches = "false" as unknown as boolean;
      if (helper === "removeBranch") routes.removeBranch(ctx, { from: main, includeSubBranches });
      else if (helper === "deleteRun") routes.deleteRun(ctx, { handle: main, includeSubBranches });
      else ctx.report("Preview", routes.previewDelete(ctx, { handle: main, includeSubBranches }).alsoRemoved.length);
    },
  });
  await expect(runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "branch-switch" }))
    .rejects.toThrow("routes." + helper + ": includeSubBranches must be true or false.");
});
