/** @jest-environment node */
import { PackSet } from "@permitzip/bim-pack";
import { OPENINGS_PACK, PACK_VERSION as OPENINGS_VERSION } from "bim-pack-openings";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_RULE_IDS, DOOR_DETAILER_PACK, DOOR_DETAILER_RULES, explore, MAG1_DESIGN, MODEL_IDS, modelVerdict, OPENING_MODELS, PACK_ID, PACK_VERSION, RULE_IDS } from "../src";

describe("the Door detailer pack", () => {
  it("declares that it needs Openings >=0.8.0 <1.0.0, and the Openings in this repo satisfies it", () => {
    expect(DOOR_DETAILER_PACK.manifest.requires).toEqual([{ id: "openings", range: ">=0.8.0 <1.0.0" }]);
    expect(OPENINGS_VERSION).toMatch(/^0\.([89]|[1-9]\d)\.\d+$/);
  });

  it("installs beside Openings", () => {
    expect(() => PackSet.create([OPENINGS_PACK, DOOR_DETAILER_PACK])).not.toThrow();
  });

  it("its manifest and package.json carry one version", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as { version: string };
    expect([DOOR_DETAILER_PACK.manifest.id, DOOR_DETAILER_PACK.manifest.version, pkg.version]).toEqual([PACK_ID, PACK_VERSION, PACK_VERSION]);
  });

  it("every rule is the pack's, element-scoped on openings, and reads the catalog", () => {
    // model_not_checked also lints the detailing records themselves, for a detailing that names no saved set.
    expect(DOOR_DETAILER_RULES.map((r) => [r.id, r.pack, r.scope, r.kinds, r.reads])).toEqual(
      ALL_RULE_IDS.map((id) => [id, PACK_ID, "element", id === RULE_IDS.modelNotChecked ? ["opening", "service_catalog"] : ["opening"], ["element_type", "service_catalog"]]),
    );
  });

  it.each(MODEL_IDS.filter((id) => id !== "MAG-1"))("a verdict costs little: %s at its largest timers stays far under the explorer's budget", (id) => {
    const { design, timerLimits } = OPENING_MODELS[id];
    expect(timerLimits).toEqual({ StrikeTime: 20, EntryWindow: 20, ExitUnlock: 20 });
    const big = modelVerdict(id, { ...design, ...timerLimits });
    expect(big.distinct).toBeLessThan(10_000);
    const t0 = performance.now();
    modelVerdict(id, { ...design, StrikeTime: 19, EntryWindow: 17, ExitUnlock: 13 });
    expect(performance.now() - t0).toBeLessThan(500);
  });

  /** The fastest of three runs, in ms: one slow run on a busy machine is load, not the model's cost. */
  const fastest = (f: () => void) => Math.min(...[0, 1, 2].map(() => {
    const t0 = performance.now();
    f();
    return performance.now() - t0;
  }));

  it("MAG-1 as designed: all 35,184 states explored and every design check made in under 1 s (the inventory's target)", () => {
    const m = OPENING_MODELS["MAG-1"];
    const x = explore(m.spec(m.design), { maxStates: m.maxStates });
    expect([m.design, x.complete, x.distinct, x.violations]).toEqual([MAG1_DESIGN, true, 35_184, []]);
    expect(fastest(() => explore(m.spec(m.design), { maxStates: m.maxStates }))).toBeLessThan(1_000);
  });

  it("MAG-1 at the largest timers the mapping passes (grant 4, sensor 4, button 60): 79,104 states, under its 100,000 budget and 2 s", () => {
    const m = OPENING_MODELS["MAG-1"];
    expect([m.timerLimits, m.maxStates]).toEqual([{ GrantTicks: 4, RexTicks: 4, PushTicks: 60 }, 100_000]);
    const big = modelVerdict("MAG-1", { ...m.design, ...m.timerLimits });
    expect([big.distinct, big.violations]).toEqual([79_104, []]);
    expect(fastest(() => explore(m.spec({ ...m.design, ...m.timerLimits }), { maxStates: m.maxStates }))).toBeLessThan(2_000);
  });
});
