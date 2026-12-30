/**
 * @jest-environment node
 *
 * Per-point `riseStyle` through `@permitzip/bim-script` (#1278):
 * `routes.along` and `routes.branch` forward `RoutePoint.riseStyle` to `route_run`,
 * and `bim_script_reference` discovers the capability cleanly.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision, type RunFitting } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { checkScriptOutput, defineScript, routes, runScript, searchReference, sliceModel, units } from "../src";

installFirstPartyAddOns();

function model(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "route-point-rise-style-kit", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

describe("RoutePoint.riseStyle in @permitzip/bim-script (#1278)", () => {
  it("routes.along forwards points[i].riseStyle and checks with both 45° and 90° elbows", async () => {
    const m = model();
    const script = defineScript({
      kind: "route",
      reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
      parameters: {},
      run(ctx) {
        const run = routes.along(ctx, {
          id: "sa-mixed",
          level: "L1",
          domain: "duct",
          size: routes.round(units.in(10)),
          system: { id: "sa-1", kind: "supply_air", name: "Supply Air" },
          height: units.ft(10),
          points: [
            { x: units.ft(0), y: units.ft(0) },
            { x: units.ft(8), y: units.ft(0), height: units.ft(8), riseStyle: "45" },
            { x: units.ft(18), y: units.ft(0), height: units.ft(14), riseStyle: "vertical" },
          ],
        });
        const elbows = [1, 2, 3]
          .map((n) => ctx.model.find(`${run.prefix}-f${n}`))
          .filter((el): el is RunFitting => el?.kind === "run_fitting" && el.fittingType === "elbow")
          .map((el) => el.angleDeg);
        ctx.report("angles", elbows);
      },
    });
    const out = await runScript(script, { slice: sliceModel(m, script.manifest.reads), values: {}, scriptHash: "sha256:rprs-along" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const cmd = out.batches.flatMap((b) => b.commands).find((c) => c.type === "route_run");
    expect(cmd && cmd.type === "route_run" ? cmd.points.map((p) => p.riseStyle ?? null) : []).toEqual([null, "45", "vertical"]);
    expect(out.report?.[0]?.value).toEqual([45, 45, 90]);
    expect(checkScriptOutput(m, out).ok).toBe(true);
  });

  it("routes.branch forwards points[i].riseStyle on branch waypoints", async () => {
    const m = model();
    const script = defineScript({
      kind: "route",
      reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
      parameters: {},
      run(ctx) {
        const main = routes.along(ctx, {
          id: "main",
          level: "L1",
          domain: "duct",
          size: routes.rect(units.in(24), units.in(12)),
          system: { id: "sa-1", kind: "supply_air", name: "Supply Air" },
          height: units.ft(12),
          points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(40), y: units.ft(0) }],
        });
        const br = routes.branch(ctx, {
          id: "br",
          trunk: main.segment(1),
          level: "L1",
          domain: "duct",
          size: routes.round(units.in(10)),
          system: { id: "sa-1", kind: "supply_air", name: "Supply Air" },
          points: [
            { x: units.ft(10), y: units.ft(0) },
            { x: units.ft(10), y: units.ft(8), height: units.ft(10), riseStyle: "45" },
            { x: units.ft(10), y: units.ft(18), height: units.ft(14), riseStyle: "vertical" },
          ],
        });
        const elbows = [1, 2, 3, 4]
          .map((n) => ctx.model.find(`${br.prefix}-f${n}`))
          .filter((el): el is RunFitting => el?.kind === "run_fitting" && el.fittingType === "elbow")
          .map((el) => el.angleDeg);
        ctx.report("branchElbows", elbows);
      },
    });
    const out = await runScript(script, { slice: sliceModel(m, script.manifest.reads), values: {}, scriptHash: "sha256:rprs-branch" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const cmds = out.batches.flatMap((b) => b.commands).filter((c) => c.type === "route_run");
    const brCmd = cmds[1];
    expect(brCmd && brCmd.type === "route_run" ? brCmd.points.map((p) => p.riseStyle ?? null) : []).toEqual([null, "45", "vertical"]);
    expect(out.report?.[0]?.value).toEqual([45, 45, 90]);
    expect(checkScriptOutput(m, out).ok).toBe(true);
  });

  it("searchReference discovers routes.along and mixed-rise-styles for per-point riseStyle", () => {
    const found = searchReference("per point riseStyle mixed rise styles");
    const names = found.map((hit) => hit.name);
    expect(names.slice(0, 5)).toContain("routes.along");
    expect(names.slice(0, 5)).toContain("mixed-rise-styles");
  });
});
