/**
 * @jest-environment node
 *
 * Agents on separate branches of one model leave each other messages. Each
 * writes only on their own branch, and reads what the others hold that theirs
 * doesn't: questions open there, and replies to the questions asked here.
 */
import { commandSchema, executeCommand, questionRecordsOf, questionReplyRef, questionReplyTarget, questionsFromOtherLines, withUpgradePolicy, type Actor, type Command, type ModelState, type QuestionLine } from "../src";
import { floor } from "./g7-fixtures";

const ANA: Actor = { id: "agent:user-ana:run-1", name: "Ana's agent", kind: "agent" };
const BEN: Actor = { id: "agent:user-ben:run-2", name: "Ben's agent", kind: "agent" };

let clock = 0;
function run(m: ModelState, actor: Actor, ...commands: Command[]): ModelState {
  for (const command of commands) {
    clock += 1;
    const at = new Date(Date.UTC(2026, 10, 2, 9, 0, clock)).toISOString();
    const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command), { actorId: actor.id, actor, at }));
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}
const ask = (questionId: string, text: string, askOf: string, more: object = {}): Command =>
  ({ type: "add_question", questions: [{ questionId, text, askOf, anchor: { elementIds: ["W-12"] }, ...more }] }) as Command;
/** A reply kept on the replier's branch: the question as asked, answered there, naming the original. */
const replyElsewhere = (id: string, lineId: string, questionId: string, text: string): Command[] =>
  [ask(id, "Reply", "Electrical", { externalRefs: [questionReplyRef(lineId, questionId)] }), { type: "answer_question", questionId: id, answer: text } as Command];

const main = (elements: ModelState["elements"]): QuestionLine => ({ id: "main", name: "Main", elements });
const electrical = (elements: ModelState["elements"]): QuestionLine => ({ id: "b-elec", name: "Electrical", elements });
const mechanical = (elements: ModelState["elements"]): QuestionLine => ({ id: "b-mech", name: "Mechanical", elements });

describe("questions on other lines of a model", () => {
  const start = floor();

  it("finds a question asked on another branch, for this branch by name or id", () => {
    const elec = run(start, ANA, ask("q-e1", "Which circuit feeds the unit?", "mechanical"), ask("q-e2", "Is the wall rated?", "Architect"), ask("q-e3", "Where does the unit go?", "b-mech"));
    const read = questionsFromOtherLines(mechanical(start.elements), [main(start.elements), electrical(elec.elements)]);
    expect(read).toMatchObject({ total: 3, waiting: 2 });
    expect(read.questions.map((q) => [q.id, q.forThisLine, q.waiting, q.line.name])).toEqual([
      ["q-e1", true, true, "Electrical"],
      ["q-e3", true, true, "Electrical"],
      ["q-e2", false, false, "Electrical"],
    ]);
    expect(read.questions[0]).toMatchObject({ askedBy: expect.any(String), elementIds: ["W-12"], replies: [] });
    // The asker's own branch, and one that already merged it, have nothing new to read.
    expect(questionsFromOtherLines(electrical(elec.elements), [main(start.elements), mechanical(start.elements)]).total).toBe(0);
    expect(questionsFromOtherLines(mechanical(elec.elements), [main(elec.elements), electrical(elec.elements)]).total).toBe(0);
  });

  it("brings a reply back to the asker without writing on their branch, and stops when they close the question", () => {
    const elec = run(start, ANA, ask("q-e1", "Which circuit feeds the unit?", "Mechanical"));
    const mech = run(start, BEN, ...replyElsewhere("r-1", "b-elec", "q-e1", "Circuit 14, 208 V."));
    expect(mech.elements["q-e1"]).toBeUndefined();
    expect(questionReplyTarget(mech.elements["r-1"] as never)).toEqual({ lineId: "b-elec", questionId: "q-e1" });

    const forAsker = questionsFromOtherLines(electrical(elec.elements), [main(start.elements), mechanical(mech.elements)]);
    expect(forAsker).toMatchObject({ total: 1, waiting: 1 });
    expect(forAsker.questions[0]).toMatchObject({ id: "q-e1", onThisLine: true, replies: [{ text: "Circuit 14, 208 V.", line: { name: "Mechanical" } }] });
    // The replier no longer has it waiting. The asker speaks again, and it is.
    const others = (e: ModelState) => [main(start.elements), electrical(e.elements)];
    expect(questionsFromOtherLines(mechanical(mech.elements), others(elec))).toMatchObject({ total: 1, waiting: 0 });
    const again = run(elec, ANA, { type: "reply_question", questionId: "q-e1", text: "Is it dedicated?" } as Command);
    expect(questionsFromOtherLines(mechanical(mech.elements), others(again))).toMatchObject({ waiting: 1, questions: [{ replies: [{ text: "Is it dedicated?" }] }] });
    expect(questionsFromOtherLines(electrical(again.elements), [main(start.elements), mechanical(mech.elements)]).waiting).toBe(0);

    const closed = run(elec, ANA, { type: "answer_question", questionId: "q-e1", answer: "Circuit 14." } as Command);
    expect(questionsFromOtherLines(electrical(closed.elements), [main(start.elements), mechanical(mech.elements)]).total).toBe(0);
    expect(questionsFromOtherLines(mechanical(mech.elements), others(closed)).total).toBe(0);
  });

  it("shows only what is new about a question every branch started with, and never a stale copy", () => {
    const base = run(start, ANA, ask("q-m", "Is the shaft fixed?", "Structural"));
    const mech = run(base, BEN, { type: "reply_question", questionId: "q-m", text: "We need 2 ft more." } as Command);
    const read = questionsFromOtherLines({ ...electrical(base.elements), inherited: new Set(["q-m"]) }, [main(base.elements), mechanical(mech.elements)]);
    // Asked on Main, so nobody waits for the electrical branch.
    expect(read).toMatchObject({ total: 1, waiting: 0, questions: [{ id: "q-m", onThisLine: true, replies: [{ text: "We need 2 ft more.", line: { id: "b-mech" } }] }] });
    // Answered on Main since: the open copy on a branch that hasn't rebased isn't news to a branch without it.
    const answered = run(base, ANA, { type: "answer_question", questionId: "q-m", answer: "Yes." } as Command);
    expect(questionsFromOtherLines(electrical(start.elements), [main(answered.elements), mechanical(base.elements)]).total).toBe(0);
  });

  it("keeps the ones waiting when it cuts the list, and says how many there were", () => {
    let elec = start;
    for (let i = 0; i < 30; i++) elec = run(elec, ANA, ask(`q-${i}`, `Note ${i}`, "Architect"));
    elec = run(elec, ANA, ask("q-last", "For you", "Mechanical"));
    for (let i = 0; i < 5; i++) elec = run(elec, ANA, { type: "reply_question", questionId: "q-last", text: `More ${i}` } as Command);
    const read = questionsFromOtherLines(mechanical(start.elements), [electrical(elec.elements)], { questions: 4 });
    expect(read).toMatchObject({ total: 31, waiting: 1 });
    expect(read.questions).toHaveLength(4);
    expect(read.questions[0]).toMatchObject({ id: "q-last", earlierReplies: 2, replies: [{ text: "More 2" }, { text: "More 3" }, { text: "More 4" }] });
    expect(questionsFromOtherLines(mechanical(start.elements), [electrical(elec.elements)], { askOf: "structural" }).questions.map((q) => q.id)).toEqual(["q-last"]);
  });

  it("needs only a line's question records, and carries none of its private notes", () => {
    const elec = run(start, ANA, ask("q-e1", "Which circuit?", "Mechanical"));
    const withNote = { ...elec.elements, "q-e1": { ...elec.elements["q-e1"]!, privateNotes: [{ partyId: "ana", text: "internal only" }] } } as ModelState["elements"];
    const records = questionRecordsOf(withNote);
    expect(Object.keys(records)).toEqual(["q-e1"]);
    const read = questionsFromOtherLines(mechanical(start.elements), [electrical(records)]);
    expect(read.total).toBe(1);
    expect(JSON.stringify(read)).not.toContain("internal only");
  });
});
