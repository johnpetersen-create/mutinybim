/**
 * @jest-environment node
 *
 * #2273 import slice: the preview reads a GlobalId back to a record by the
 * same rule the IFC writer gives one (`preferredIfcGlobalId`), so a BCF file
 * our export wrote comes back to the same questions and elements. Checked
 * like for like: every GlobalId the IFC export wrote for a record equals the
 * kernel's rule, and a file written by `writeBcf` matches every topic to its
 * question, every component to its element and every comment to its record.
 */
import { bcfImportCommands, bcfImportPlan, commandSchema, executeCommand, preferredIfcGlobalId, projectNamespace, readBcfFile, withUpgradePolicy, type Actor, type Command, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, writeBcf } from "../src";
import { PROJECT_ID, syntheticModel } from "./c5i-model";

const TIME = "2026-12-27T09:00:00Z";
const project = { id: PROJECT_ID, name: "Synthetic kitchen" };
const RAO: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };
let clock = 0;
function run(m: ModelState, command: Command): ModelState {
  clock += 1;
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command), { actorId: RAO.id, actor: RAO, at: new Date(Date.UTC(2026, 11, 1, 9, 0, clock)).toISOString() }));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}

function withQuestions(): ModelState {
  let m = syntheticModel();
  m = run(m, {
    type: "create_3d_view", viewId: "view-3d-bcf", name: "Fryer coordination", projection: "orthographic",
    camera: { eye: { x: 8000, y: -6000, z: 7000 }, target: { x: 2000, y: 1000, z: 1000 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 6000 },
  } as Command);
  m = run(m, { type: "add_question", questions: [
    { questionId: "q-fryer", number: "Q-1", text: "Can the fryer move 300 mm east?", askOf: "Architect", anchor: { elementIds: ["fryer-1", "wall-1"], documentRefs: [{ kind: "view", id: "view-3d-bcf" }] } },
    { questionId: "q-panel", number: "Q-2", text: "Is panel P1 fine?", askOf: "Electrical", anchor: { elementIds: ["panel-p1"] } },
  ] } as Command);
  m = run(m, { type: "reply_question", questionId: "q-fryer", text: "Which side of the hood?" } as Command);
  m = run(m, { type: "answer_question", questionId: "q-fryer", answer: "Yes, 300 mm east is fine.", outcome: "clarification" } as Command);
  return m;
}

describe("#2273 BCF import against our own export", () => {
  it("gives every record the GlobalId the IFC export wrote for it", () => {
    const m = withQuestions();
    const ns = projectNamespace(PROJECT_ID);
    const written = exportIfc({ model: m, project, timeStamp: TIME }).report.globalIds;
    const ids = Object.keys(written).filter((id) => m.elements[id]);
    expect(ids.length).toBeGreaterThan(3);
    for (const id of ids) expect([id, preferredIfcGlobalId(m.elements[id]!, ns)]).toEqual([id, written[id]]);
  });

  it("matches a file our export wrote: every topic to its question, every component to its element, every comment to its record; applying it changes nothing", () => {
    const m = withQuestions();
    const bcf = writeBcf({ model: m, project, timeStamp: TIME });
    const plan = bcfImportPlan(m, readBcfFile(bcf.bytes), { projectId: PROJECT_ID });
    expect(plan.problems).toEqual([]);
    expect(plan.projectMatch).toBe("same");
    expect(plan.topics.map((t) => [t.question?.questionId, t.question?.by, t.action]).sort()).toEqual([["q-fryer", "export topic GUID", "nothing"], ["q-panel", "export topic GUID", "nothing"]]);
    // Topics come in folder (GUID) order.
    const fryer = plan.topics.find((t) => t.question?.questionId === "q-fryer")!;
    // Components come from the viewpoint (Q-2 has none: its GlobalIds are in the description, not read back).
    expect(fryer.elements.map((e) => e.elementId).sort()).toEqual(bcf.topics[0]!.components.map((c) => c.elementId).sort());
    expect(fryer.unmatchedGlobalIds).toEqual([]);
    expect(fryer.comments.every((c) => c.inModel !== null)).toBe(true);
    expect(bcfImportCommands(plan, () => "unused")).toEqual([]);
  });

  it("in another project's namespace, says so and matches nothing it can't prove", () => {
    const m = withQuestions();
    const bcf = writeBcf({ model: m, project, timeStamp: TIME });
    const plan = bcfImportPlan(m, readBcfFile(bcf.bytes), { projectId: "another-project" });
    expect(plan.projectMatch).toBe("other");
    expect(plan.topics.every((t) => t.question === null)).toBe(true);
  });
});
