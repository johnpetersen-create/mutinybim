/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, localRuleElementId, type Command } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer } from "../src";

async function model() {
  const sequencer = await Sequencer.start(new InMemoryCommitStore({
    modelId: "private-notes", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [],
  }));
  sequencer.setUpgradePolicy(() => true);
  let n = 0;
  // The same actor later loses access. An undo of their own prior change is otherwise valid.
  const save = async (command: Command, hidden = false) => sequencer.submit({
    idempotencyKey: "notes-action-" + ++n, actor: { id: "author", kind: "human", name: "Author" },
    baseRevision: (await sequencer.head()).revision, command,
  }, hidden ? { privateNotesHidden: true } : {});
  return { sequencer, save };
}

const denied = { status: "rejected", error: { code: "forbidden", elementIds: [] } };
const rule = {
  ruleId: "test.count", title: "Visible title", summary: "Example project requirement.", discipline: "architecture",
  citation: { instrument: "Example", edition: "2026", section: "1" }, applies: {}, reads: [],
  produces: [{ key: "arch.exit_count", anchor: "model", value: "2", unit: "count", compare: "at_least" }],
  verification: { status: "draft" },
};
const recordId = localRuleElementId(rule.ruleId);
const note = { type: "set_record_notes", recordId, privateNote: { partyId: "firm:a", text: "Owner review" } } as const;

it("rejects a hidden note edit within a batch, including a no-op clear, without changing public data", async () => {
  const { sequencer, save } = await model();
  expect(await save({ type: "add_local_rule", rule }, true)).toMatchObject({ status: "committed" });
  const clear = { ...note, privateNote: { partyId: "firm:a", text: null } };
  expect(await save(clear, true)).toMatchObject(denied);
  expect(await save(note)).toMatchObject({ status: "committed" });
  expect(await save(clear, true)).toMatchObject(denied);
  expect(await save({ type: "batch_edits", commands: [
    { type: "set_record_notes", recordId, publicNote: "First change" }, clear,
  ] }, true)).toMatchObject(denied);
  expect((await sequencer.head()).revision).toBe(2);
  expect(await save({ type: "set_record_notes", recordId, publicNote: "Allowed" }, true)).toMatchObject({ status: "committed" });
  expect((await sequencer.head()).elements[recordId]).toMatchObject({ rule: { privateNotes: [note.privateNote], publicNote: "Allowed" } });
});

it("protects withheld fields on whole-record rewrites, deletion and undo after losing access", async () => {
  const { sequencer, save } = await model();
  expect(await save({ type: "add_local_rule", rule })).toMatchObject({ status: "committed" });
  const made = await save(note);
  if (made.status !== "committed") throw new Error("Note did not save");
  const rewrite = { type: "edit_local_rule", ruleId: rule.ruleId, rule: { ...rule, title: "New title" } } as const;
  const undo = { type: "undo", revision: made.revision } as const;
  expect(await save(rewrite, true)).toMatchObject(denied);
  expect(await save({ type: "delete_local_rules", ruleIds: [rule.ruleId] }, true)).toMatchObject(denied);
  expect(await save(undo, true)).toMatchObject(denied);
  expect((await sequencer.head()).elements[recordId]).toMatchObject({ rule: { privateNotes: [note.privateNote], title: rule.title } });
  expect(await save(undo)).toMatchObject({ status: "committed" });
  expect(await save(rewrite, true)).toMatchObject({ status: "committed" });
});
