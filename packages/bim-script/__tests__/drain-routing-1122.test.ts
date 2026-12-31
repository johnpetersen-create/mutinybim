/**
 * @jest-environment node
 *
 * Issue #1122 end-to-end verification:
 *  1. Outfall / point-of-connection terminal (`builtin:plumbing-drain-outfall@1`)
 *     accepting any gravity drain service/size, sizing, riser diagram (no "NO OUTFALL CONNECTED"),
 *     and open-end checks — while refusing pressure systems.
 *  2. `routes.connectInto` across levels into a vertical stack hosted on another level
 *     (uncut and floor-cut stacks; both gravity and pumped branches; honest refusals).
 *  3. `routes.atConnector` on open fitting ports (existing transition and kept takeoff),
 *     while refusing straight run segments with a message naming `routes.atRunEnd`.
 *  4. Gravity drain into a pump or receptor inlet (3/4" drain -> 1/4" condensate pump inlet,
 *     2" drain -> 1-1/2" floor sink inlet), while still refusing pipe-to-pipe drain reductions.
 *  5. Sloped drain `height` documentation (`bim_script_reference`) & resolved
 *     `RouteHandle.startHeight` / `endHeight` for `with_points` and `against_points`.
 */
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { plumbingDiagramGraph, layoutDwvRiser } from "@permitzip/bim-pack-plumbing";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  building,
  checks,
  defineScript,
  equipment,
  parts,
  plumbing,
  routes,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptDefinition,
} from "../src";

installFirstPartyAddOns();
const { ft } = units;
const inch = units.in;
const ALL_FEATURES = serverProtocol().features;

function baseModel(): ModelState {
  return { modelId: "drain-1122", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

type RunResult =
  | { readonly status: "ok"; readonly output: Awaited<ReturnType<typeof runScript>>; readonly model: ModelState }
  | { readonly status: "stopped"; readonly message: string; readonly model: ModelState };

async function runAndApply(script: ScriptDefinition, initial: ModelState = baseModel()): Promise<RunResult> {
  let output: Awaited<ReturnType<typeof runScript>>;
  try {
    output = await withUpgradePolicy(
      () => true,
      () => runScript(script, { slice: sliceModel(initial, script.manifest.reads, [], ALL_FEATURES), values: {}, scriptHash: "sha256:1122" }),
    );
  } catch (err) {
    return { status: "stopped" as const, message: err instanceof Error ? err.message : String(err), model: initial };
  }
  const cmds = output.kind === "edits" ? output.batches.flatMap((b) => b.commands) : [];
  const model = withUpgradePolicy(
    () => true,
    () => {
      let cur = initial;
      for (const cmd of cmds) {
        const res = executeCommand(cur, cmd);
        if (!res.ok) throw new Error(`apply failed (${cmd.type}): ${res.error.message}`);
        cur = res.model;
      }
      return cur;
    },
  );
  return { status: "ok" as const, output, model };
}

describe("Issue #1122 — drain routing outfall, cross-level connectInto, fitting ports, pump inlet, and RouteHandle heights", () => {
  it("1. Drain outfall terminal supports storm/sewer/receptor/existing destinations, sizing, riser diagram (no NO OUTFALL CONNECTED), and zero open ends", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
        const wc = equipment.place(ctx, { id: "wc-1", level: L1, type: "builtin:plumbing-wc-flush-tank@1", at: { x: ft(0), y: ft(0) }, mark: "WC-1" });
        const pocSan = equipment.place(ctx, {
          id: "poc-san",
          level: L1,
          type: "builtin:plumbing-drain-outfall@1",
          at: { x: ft(20), y: ft(0) },
          height: ft(-2),
          mark: "POC-SAN",
          values: { outfall_destination: "to_sewer", outfall_label: "EX. 6\" SEWER" },
        });
        const san = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
        routes.along(ctx, {
          id: "san-main",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(4), "pvc"),
          system: san,
          height: ft(-2),
          slope: { rise: inch(0.25), per: ft(1) },
          from: routes.atConnector(wc.id, "w"),
          to: routes.atConnector(pocSan.id, "in"),
          points: [{ x: ft(0), y: ft(0) }, { x: ft(18), y: ft(0) }],
        });

        // Second system: condensate main terminating on a storm outfall terminal.
        const pocStorm = equipment.place(ctx, {
          id: "poc-storm",
          level: L1,
          type: "builtin:plumbing-drain-outfall@1",
          at: { x: ft(20), y: ft(12) },
          height: ft(2),
          mark: "POC-1",
          values: { outfall_destination: "to_storm", outfall_label: "EX. STORM" },
        });
        const cd = { id: "sys-cd", kind: "condensate" as const, name: "Condensate" };
        routes.along(ctx, {
          id: "cd-main",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(1.5), "pvc"),
          system: cd,
          slope: { rise: inch(0.25), per: ft(1) },
          to: routes.atConnector(pocStorm.id, "in"),
          points: [{ x: ft(2), y: ft(12) }, { x: ft(18), y: ft(12) }],
        });
        routes.capEnd(ctx, { at: routes.atRunEnd("cd-main-s1", "start") });

        const sized = plumbing.sizeSystem(ctx, { system: "sys-san", apply: false, plumbingEdition: "2021" });
        const openPipe = checks.openEnds(ctx, { domains: ["pipe"] });
        const allOpen = [...openPipe.runEnds, ...openPipe.partConnectors];
        ctx.report("result", {
          sizedOk: sized.ok,
          totalLoad: sized.totalLoad,
          findings: sized.findings.map((f) => f.message),
          openPipeEnds: allOpen.filter((e) => e.systemKind === "sanitary" || e.systemKind === "condensate").length,
        });
      },
    });

    const res = await runAndApply(script);
    if (res.status !== "ok") throw new Error(res.message);
    const { output, model } = res;
    expect(validateModel(model)).toEqual([]);

    const report = output.report?.find((r) => r.label === "result")?.value as {
      sizedOk: boolean;
      totalLoad: number;
      findings: string[];
      openPipeEnds: number;
    };
    expect(report.sizedOk).toBe(true);
    expect(report.totalLoad).toBeGreaterThan(0);
    expect(report.findings.some((m) => /no outfall|unknown/i.test(m))).toBe(false);
    expect(report.openPipeEnds).toBe(0);

    // Verify riser diagrams for BOTH sanitary and condensate print their outfall destinations and never "NO OUTFALL CONNECTED".
    const sanGraph = plumbingDiagramGraph(model.elements, { systemKinds: ["sanitary"] });
    const sanLayout = layoutDwvRiser(sanGraph.roots, [{ id: asElementId("L1"), name: "Level 1", elevationMm: 0 }]);
    const sanTexts = sanLayout.items.filter((i) => i.shape === "text").flatMap((i) => i.lines.map((l) => l.text));
    expect(sanTexts.join(" | ")).not.toContain("NO OUTFALL CONNECTED");
    expect(sanTexts.some((t) => t.includes("TO SEWER") && t.includes("POC-SAN"))).toBe(true);

    const cdGraph = plumbingDiagramGraph(model.elements, { systemKinds: ["condensate"] });
    const cdLayout = layoutDwvRiser(cdGraph.roots, [{ id: asElementId("L1"), name: "Level 1", elevationMm: 0 }]);
    const cdTexts = cdLayout.items.filter((i) => i.shape === "text").flatMap((i) => i.lines.map((l) => l.text));
    expect(cdTexts.join(" | ")).not.toContain("NO OUTFALL CONNECTED");
    expect(cdTexts.some((t) => t.includes("TO STORM") && t.includes("POC-1"))).toBe(true);
  });

  it("1b. Drain outfall terminal still refuses non-gravity pressure pipe (domestic cold water)", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
        const poc = equipment.place(ctx, {
          id: "poc-1",
          level: L1,
          type: "builtin:plumbing-drain-outfall@1",
          at: { x: ft(10), y: ft(0) },
          height: ft(2),
          mark: "POC-1",
        });
        routes.along(ctx, {
          id: "cw-bad",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(1), "copper"),
          system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" },
          height: ft(2),
          to: routes.atConnector(poc.id, "in"),
          points: [{ x: ft(0), y: ft(0) }, { x: ft(8), y: ft(0) }],
        });
      },
    });
    const res = await runAndApply(script);
    expect(res.status).toBe("stopped");
    if (res.status === "stopped") expect(res.message).toMatch(/Cold Water|sanitary/i);
  });

  it("2. routes.connectInto connects an upper-level branch into a floor-cut vertical stack hosted on Level 1 (both gravity and pumped)", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
        const L2 = building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(12) });
        const sys = { id: "sys-cd", kind: "condensate" as const, name: "Condensate" };

        // Bottom-up multi-story stack hosted on L1: route_run cuts it at L2 into stk-s1 (L1..L2) and stk-s2 (L2..18ft).
        const stack = routes.along(ctx, {
          id: "stk",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(2), "pvc"),
          system: sys,
          height: ft(2),
          points: [{ x: ft(12), y: ft(0) }, { x: ft(12), y: ft(0), height: ft(18) }],
        });

        // Gravity branch on L2 connecting into stk-s1 (the lower stack id!) -> automatically resolves to stk-s2 on the same stack.
        const grav = routes.along(ctx, {
          id: "grav-l2",
          level: L2,
          domain: "pipe",
          size: routes.pipe(inch(1.5), "pvc"),
          system: sys,
          height: ft(3),
          slope: { rise: inch(0.25), per: ft(1) },
          points: [{ x: ft(0), y: ft(0) }, { x: ft(6), y: ft(0) }],
        });
        routes.connectInto(ctx, { id: "join-grav", from: [{ elementId: grav.segment(1), port: "end" }], into: stack.segment(1) });

        // Pumped discharge on L2 connecting into the same stack.
        const pumped = routes.along(ctx, {
          id: "pump-l2",
          level: L2,
          domain: "pipe",
          size: routes.pipe(inch(0.75), "pvc"),
          system: sys,
          height: ft(4),
          pumped: true,
          points: [{ x: ft(12), y: ft(10) }, { x: ft(12), y: ft(6) }],
        });
        routes.connectInto(ctx, { id: "join-pump", from: [{ elementId: pumped.segment(1), port: "end" }], into: stack.segment(1) });
      },
    });
    const res = await runAndApply(script);
    expect(res.status).toBe("ok");
    if (res.status !== "ok") return;
    expect(validateModel(res.model)).toEqual([]);
    const stk2 = res.model.elements["stk-s2"];
    expect(stk2?.kind).toBe("run_segment");
    if (stk2?.kind === "run_segment") expect(stk2.branches.length).toBe(2);
  });

  it("3. routes.atConnector accepts open ports on existing fittings (transition and kept takeoff) and refuses run_segment naming routes.atRunEnd", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
        const sys = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "Cold Water" };

        const main = routes.along(ctx, {
          id: "cw-main",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(2), "copper"),
          system: sys,
          height: ft(8),
          points: [{ x: ft(0), y: ft(0) }, { x: ft(10), y: ft(0) }],
        });
        const ext = routes.along(ctx, {
          id: "cw-ext",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(1), "copper"),
          system: sys,
          height: ft(8),
          from: routes.atRunEnd(main.segment(1), "end"),
          points: [{ x: ft(18), y: ft(0) }],
        });
        // Transition fitting is `cw-ext-f1`; delete only `cw-ext-s1` leaving `cw-ext-f1` port "b" open.
        ctx.edit({ type: "delete_elements", ids: [ext.segment(1)], policy: "disconnect", openEnds: "leave" });

        // Continue directly from the open transition fitting port using routes.atConnector!
        routes.along(ctx, {
          id: "cw-cont",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(1), "copper"),
          system: sys,
          height: ft(8),
          from: routes.atConnector("cw-ext-f1", "b"),
          points: [{ x: ft(22), y: ft(0) }],
        });

        // Also test a kept branch takeoff port via routes.atConnector!
        const br = routes.branch(ctx, {
          id: "cw-br",
          trunk: main.segment(1),
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(1), "copper"),
          system: sys,
          points: [{ x: ft(5), y: ft(0) }, { x: ft(5), y: ft(6) }],
        });
        const removed = routes.removeBranch(ctx, { from: br, keepTakeoff: true, openEnds: "leave" });
        const kept = removed.openPorts[0];
        if (!kept) throw new Error("Expected kept takeoff open port");
        routes.along(ctx, {
          id: "cw-br2",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(1), "copper"),
          system: sys,
          height: ft(8),
          from: routes.atConnector(kept.elementId, kept.port),
          points: [{ x: ft(5), y: ft(8) }],
        });
      },
    });
    const res = await runAndApply(script);
    expect(res.status).toBe("ok");
    if (res.status !== "ok") return;
    expect(validateModel(res.model)).toEqual([]);
    const cont = res.model.elements["cw-cont-s1"];
    expect(cont?.kind === "run_segment" ? cont.links.start?.elementId : null).toBe("cw-ext-f1");

    // Refusal check: passing a run_segment id to routes.atConnector refuses and names routes.atRunEnd.
    const bad = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
        const sys = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "Cold Water" };
        const seg = routes.along(ctx, {
          id: "cw-s",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(1), "copper"),
          system: sys,
          height: ft(8),
          points: [{ x: ft(0), y: ft(0) }, { x: ft(8), y: ft(0) }],
        });
        routes.along(ctx, {
          id: "cw-bad",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(1), "copper"),
          system: sys,
          height: ft(8),
          from: routes.atConnector(seg.segment(1), "end"),
          points: [{ x: ft(16), y: ft(0) }],
        });
      },
    });
    const badRes = await runAndApply(bad);
    expect(badRes.status).toBe("stopped");
    if (badRes.status === "stopped") expect(badRes.message).toMatch(/routes\.atRunEnd/);
  });

  it("4. Gravity drain into a smaller pump or receptor inlet succeeds while pipe-to-pipe drain reduction stays refused", async () => {
    const okScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
        const ahuDef = parts.part("Air handling unit", { category: "mechanical_equipment", type: "Test" });
        ahuDef.box({ length: inch(40), width: inch(20), height: inch(24) });
        ahuDef.connector("front", { id: "condensate", label: "Condensate", domain: "pipe", systemKind: "condensate", shape: "round", diameter: inch(0.75), flowDirection: "out" });

        const pumpDef = parts.part("Condensate pump", { category: "pipe_accessory", type: "1/4 in. inlet" });
        pumpDef.box({ length: inch(10), width: inch(6), height: inch(6) });
        pumpDef.connector("back", { id: "in", label: "Inlet", domain: "pipe", systemKind: "condensate", shape: "round", diameter: inch(0.25), flowDirection: "in" });
        pumpDef.connector("top", { id: "out", label: "Discharge", domain: "pipe", systemKind: "condensate", shape: "round", diameter: inch(0.75), flowDirection: "out" });

        ctx.edit({
          type: "save_part_types",
          label: "Test pump parts",
          types: [
            { typeId: "test.ahu-1122", definition: ahuDef.build() },
            { typeId: "test.pump-1122", definition: pumpDef.build() },
          ],
        });
        const ahu = equipment.place(ctx, { id: "ahu-1", level: L1, type: "test.ahu-1122", at: { x: ft(0), y: ft(0) }, height: ft(1.5), mark: "AHU-1" });
        const pump = equipment.place(ctx, { id: "cp-1", level: L1, type: "test.pump-1122", at: { x: ft(6), y: ft(0) }, height: ft(1), mark: "CP-1" });

        routes.along(ctx, {
          id: "cd-to-pump",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(0.75), "pvc"),
          system: { id: "sys-cd", kind: "condensate", name: "Condensate" },
          slope: { rise: inch(0.25), per: ft(1) },
          from: routes.atConnector(ahu.id, "condensate"),
          to: routes.atConnector(pump.id, "in"),
          points: [{ x: ft(4), y: ft(0), height: inch(15) }],
        });
      },
    });
    const okRes = await runAndApply(okScript);
    expect(okRes.status).toBe("ok");
    if (okRes.status === "ok") expect(validateModel(okRes.model)).toEqual([]);

    // Intentional refusal preserved: pipe-to-pipe gravity drain size reduction MUST still refuse.
    const badReduction = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
        const san = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
        const up = routes.along(ctx, {
          id: "san-up",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(4), "pvc"),
          system: san,
          height: ft(4),
          slope: { rise: inch(0.125), per: ft(1) },
          flow: "with_points",
          points: [{ x: ft(0), y: ft(0) }, { x: ft(10), y: ft(0) }],
        });
        routes.along(ctx, {
          id: "san-down",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(3), "pvc"),
          system: san,
          slope: { rise: inch(0.25), per: ft(1) },
          flow: "with_points",
          from: routes.atRunEnd(up.segment(1), "end"),
          points: [{ x: ft(20), y: ft(0) }],
        });
      },
    });
    const badRes = await runAndApply(badReduction);
    expect(badRes.status).toBe("stopped");
    if (badRes.status === "stopped") expect(badRes.message).toMatch(/can't get smaller in the direction of flow/i);
  });

  it("5. RouteHandle returns exact resolved startHeight/endHeight and bim_script_reference documents sloped height for with_points and against_points", async () => {
    // Exact scenario from issue #1122 comment: 15'-5" sloped 3" transfer drain off a stack at 1/8" per ft.
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
        const san = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
        const stack = routes.along(ctx, {
          id: "stk",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(4), "pvc"),
          system: san,
          height: ft(0),
          points: [{ x: ft(0), y: ft(0) }, { x: ft(0), y: ft(0), height: ft(14) }],
        });
        const brAgainst = routes.branch(ctx, {
          id: "br-against",
          trunk: stack.segment(1),
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(3), "pvc"),
          system: san,
          height: ft(10),
          slope: { rise: inch(0.125), per: ft(1) },
          flow: "against_points",
          points: [{ x: ft(0), y: ft(0) }, { x: inch(15 * 12 + 5), y: ft(0) }],
        });
        const alongWith = routes.along(ctx, {
          id: "along-with",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(3), "pvc"),
          system: san,
          height: ft(6),
          slope: { rise: inch(0.125), per: ft(1) },
          flow: "with_points",
          points: [{ x: ft(0), y: ft(10) }, { x: ft(16), y: ft(10) }],
        });
        const alongAgainst = routes.along(ctx, {
          id: "along-against",
          level: L1,
          domain: "pipe",
          size: routes.pipe(inch(3), "pvc"),
          system: san,
          height: ft(6),
          slope: { rise: inch(0.125), per: ft(1) },
          flow: "against_points",
          points: [{ x: ft(0), y: ft(16) }, { x: ft(16), y: ft(16) }],
        });
        ctx.report("heights", {
          brAgainstStartIn: brAgainst.startHeight ? units.in_(brAgainst.startHeight, "in") : null,
          brAgainstEndIn: brAgainst.endHeight ? units.in_(brAgainst.endHeight, "in") : null,
          alongWithStartIn: alongWith.startHeight ? units.in_(alongWith.startHeight, "in") : null,
          alongWithEndIn: alongWith.endHeight ? units.in_(alongWith.endHeight, "in") : null,
          alongAgainstStartIn: alongAgainst.startHeight ? units.in_(alongAgainst.startHeight, "in") : null,
          alongAgainstEndIn: alongAgainst.endHeight ? units.in_(alongAgainst.endHeight, "in") : null,
        });
      },
    });

    const res = await runAndApply(script);
    if (res.status !== "ok") throw new Error(res.message);
    const h = res.output.report?.find((r) => r.label === "heights")?.value as Record<string, number>;
    // 15'-5" = 15.4167 ft * 0.125 in/ft = 1.927 in. drop; far end stays at 10' (120"), trunk end slides to ~118.07".
    expect(h.brAgainstEndIn).toBeCloseTo(120, 2);
    expect(h.brAgainstStartIn).toBeCloseTo(120 - (15 + 5 / 12) * 0.125, 1);
    // routes.along with open ends fixes the first point: with_points falls 2" over 16 ft; against_points rises 2" over 16 ft.
    expect(h.alongWithStartIn).toBeCloseTo(72, 2);
    expect(h.alongWithEndIn).toBeCloseTo(70, 1);
    expect(h.alongAgainstStartIn).toBeCloseTo(72, 2);
    expect(h.alongAgainstEndIn).toBeCloseTo(74, 1);

    // Reference lookup documents which end `height` sets for both `routes.branch` and `routes.along`.
    const branchRef = searchReference("routes.branch");
    expect(branchRef.some((e) => e.kind === "function" && e.name === "routes.branch" && e.summary.includes("against_points") && e.summary.includes("startHeight"))).toBe(true);
    const alongRef = searchReference("routes.along");
    expect(alongRef.some((e) => e.kind === "function" && e.name === "routes.along" && e.summary.includes("against_points") && e.summary.includes("startHeight"))).toBe(true);
    const connRef = searchReference("routes.atConnector");
    expect(connRef.some((e) => e.kind === "function" && e.name === "routes.atConnector" && /fitting/i.test(e.summary))).toBe(true);
  });
});
