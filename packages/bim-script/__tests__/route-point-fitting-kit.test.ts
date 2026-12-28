/**
 * @jest-environment node
 *
 * A route point's own elbow from a script (Mike's idea bank #265): the kit's
 * `routes.along` passes `points[i].fitting` through to `route_run`, and the
 * run checks with that turn's elbow. Fails on the previous kit: the point's
 * `fitting` was dropped from the command.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { checkScriptOutput, defineScript, routes, runScript, sliceModel, units } from "../src";

function model(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "route-point-fitting-kit", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

describe("routes.along: a point can name its own elbow", () => {
  it("sends the point's fitting on route_run, and the run checks", async () => {
    const m = model();
    const script = defineScript({
      kind: "route",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        routes.along(ctx, {
          level: "L1",
          domain: "duct",
          size: routes.rect(units.in(12), units.in(8)),
          system: { id: "sa-1", kind: "supply_air", name: "Supply air" },
          height: units.ft(10),
          points: [
            { x: units.ft(0), y: units.ft(0) },
            { x: units.ft(20), y: units.ft(0) },
            { x: units.ft(20), y: units.ft(20), fitting: { family: "duct.elbow.mitred" } },
            { x: units.ft(40), y: units.ft(20) },
          ],
        });
      },
    });
    const out = await runScript(script, { slice: sliceModel(m, script.manifest.reads), values: {}, scriptHash: "sha256:rpf-kit" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const run = out.batches.flatMap((b) => b.commands).find((c) => c.type === "route_run");
    expect(run && run.type === "route_run" ? run.points.map((p) => p.fitting?.family ?? null) : []).toEqual([null, null, "duct.elbow.mitred", null]);
    expect(checkScriptOutput(m, out).ok).toBe(true);
  });

  it("takes a family id alone as shorthand for { family }", async () => {
    const m = model();
    const script = defineScript({
      kind: "route",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        routes.along(ctx, {
          level: "L1", domain: "duct", size: routes.rect(units.in(12), units.in(8)),
          system: { id: "sa-1", kind: "supply_air", name: "Supply air" }, height: units.ft(10),
          points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(20), y: units.ft(0), fitting: "duct.elbow.mitred" }, { x: units.ft(20), y: units.ft(20) }],
        });
      },
    });
    const out = await runScript(script, { slice: sliceModel(m, script.manifest.reads), values: {}, scriptHash: "sha256:rpf-kit-short" });
    if (out.kind !== "edits") throw new Error("expected edits");
    const run = out.batches.flatMap((b) => b.commands).find((c) => c.type === "route_run");
    expect(run && run.type === "route_run" ? run.points[1]?.fitting : undefined).toEqual({ family: "duct.elbow.mitred" });
    expect(checkScriptOutput(m, out).ok).toBe(true);
  });
});
