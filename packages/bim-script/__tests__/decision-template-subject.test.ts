/**
 * @jest-environment node
 *
 * documents.applyDecisionTemplate records a decision about what its template is about.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, gatedRecordFeatures, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { BUILTIN_FIRM_DECISION_TEMPLATES } from "@permitzip/bim-library";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, runScript, sliceModel } from "@permitzip/bim-script";

installFirstPartyAddOns();
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function model(): ModelState {
  let m: ModelState = { modelId: "dt", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_space", spaces: [{ spaceId: "room-1", number: "101", name: "White space", levelId: "L1" }] },
  ];
  for (const command of commands) {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  }
  return m;
}

/** Stamp a template in a script, and read back what the decision is about. */
async function stamp(templateSubject: string | undefined, subject?: { kind: "model" | "space" | "zone" | "element"; id?: string }): Promise<unknown> {
  const base = BUILTIN_FIRM_DECISION_TEMPLATES[0];
  if (!base) throw new Error("no shipped template");
  const template = { ...base, subjectKind: templateSubject } as typeof base;
  const script = defineScript({
    kind: "layout",
    reads: { all: true },
    parameters: {},
    run(ctx) {
      documents.applyDecisionTemplate(ctx, template, { id: "det-1", decidedBy: "Test", ...(subject ? { subject } : {}) });
    },
  });
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:decision-template-subject" }));
  if (out.kind !== "edits") throw new Error(`the script made ${out.kind}`);
  const [command] = out.batches.flatMap((b) => b.commands);
  return command?.type === "record_determination" ? command.subject : undefined;
}

it.each(["space", "zone", "element"])("refuses a template about a %s when nothing says which one", async (kind) => {
  await expect(stamp(kind)).rejects.toThrow(`subject with kind "${kind}" requires a non-empty string id`);
});

it("records a room template on the room it is given, or on the whole model when asked", async () => {
  expect(await stamp("space", { kind: "space", id: "room-1" })).toEqual({ kind: "space", id: "room-1" });
  expect(await stamp("space", { kind: "model" })).toEqual({ kind: "model" });
});

it("records a template about the model, or one that doesn't say, without a subject", async () => {
  expect(await stamp("model")).toEqual({ kind: "model" });
  expect(await stamp(undefined)).toEqual({ kind: "model" });
});
