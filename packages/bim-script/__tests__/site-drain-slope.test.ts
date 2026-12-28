/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, resolvePipingField, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/site-drain-slope";
import { defineScript, resolveValues, routes, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

const EMPTY: ModelState = { modelId: "site-drain-slope", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function run(script: typeof example, m: ModelState = EMPTY) {
  return runScript(script, { slice: sliceModel(m, script.manifest.reads, [], SERVER_FEATURES), values: resolveValues(script.manifest), scriptHash: "sha256:site-drain-slope" });
}

const siteRoute = (kind: "civil.storm" | "civil.water", over: { pumped?: boolean } = {}) =>
  defineScript({
    kind: "route",
    reads: { all: true },
    parameters: {},
    run(ctx) {
      ctx.edit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
      routes.along(ctx, {
        level: "L1", domain: "pipe", size: routes.pipe(units.in(8), "pvc"), system: { id: "sys", kind, name: "Site pipe" },
        height: units.ft(-6), slope: { rise: units.ft(0.5), per: units.ft(100) }, points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(50), y: units.ft(0) }], ...over,
      });
    },
  });

describe("a site drain given a slope", () => {
  it("falls from -6.00 ft to -6.50 ft, and the tag, inverts and site utility read agree", async () => {
    const output = await run(example);
    if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
    expect(output.report?.[0]?.value).toEqual([
      { id: "demo-site-drain-s1", upstreamFt: expect.closeTo(-6, 3), downstreamFt: expect.closeTo(-6.3, 3), slopePct: 0.5 },
      { id: "demo-site-drain-s2", upstreamFt: expect.closeTo(-6.3, 3), downstreamFt: expect.closeTo(-6.5, 3), slopePct: 0.5 },
    ]);
    const model = withUpgradePolicy(() => true, () => output.batches.flatMap((b) => b.commands).reduce((m, c) => {
      const r = executeCommand(m, c);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      return r.model;
    }, EMPTY));
    const field = (n: number, path: string) => resolvePipingField(model.elements, `demo-site-drain-s${n}`, path)?.value;
    // 12 in. pipe: the invert is 6 in. below the centreline.
    expect([field(1, "pipe.invert_start"), field(1, "pipe.invert_end"), field(2, "pipe.invert_start"), field(2, "pipe.invert_end")]).toEqual([-6.5, -6.8, -6.8, -7]);
    expect([field(1, "pipe.slope"), field(2, "pipe.slope")]).toEqual([0.06, 0.06]);
  });

  it("stops the script where the slope can't be used", async () => {
    await expect(run(siteRoute("civil.water"))).rejects.toThrow(/Site pipe is pressure pipe, which runs as drawn/);
    await expect(run(siteRoute("civil.storm", { pumped: true }))).rejects.toThrow(/Site pipe is pumped here, so it runs as drawn/);
  });
});
