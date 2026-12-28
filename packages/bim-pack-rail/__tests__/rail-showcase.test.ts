/**
 * @jest-environment node
 *
 * Opt-in Showcase integration for `@permitzip/bim-pack-rail`:
 * - `createShowcaseDemoModel(..., { optIn: [BRIDGE_PACK, addOnPack] })` pins both packs and runs both Showcases
 * - Clean 360 m curved electrified mainline raises zero findings
 * - Parallel siding check scenarios trigger all four `rail.*` lint rules
 * - `packages/bim-script/examples/opt-in/showcase-check.ts` runs end-to-end with both packs pinned and zero unintended cross-pack clashes
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { modelSetupOf } from "@permitzip/bim-kernel";
import { PackSet } from "@permitzip/bim-kernel/packs";
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import { addOnPack as BRIDGE_PACK, BRIDGE_LINT } from "@permitzip/bim-pack-bridge";
import { isPackRefusal } from "@permitzip/bim-pack/runtime";
import { runScript, searchReference, sliceModel, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  addOnPack,
  buildRailSummary,
  RAIL_LINT,
  RAIL_MANIFEST,
  RAIL_PACK_READS,
  RAIL_READ,
  RAIL_SHOWCASE_ELEMENTS,
} from "../src";

const ALL_RAIL_RULES = new Set<string>(Object.values(RAIL_LINT));
const ALL_BRIDGE_RULES = new Set<string>(Object.values(BRIDGE_LINT));

describe("@permitzip/bim-pack-rail Showcase integration", () => {
  const model = createShowcaseDemoModel("rail-showcase", { optIn: [BRIDGE_PACK, addOnPack] });
  const packSet = PackSet.create([BRIDGE_PACK, addOnPack]);
  // Run every add-on subject against the complete campus, including nearby
  // elements in other trades. Avoid separately auditing unrelated buildings.
  const ids = Object.values(model.elements)
    .filter(el => el.kind.startsWith("bridge.") || el.kind.startsWith("rail."))
    .map(el => el.id);
  const findings = runPackLint(model, packSet, { ids });

  it.each(["overhead line equipment schedule", "OLE mast schedule"])("finds the rail schedule for %s", (query) => {
    const names = withPackSet(packSet, () => searchReference(query, 5).map(hit => hit.name));
    expect(names).toContain(RAIL_READ.oleSchedule);
  });

  it("pins the rail add-on beside bridge and adds the 360 m corridor plus check scenarios", () => {
    expect(modelSetupOf(model).pins).toEqual(
      expect.arrayContaining([{ id: RAIL_MANIFEST.id, version: RAIL_MANIFEST.version }]),
    );
    for (const suffix of Object.keys(RAIL_SHOWCASE_ELEMENTS)) {
      expect(model.elements[`rail-${suffix}`]).toBeDefined();
    }
    const summary = buildRailSummary(model.elements);
    expect(summary.trackCorridorCount).toBe(2); // 360 m clean Up Main + 100 m check-scenario siding
    expect(summary.totalTrackKm).toBeCloseTo(0.46, 2);
    expect(summary.turnoutCount).toBe(1);
    expect(summary.oleStructureCount).toBe(5); // 4 clean masts + 1 fouling check-scenario mast
    expect(summary.signalingAssetCount).toBe(3); // 2 balise groups + 1 signal
  });

  it("raises zero rail findings on the clean mainline and catches all four rail lint rules on the check siding", () => {
    const railFindings = findings.filter((f) => ALL_RAIL_RULES.has(f.rule));
    const cleanMainlineIds = [
      "rail-trk-up",
      "rail-to-421",
      "rail-ole-m1",
      "rail-ole-m2",
      "rail-ole-m3",
      "rail-ole-m4",
      "rail-ole-wire-1",
      "rail-sig-bg-1",
      "rail-sig-bg-2",
      "rail-sig-main-1",
      "rail-env-gc",
    ];
    for (const cleanId of cleanMainlineIds) {
      expect(railFindings.filter((f) => f.elementIds.includes(cleanId))).toEqual([]);
    }

    const rulesFound = new Set(railFindings.map((f) => f.rule));
    expect([...rulesFound].sort()).toEqual([...ALL_RAIL_RULES].sort());

    // Confirm kinematic clearance only flags the intentional fouling mast, never the bridge Showcase.
    const clearanceFindings = railFindings.filter((f) => f.rule === RAIL_LINT.kinematicClearance);
    expect(clearanceFindings).toHaveLength(1);
    expect(clearanceFindings[0]!.message).toContain("OLE-CHK-FOUL");
  });

  it("leaves the standard Showcase untouched when the rail add-on is not opted in", () => {
    const plain = createShowcaseDemoModel("rail-plain", { optIn: [BRIDGE_PACK] });
    expect(plain.elements["rail-trk-up"]).toBeUndefined();
    expect(plain.elements["rail-env-gc"]).toBeUndefined();
  });

  it("refuses invalid rail.showcase_commands inputs and supports includeCheckScenarios: false", () => {
    const readDef = RAIL_PACK_READS.find((r) => r.id === RAIL_READ.showcaseCommands);
    expect(readDef).toBeDefined();

    expect(isPackRefusal(readDef!.run(model, { levelId: "NO_SUCH_LEVEL" }))).toBe(true);
    expect(isPackRefusal(readDef!.run(model, { levelId: "rail-trk-up" }))).toBe(true);
    expect(isPackRefusal(readDef!.run(model, { levelId: "" }))).toBe(true);

    const cleanOnly = readDef!.run(model, { levelId: "L1", idPrefix: "clean", includeCheckScenarios: false }) as {
      commands: readonly Record<string, unknown>[];
    };
    expect(isPackRefusal(cleanOnly)).toBe(false);
    expect(cleanOnly.commands.some((c) => c.id === "clean-trk-chk-1")).toBe(false);
    expect(cleanOnly.commands.some((c) => c.id === "clean-trk-up")).toBe(true);
  });

  it("runs examples/opt-in/showcase-check.ts with bridge and rail pinned together without unintended cross-pack clashes", async () => {
    const { default: script } = (await import("../../bim-script/examples/opt-in/showcase-check")) as {
      default: ScriptDefinition;
    };
    const out = (await runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES),
      values: {},
      scriptHash: "sha256:rail-showcase-script",
      packs: packSet,
    } as never)) as ScriptOutput;
    const reported = ((out.report ?? []).find((r) => r.label === "Findings on the added Showcase")?.value ?? []) as {
      rule: string;
      message: string;
    }[];
    const railRules = new Set(reported.filter((f) => ALL_RAIL_RULES.has(f.rule)).map((f) => f.rule));
    const bridgeRules = new Set(reported.filter((f) => ALL_BRIDGE_RULES.has(f.rule)).map((f) => f.rule));
    expect([...railRules].sort()).toEqual([...ALL_RAIL_RULES].sort());
    expect([...bridgeRules].sort()).toEqual([...ALL_BRIDGE_RULES].sort());

    // The newly added clean mainline envelope must stay clear of the bridge Showcase placed 20 m north.
    const clearanceMessages = reported.filter((f) => f.rule === RAIL_LINT.kinematicClearance).map((f) => f.message);
    expect(clearanceMessages).toHaveLength(1);
    expect(clearanceMessages[0]).toContain("OLE-CHK-FOUL");
  }, 120_000);
});
