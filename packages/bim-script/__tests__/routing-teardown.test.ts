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
