/**
 * @jest-environment node
 *
 * #1121: a named stack whose pipe is deleted dropped out of the stack list
 * (the plumbing read and `plumbing.manageStack` "list") but still held its
 * number, and a new name with that number was refused as if the stack were
 * there. The read now lists it with its id and why it is lost, and the
 * refusal says the stack has lost its pipe and how to point it at one again.
 */
import { stacksOf, stacksRead } from "../src";
import { stackRisers, STACK_SAN, STACK_VENT } from "../../bim-kernel/__tests__/fixtures/stack-risers";

describe("#1121 a named stack whose pipe is deleted", () => {
  function lostStack() {
    const b = stackRisers();
    const all = stacksOf(b.head.elements).stacks;
    const san = all.find((s) => s.systemId === STACK_SAN.id);
    const vent = all.find((s) => s.systemId === STACK_VENT.id);
    if (!san || !vent) throw new Error("fixture stacks");
    b.ok({ type: "name_stacks", stacks: [{ stackId: "stk-a", pipeId: san.key, number: "B-01", name: "Kitchen stack" }, { stackId: "stk-b", pipeId: vent.key, number: "V-01" }] });
    b.ok({ type: "delete_elements", ids: [san.key], policy: "disconnect" });
    return { b, san, vent };
  }

  it("is listed with its id, number, the pipe it named and why, so a script can point it at a pipe again", () => {
    const { b, san } = lostStack();
    const read = stacksRead(b.head);
    expect(read.stacks?.map((s) => s.number)).not.toContain("B-01");
    expect(read.stacks_lost).toEqual(["Stack B-01's pipe was deleted or redrawn; pick its pipe again"]);
    expect(read.stacks_lost_rows).toEqual([{ stack_id: "stk-a", number: "B-01", name: "Kitchen stack", pipe_id: san.key, lost: "Stack B-01's pipe was deleted or redrawn; pick its pipe again" }]);
  });

  it("a new stack with its number is refused naming the lost stack and how to re-point or remove it", () => {
    const { b, san } = lostStack();
    const left = stacksOf(b.head.elements).stacks.find((s) => s.systemId === STACK_SAN.id && !s.record);
    if (!left) throw new Error("the rest of the stack");
    expect(b.refused({ type: "name_stacks", stacks: [{ stackId: "stk-c", pipeId: left.key, number: "B-01" }] })).toBe(
      `Stack B-01 already exists, but its pipe ${san.key} was deleted or redrawn. Point it at one of the stack's pipes (edit_stack stk-a with pipeId; in a script, plumbing.manageStack action "edit"), or remove its name (delete_stacks) first`,
    );
    expect(b.refused({ type: "edit_stack", stackId: "stk-b", number: "B-01" })).toMatch(/^Stack B-01 already exists, but its pipe .* was deleted or redrawn\./);
  });

  it("pointing it at a remaining piece brings it back under its number", () => {
    const { b } = lostStack();
    const left = stacksOf(b.head.elements).stacks.find((s) => s.systemId === STACK_SAN.id && !s.record);
    if (!left) throw new Error("the rest of the stack");
    b.ok({ type: "edit_stack", stackId: "stk-a", pipeId: left.key });
    const read = stacksRead(b.head);
    expect(read.stacks_lost).toBeUndefined();
    expect(read.stacks_lost_rows).toBeUndefined();
    expect(read.stacks?.find((s) => s.stack_id === "stk-a")?.number).toBe("B-01");
  });

  it("a stack whose pipe is there is still refused as before", () => {
    const { b } = lostStack();
    expect(b.refused({ type: "edit_stack", stackId: "stk-a", number: "V-01" })).toBe("Stack V-01 already exists. Give this one another number, or renumber stack V-01 first");
  });
});
