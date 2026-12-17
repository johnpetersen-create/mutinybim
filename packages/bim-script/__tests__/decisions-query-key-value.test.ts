/**
 * @jest-environment node
 *
 * A script confirms the model's code of record from ctx.decisions.query:
 * each determination carries its key and its decided value at the top level
 * (value, unit and edition), so `code_of_record.electrical` can be checked
 * without reaching into the stored record.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, gatedRecordFeatures, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, runScript, sliceModel } from "@permitzip/bim-script";

installFirstPartyAddOns();
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function model(): ModelState {
  let m: ModelState = { modelId: "dq", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const apply = (command: unknown) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, command as never));
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  };
  apply({ type: "record_determination", determinationId: "det-code-elec", subject: { kind: "model" }, key: "code_of_record.electrical", value: "NEC 2023", edition: "2023", reasoning: "Adopted by the jurisdiction", decidedBy: "Test", confidence: "high" });
  apply({ type: "record_determination", determinationId: "det-spare", subject: { kind: "model" }, key: "design_basis.panel_spare", value: 25, unit: "%", reasoning: "Owner standard", decidedBy: "Test", confidence: "high" });
  return m;
}

describe("ctx.decisions.query gives each determination's key and value", () => {
  it("confirms code_of_record.electrical, and keeps a unit", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["determination"] },
      parameters: {},
      run(ctx) {
        ctx.report("code", ctx.decisions.query({ subjectId: "model", key: "code_of_record.electrical" }));
        ctx.report("spare", ctx.decisions.query({ subjectId: "model", key: "design_basis.panel_spare" }));
      },
    });
    const m = model();
    const out = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(m, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:decisions-query-key-value" }));
    const code = out.report?.find((r) => r.label === "code")?.value as { key: string; value: unknown; edition?: string }[];
    expect(code).toEqual([expect.objectContaining({ id: "det-code-elec", key: "code_of_record.electrical", value: "NEC 2023", edition: "2023", subjectId: "model" })]);
    const spare = out.report?.find((r) => r.label === "spare")?.value as { value: unknown; unit?: string }[];
    expect(spare).toEqual([expect.objectContaining({ key: "design_basis.panel_spare", value: 25, unit: "%" })]);
  });
});
