/**
 * @jest-environment node
 *
 * #1302 / #1303 from a script. The kit keeps its own copy of the plumbing add-on's code rules (it can't import an
 * add-on): for each code edition, `plumbing.getCodeRules` reads the cleanout spots the add-on's check and proposer
 * use, so a script never proposes against a different code than the check. `plumbing.proposeCleanouts` reads the
 * project's rules, and refuses to guess them when a partial script leaves the project settings out.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { resolvePlumbingCodeRulesFromEntry } from "@permitzip/bim-pack-plumbing";
import { defineScript, plumbing, runScript, sliceModel, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";

installFirstPartyAddOns();

const empty = (): ModelState => ({ modelId: "issue-1302-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function withCode(codeRules: Record<string, unknown>): ModelState {
  const r = executeCommand(empty(), { type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: codeRules as never } });
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

async function exec(model: ModelState, script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:issue-1302" }));
}

const report = <T>(output: ScriptOutput, label: string): T => output.report?.find((r) => r.label === label)?.value as T;

describe("#1303 the kit reads the code edition's cleanout spots as the add-on does", () => {
  it.each(["Virginia VPC 2021", "IPC 2021", "IPC 2015", "UPC 2021"])("%s", async (codeBasis) => {
    const codeRules = { codeBasis, cleanouts: { directionChangeRunFt: 30 } };
    const read = defineScript({ kind: "check", parameters: {}, reads: { kinds: ["service_catalog"] }, run: (ctx) => ctx.report("rules", plumbing.getCodeRules(ctx)) });
    const rules = report<{ cleanouts: Record<string, unknown>; drainage: { minSlopes: unknown } }>(await exec(withCode(codeRules), read), "rules");
    const addOn = resolvePlumbingCodeRulesFromEntry({ name: "Project", sizingMode: "check", codeRules } as never);
    expect(rules.cleanouts).toEqual(JSON.parse(JSON.stringify(addOn.cleanouts)));
    expect(rules.drainage.minSlopes).toEqual(addOn.drainage.minSlopes); // 3 in. drains: 1/8 under the IPC, 1/4 under the UPC (#279)
  });

  it("configureCodeRules sets each new cleanout rule", async () => {
    const set = defineScript({
      kind: "layout", parameters: {}, reads: { kinds: ["service_catalog"] },
      run: (ctx) => ctx.report("rules", plumbing.configureCodeRules(ctx, { codeBasis: "Virginia VPC 2021", cleanouts: { requireAtStackBase: true, requireAtUpperEnd: true, creditEquivalents: false, directionChangeRunFt: 20 } })),
    });
    expect(report<{ cleanouts: Record<string, unknown> }>(await exec(empty(), set), "rules").cleanouts).toMatchObject({ requireAtStackBase: true, requireAtUpperEnd: true, creditEquivalents: false, directionChangeRunFt: 20 });
  });
});

describe("#1302 plumbing.proposeCleanouts reads the project's code rules", () => {
  const propose = (kinds: readonly string[]) =>
    defineScript({
      kind: "route", parameters: {}, reads: { levels: true, kinds: [...kinds] },
      run(ctx) {
        const res = plumbing.proposeCleanouts(ctx, { system: "san-1" });
        ctx.report("spots", res.spots.map((s) => s.spot));
      },
    });

  it("refuses a script that leaves the project's plumbing settings out, rather than guess the code", async () => {
    let model = withCode({ codeBasis: "UPC 2021" });
    withUpgradePolicy(() => true, () => {
      for (const c of [
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
        { type: "route_run", idPrefix: "san", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 101.6, material: "pvc" }, elevationMm: -600, system: { id: "san-1", kind: "sanitary", name: "Sanitary" }, points: [{ x: 0, y: 0 }, { x: 9000, y: 0 }] },
      ] as const) {
        const r = executeCommand(model, c);
        if (!r.ok) throw new Error(r.error.message);
        model = r.model;
      }
    });
    await expect(exec(model, propose(["run_segment", "run_fitting", "mep_system", "part", "part_type"]))).rejects.toThrow(/plumbing\.proposeCleanouts needs the project's plumbing settings\. Include "service_catalog"/);
    // With the settings read: a UPC project wants the drain's upper end.
    expect(report<string[]>(await exec(model, propose(["run_segment", "run_fitting", "mep_system", "part", "part_type", "service_catalog"])), "spots")).toEqual(["upper_end"]);
  });
});
