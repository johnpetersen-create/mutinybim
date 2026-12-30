/**
 * @jest-environment node
 *
 * #1193 script API, reference discovery, and worked example tests:
 *  - `plumbing.setPumpedDischarge(ctx, part, true | false | null)`
 *  - `plumbing.configureCodeRules` / `plumbing.getCodeRules` (`doubleSanitaryTeeProhibitPumped`)
 *  - `pumped-discharge-double-fitting` example script
 *  - `searchReference` natural queries for pumped discharge & IPC 706.3
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type PartInstance, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_PLUMBING_CODE_RULES, PUMPED_DISCHARGE_PARAM, isPumpedDischargePart } from "@permitzip/bim-pack-plumbing";
import { building, defineScript, equipment, plumbing, runScript, searchReference, sliceModel, units, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import pumpedExample from "../examples/pumped-discharge-double-fitting";

installFirstPartyAddOns();

function emptyModel(): ModelState {
  return {
    modelId: "m-1193",
    revision: 0 as Revision,
    settings: DEFAULT_SETTINGS,
    elements: {},
    connections: [],
  };
}

function runCmds(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

async function exec(
  model: ModelState,
  script: ScriptDefinition,
  values: Record<string, number | boolean | string> = {},
): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values, scriptHash: "sha256:issue-1193" }));
  return { output, model: output.kind === "edits" ? runCmds(model, output.batches) : model };
}

const report = <T>(output: ScriptOutput, label: string): T => {
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row '${label}'`);
  return row.value as T;
};

describe("#1193 script API and worked example", () => {
  it("sets, overrides, and clears pumped discharge via plumbing.setPumpedDischarge", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type", "service_catalog"] },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
        const lav = equipment.place(ctx, { id: "lav-1", level, type: "builtin:plumbing-lavatory@1", at: { x: units.ft(0), y: units.ft(0) }, mark: "L-1" });
        equipment.place(ctx, { id: "dw-1", level, type: "builtin:plumbing-dishwasher@1", at: { x: units.ft(4), y: units.ft(0) }, mark: "DW-1" });
        plumbing.setPumpedDischarge(ctx, lav, true);
        plumbing.setPumpedDischarge(ctx, "DW-1", false);
        const before = plumbing.getCodeRules(ctx);
        const after = plumbing.configureCodeRules(ctx, { venting: { doubleSanitaryTeeProhibitPumped: false } });
        ctx.report("rules", { before: before.venting.doubleSanitaryTeeProhibitPumped, after: after.venting.doubleSanitaryTeeProhibitPumped });
      },
    });

    const { output, model } = await exec(emptyModel(), script);
    expect(output.kind).toBe("edits");
    const lav = model.elements["lav-1"] as PartInstance;
    const dw = model.elements["dw-1"] as PartInstance;
    expect(lav.values[PUMPED_DISCHARGE_PARAM]).toBe(true);
    expect(dw.values[PUMPED_DISCHARGE_PARAM]).toBe(false);
    expect(isPumpedDischargePart(model.elements, lav)).toBe(true);
    expect(isPumpedDischargePart(model.elements, dw)).toBe(false);
    expect(report<{ before: boolean; after: boolean }>(output, "rules")).toEqual({
      before: DEFAULT_PLUMBING_CODE_RULES.venting.doubleSanitaryTeeProhibitPumped,
      after: false,
    });

    // Clearing the instance override restores DW-1 to its pumped starter default.
    const clearScript = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        plumbing.setPumpedDischarge(ctx, "dw-1", null);
      },
    });
    const cleared = await exec(model, clearScript);
    const dwAfter = cleared.model.elements["dw-1"] as PartInstance;
    expect(dwAfter.values[PUMPED_DISCHARGE_PARAM]).toBeUndefined();
    expect(isPumpedDischargePart(cleared.model.elements, dwAfter)).toBe(true);
  });

  it("runs pumped-discharge-double-fitting cleanly by default, flags forced double sanitary tee, and respects prohibit_pumped: false", async () => {
    const clean = await exec(emptyModel(), pumpedExample);
    expect(clean.output.kind).toBe("edits");
    const cleanRow = report<{ fitting: { family?: string } | null; doubleSanitaryTeeProhibitPumped: boolean; common_vent_findings: number }>(
      clean.output,
      "Pumped discharge on double fitting",
    );
    expect(cleanRow.fitting?.family).toBe("dwv.double_fixture_fitting");
    expect(cleanRow.doubleSanitaryTeeProhibitPumped).toBe(true);
    expect(cleanRow.common_vent_findings).toBe(0);

    const forced = await exec(emptyModel(), pumpedExample, { force_sanitary_tee: true, prohibit_pumped: true });
    const forcedRow = report<{ fitting: { family?: string } | null; common_vent_findings: number; messages: string[] }>(
      forced.output,
      "Pumped discharge on double fitting",
    );
    expect(forcedRow.fitting?.family).toBe("dwv.double_sanitary_tee");
    expect(forcedRow.common_vent_findings).toBe(1);
    expect(forcedRow.messages[0]).toMatch(/CW-1.*IPC 706\.3/);

    const allowed = await exec(emptyModel(), pumpedExample, { force_sanitary_tee: true, prohibit_pumped: false });
    const allowedRow = report<{ fitting: { family?: string } | null; doubleSanitaryTeeProhibitPumped: boolean; common_vent_findings: number }>(
      allowed.output,
      "Pumped discharge on double fitting",
    );
    expect(allowedRow.fitting?.family).toBe("dwv.double_sanitary_tee");
    expect(allowedRow.doubleSanitaryTeeProhibitPumped).toBe(false);
    expect(allowedRow.common_vent_findings).toBe(0);
  });

  it("discovers plumbing.setPumpedDischarge and the worked example via searchReference", () => {
    for (const q of ["pumped discharge", "clothes washer double sanitary tee", "IPC 706.3 pumped", "doubleSanitaryTeeProhibitPumped"]) {
      const names = searchReference(q, 6).map((h) => `${h.kind}:${h.name}`);
      expect(
        names.some(
          (n) =>
            n === "function:plumbing.setPumpedDischarge" ||
            n === "function:plumbing.configureCodeRules" ||
            n === "example:pumped-discharge-double-fitting",
        ),
      ).toBe(true);
    }
  });
});
