/**
 * @jest-environment node
 *
 * #2273: the trade-neutral plan of a BCF 3.0 topic per question, which the
 * `bcf` writer and the G-980 form both read. Empty and omitted lists differ;
 * names resolve by id or number and an ambiguous number is refused; authors
 * are display names, never account ids; a stored date the model can't read is
 * named, not invented; a question pinned to a point has no subjects, which is
 * fine; a plan view is listed as a drawing, not a viewpoint.
 */
import { bcfTopicPlans, isBcfDateTime, commandSchema, executeCommand, withUpgradePolicy, type Actor, type Command, type ModelState } from "../src";
import { floor } from "./g7-fixtures";

const RAO: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };
let clock = 0;
function run(m: ModelState, command: Command, actor: Actor = RAO): ModelState {
  clock += 1;
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command), { actorId: actor.id, actor, at: new Date(Date.UTC(2026, 11, 2, 9, 0, clock)).toISOString() }));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}

function model(): ModelState {
  let m = floor("bcf-topics");
  m = run(m, { type: "create_view", viewId: "plan-1", name: "Level 1 plan", viewType: "floor_plan", props: { level: "Level 1" } } as Command);
  m = run(m, {
    type: "add_question",
    questions: [
      { questionId: "q-a", number: "Q-10", text: "Is office 101 an office?", askOf: "Architect", anchor: { elementIds: ["S101"], documentRefs: [{ kind: "view", id: "plan-1" }] } },
      { questionId: "q-b", number: "Q-2", text: "Is the corridor 2 m?", askOf: "Architect", anchor: { point: { levelId: "L1", position: { x: 1000, y: 1000 } } } },
      { questionId: "q-c", number: "Q-3", text: "Duplicate number on purpose.", askOf: "Owner", anchor: { elementIds: ["S102"] } },
    ],
  } as Command);
  // Two copies merged from different lines can share a number; the command refuses it, the stored records can hold it.
  const c = m.elements["q-c"]!;
  return { ...m, elements: { ...m.elements, "q-c": { ...c, number: "Q-2" } as never } };
}

describe("#2273 BCF topic plans", () => {
  it("omitted lists every question by number; empty is refused; a name resolves by id or number; an ambiguous number is refused", () => {
    const m = model();
    expect(bcfTopicPlans(m).map((t) => t.questionId)).toEqual(["q-b", "q-c", "q-a"]);
    expect(() => bcfTopicPlans(m, { questions: [] })).toThrow("Name at least one question");
    expect(bcfTopicPlans(m, { questions: ["Q-10", "q-b", "q-a"] }).map((t) => t.questionId)).toEqual(["q-a", "q-b"]);
    expect(() => bcfTopicPlans(m, { questions: ["Q-2"] })).toThrow("Q-2 is the number of 2 questions (q-b, q-c)");
    expect(() => bcfTopicPlans(m, { questions: ["nope", " "] })).toThrow('No question in this model is "nope", a blank name.');
  });

  it("names the asker by display name, gives a point-pinned question no subjects, and lists a plan view as a drawing, not a viewpoint", () => {
    const m = model();
    const [b, , a] = bcfTopicPlans({ ...m, settings: { ...m.settings, unitSystem: "imperial" } });
    expect(a).toMatchObject({ title: "Q-10 Is office 101 an office?", creationAuthor: "J. Rao", assignedTo: "Architect", elementIds: ["S101"], viewpoint: null });
    // A plan is a drawing the question names, not a camera: it is listed, and no viewpoint is claimed.
    expect(a!.viewpointProblem).toBeNull();
    expect(a!.documents.join(" ")).toContain("Level 1 plan");
    expect(JSON.stringify(a)).not.toContain("user-rao");
    expect(b?.description).toContain('Pin on Level 1 at model X 39.37", Y 39.37".');
    expect(b).toMatchObject({ elementIds: [], missingElementIds: [], viewpoint: null, viewpointProblem: null, topicStatus: "Open" });
  });

  it("names a comment date the model can't read rather than inventing one", () => {
    let m = run(model(), { type: "reply_question", questionId: "q-a", text: "See the plan." } as Command);
    const reply = Object.values(m.elements).find((e) => (e.kind as string) === "question_reply") as unknown as { id: string; reply: Record<string, unknown> };
    m = { ...m, elements: { ...m.elements, [reply.id]: { ...reply, reply: { ...reply.reply, at: "last tuesday" } } as never } };
    const [topic] = bcfTopicPlans(m, { questions: ["q-a"] });
    expect(topic!.comments).toEqual([expect.objectContaining({ text: "See the plan.", date: null, author: "J. Rao" })]);
    expect(topic!.problems.join(" ")).toContain("last tuesday");
  });
});

it("accepts calendar dates with seconds and an XML Schema zone, including the offset boundary", () => {
  for (const valid of ["2024-02-29T21:05:00+14:00", "2026-12-25T08:02:05.125-04:30", "2024-02-29T24:00:00Z", "2026-12-31T24:00:00.000-14:00"]) expect(isBcfDateTime(valid)).toBe(true);
  for (const invalid of ["2025-02-29T24:00:00Z", "2026-01-31T24:00:00.01Z", "2026-01-31T24:00:01Z", "2026-12-25T24:00:00+14:01", "0000-03-01T24:00:00Z"]) expect(isBcfDateTime(invalid)).toBe(false);
  for (const invalid of ["2026-02-29T21:00:00Z", "2026-12-26T21:00Z", "2026-12-26T21:00:00-14:01", "2026-12-26T21:00:00+15:00"]) expect(isBcfDateTime(invalid)).toBe(false);
});
