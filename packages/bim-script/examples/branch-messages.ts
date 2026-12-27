/**
 * Leave a message for the agent on another branch, read theirs and reply.
 *
 * Each agent writes only on its own branch. A question's `askOf` names the
 * branch it is for. Others read it from their own branch before any merge, and
 * the model summary mentions it. A reply to a question on another branch is
 * kept on yours, so nobody's branch changes under them.
 *
 * On Showcase (`npm run demo`), sheet G-713 walks through it: the "GC busway
 * coordination" branch asks "MEP option: 2N CRAH study" about CRAH-1.
 *
 * Read the messages (changes nothing):
 *   npm run example -- branch-messages
 * Ask, on your own branch:
 *   parameters: { step: "ask", to: "Mechanical", text: "What amperage does the unit need?", about: "<element id>" }
 * Reply:
 *   parameters: { step: "reply", questionId: "<id from the read>", text: "42 A at 460 V." }
 */
import { branches, defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["question", "question_answer", "question_reply"], branchQuestions: true },
  parameters: {
    step: {
      type: "choice", label: "Step", default: "read",
      choices: [
        { value: "read", label: "Read messages" },
        { value: "ask", label: "Ask another branch" },
        { value: "reply", label: "Reply" },
      ],
    },
    to: { type: "text", label: "Branch the question is for", default: "", maxLength: 60 },
    text: { type: "text", label: "Message", default: "", maxLength: 400 },
    about: { type: "text", label: "Element it is about (the first level when empty)", default: "", maxLength: 120 },
    questionId: { type: "text", label: "Question to reply to", default: "", maxLength: 120 },
  },
  notes: { publicNote: "Coordinate with the other branches of this model." },
  run(ctx, p) {
    if (p.step === "ask") {
      const about = p.about || ctx.model.levels()[0]?.id;
      if (!about) {
        ctx.report("Nothing asked", "Name an element the question is about.");
        return;
      }
      ctx.report("Asked", documents.addQuestion(ctx, { text: p.text, askOf: p.to, elementIds: [about] }));
      return;
    }
    if (p.step === "reply") {
      ctx.report("Replied", documents.replyQuestion(ctx, { questionId: p.questionId, text: p.text }));
      return;
    }
    const read = branches.questions(ctx);
    if (!read) {
      ctx.report("Messages", "This model has no other branches to read.");
      return;
    }
    ctx.report("Messages", {
      note: read.note,
      waiting: read.waiting,
      shown: `${read.questions.length} of ${read.total}`,
      questions: read.questions.map((q) => ({
        id: q.id, waiting: q.waiting, branch: q.line.name, for: q.askOf, from: q.askedBy, text: q.text, about: q.elementIds,
        replies: q.replies.map((r) => ({ branch: r.line.name, who: r.who, did: r.did, text: r.text })),
      })),
      notRead: read.notRead,
    });
  },
});
