/**
 * @jest-environment node
 *
 * Opt-in Showcase integration for `@permitzip/bim-pack-bridge`:
 * - `createShowcaseDemoModel(..., { optIn: [addOnPack] })` pins the add-on and runs `bridge.showcase_commands`
 * - Clean 3-span curved viaduct baseline elements raise zero findings
 * - Named check-scenario elements trigger all seven `bridge.*` lint rules
 * - `packages/bim-script/examples/opt-in/showcase-check.ts` runs end-to-end against a model pinning `bridge`
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { modelSetupOf } from "@permitzip/bim-kernel";
import { PackSet } from "@permitzip/bim-kernel/packs";
import { runPackLint } from "@permitzip/bim-pack";
import { isPackRefusal } from "@permitzip/bim-pack/runtime";
import { runScript, sliceModel, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  addOnPack,
  BRIDGE_LINT,
  BRIDGE_LINT_RULES,
  BRIDGE_MANIFEST,
  BRIDGE_PACK_READS,
  BRIDGE_READ,
  BRIDGE_SHOWCASE_ELEMENTS,
  buildBridgeSummary,
} from "../src";

const ALL_BRIDGE_RULES = new Set<string>(Object.values(BRIDGE_LINT));

describe("@permitzip/bim-pack-bridge Showcase integration", () => {
  const model = createShowcaseDemoModel("bridge-showcase", { optIn: [addOnPack] });
  const packSet = PackSet.create([addOnPack]);
  // Run every add-on subject against the complete campus, including nearby
  // elements in other trades. Avoid separately auditing unrelated buildings.
  const ids = Object.values(model.elements)
    .filter(el => el.kind.startsWith("bridge."))
    .map(el => el.id);
  const findings = runPackLint(model, packSet, { ids });

  it("pins the bridge add-on and adds the 3-span curved viaduct plus check scenarios", () => {
    expect(modelSetupOf(model).pins).toEqual(
      expect.arrayContaining([{ id: BRIDGE_MANIFEST.id, version: BRIDGE_MANIFEST.version }]),
    );
    for (const suffix of Object.keys(BRIDGE_SHOWCASE_ELEMENTS)) {
      expect(model.elements[`brg-${suffix}`]).toBeDefined();
    }
    const summary = buildBridgeSummary(model.elements);
    expect(summary.deckSegmentCount).toBe(5); // 3 clean viaduct spans + 2 check-scenario spans
    expect(summary.pileCount).toBe(5); // 4 clean piles + 1 check-scenario pile
    expect(summary.bearingCount).toBe(5); // 4 clean bearings + 1 check-scenario bearing
    expect(summary.tendonCount).toBe(3); // 2 clean tendons + 1 check-scenario tendon
    expect(summary.totalConcreteM3).toBeGreaterThan(1500);
  });

  it("raises zero findings on the clean baseline viaduct and catches all seven bridge lint rules on check scenarios", () => {
    const bridgeFindings = findings.filter((f) => ALL_BRIDGE_RULES.has(f.rule));
    const cleanIds = [
      "brg-al-main",
      "brg-deck-span-1",
      "brg-deck-span-2",
      "brg-deck-span-3",
      "brg-abut-a0",
      "brg-pier-p1",
      "brg-pier-p2",
      "brg-abut-a3",
      "brg-pile-p1-1",
      "brg-pile-p1-2",
      "brg-pile-p2-1",
      "brg-pile-p2-2",
      "brg-brg-p1-w",
      "brg-brg-p1-e",
      "brg-brg-p2-w",
      "brg-brg-p2-e",
      "brg-pt-span-1",
      "brg-pt-span-3",
    ];
    for (const cleanId of cleanIds) {
      expect(bridgeFindings.filter((f) => f.elementIds.includes(cleanId))).toEqual([]);
    }

    const declared = new Map(BRIDGE_LINT_RULES.map((rule) => [rule.id, rule.severity]));
    for (const finding of bridgeFindings) expect(finding.severity).toBe(declared.get(finding.rule));
    const rulesFound = new Set(bridgeFindings.map((f) => f.rule));
    expect([...rulesFound].sort()).toEqual([...ALL_BRIDGE_RULES].sort());
  });

  it("leaves the standard Showcase untouched when the bridge add-on is not opted in", () => {
    const plain = createShowcaseDemoModel("bridge-plain");
    expect(plain.elements["brg-al-main"]).toBeUndefined();
    expect(plain.elements["brg-deck-span-1"]).toBeUndefined();
  });

  it("refuses invalid bridge.showcase_commands inputs and supports includeCheckScenarios: false", () => {
    const readDef = BRIDGE_PACK_READS.find((r) => r.id === BRIDGE_READ.showcaseCommands);
    expect(readDef).toBeDefined();

    const missingLevel = readDef!.run(model, { levelId: "NO_SUCH_LEVEL" });
    expect(isPackRefusal(missingLevel)).toBe(true);

    const notALevel = readDef!.run(model, { levelId: "brg-al-main" });
    expect(isPackRefusal(notALevel)).toBe(true);

    const badInput = readDef!.run(model, { levelId: "" });
    expect(isPackRefusal(badInput)).toBe(true);

    const cleanOnly = readDef!.run(model, { levelId: "L1", idPrefix: "clean", includeCheckScenarios: false }) as {
      commands: readonly Record<string, unknown>[];
    };
    expect(isPackRefusal(cleanOnly)).toBe(false);
    expect(cleanOnly.commands.some((c) => c.id === "clean-pile-chk-1")).toBe(false);
    expect(cleanOnly.commands.some((c) => c.id === "clean-deck-span-1")).toBe(true);
  });

  it("runs examples/opt-in/showcase-check.ts end-to-end when bridge is pinned", async () => {
    const { default: script } = (await import("../../bim-script/examples/opt-in/showcase-check")) as {
      default: ScriptDefinition;
    };
    const out = (await runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES),
      values: {},
      scriptHash: "sha256:bridge-showcase-script",
      packs: packSet,
    } as never)) as ScriptOutput;
    const reported = ((out.report ?? []).find((r) => r.label === "Findings on the added Showcase")?.value ?? []) as {
      rule: string;
      message: string;
    }[];
    const reportedBridgeRules = new Set(reported.filter((f) => ALL_BRIDGE_RULES.has(f.rule)).map((f) => f.rule));
    expect([...reportedBridgeRules].sort()).toEqual([...ALL_BRIDGE_RULES].sort());
  }, 120_000);
});
