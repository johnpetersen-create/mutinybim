/**
 * @jest-environment node
 *
 * #1297: a stack's rooms code (`serves`) was capped at 24 characters, the
 * limit of a system letter, so a stack serving several rooms
 * ("K/L/B1/B2/MBR/PWD/LAUND/MECH") was refused, and the refusal gave zod's
 * bare reason. It now takes up to 60 characters, as a stack's name does, and a
 * longer one is refused with the limit in words.
 */
import { commandIssueMessage, commandSchema, type Command } from "@permitzip/bim-kernel";
import { stackAt, stacksOf, type StackView } from "../src";
import { STACK_SAN, stackRisers } from "../../bim-kernel/__tests__/fixtures/stack-risers";

const LONG = "K/L/B1/B2/MBR/PWD/LAUND/MECH"; // 28 characters
const SIXTY = "B101/B102/B103/B104/B201/B202/B203/B204/B301/B302/B303/B3041"; // 60 characters

/** What the tool server and the editor send through: the command schema, and its refusal in words. */
function check(command: Command): string | null {
  const parsed = commandSchema.safeParse(command);
  return parsed.success ? null : commandIssueMessage(parsed.error, command);
}

function sanitary(b: ReturnType<typeof stackRisers>): StackView {
  const s = stacksOf(b.head.elements).stacks.find((x) => x.systemId === STACK_SAN.id);
  if (!s) throw new Error("no sanitary stack");
  return s;
}

describe("a stack's rooms code (#1297)", () => {
  it("names a stack with a rooms code longer than 24 characters, and prints it whole in the tag", () => {
    const b = stackRisers();
    const san = sanitary(b);
    expect(LONG.length).toBeGreaterThan(24);
    const name: Command = { type: "name_stacks", stacks: [{ stackId: "stk-a", pipeId: san.key, number: "19", serves: LONG }] };
    expect(check(name)).toBeNull();
    b.ok(name);
    const s = stackAt(b.head.elements, san.key);
    expect(s?.servesCode).toBe(LONG);
    expect(s?.tag).toBe(`4"//S/${LONG}//19`);
  });

  it("edits a stack's rooms code to 60 characters, and back to the derived code with null", () => {
    const b = stackRisers();
    const san = sanitary(b);
    b.ok({ type: "name_stacks", stacks: [{ stackId: "stk-a", pipeId: san.key, number: "19", serves: "K/L" }] });
    expect(SIXTY.length).toBe(60);
    const edit: Command = { type: "edit_stack", stackId: "stk-a", serves: SIXTY };
    expect(check(edit)).toBeNull();
    b.ok(edit);
    expect(stackAt(b.head.elements, san.key)?.servesCode).toBe(SIXTY);
    b.ok({ type: "edit_stack", stackId: "stk-a", serves: null });
    expect(stackAt(b.head.elements, san.key)?.servesTyped).toBe(false);
  });

  it("refuses a rooms code over 60 characters and says the limit", () => {
    const tooLong = `${SIXTY}X`;
    expect(check({ type: "edit_stack", stackId: "stk-a", serves: tooLong })).toBe("serves: the rooms code is at most 60 characters; shorten it");
    expect(check({ type: "name_stacks", stacks: [{ stackId: "stk-b", pipeId: "p", serves: tooLong }] })).toBe("stacks.0.serves: the rooms code is at most 60 characters; shorten it");
  });

  it("still holds a system letter to 24 characters, and says so", () => {
    expect(check({ type: "edit_stack", stackId: "stk-a", systemCode: "S".repeat(24) })).toBeNull();
    expect(check({ type: "edit_stack", stackId: "stk-a", systemCode: "S".repeat(25) })).toBe("systemCode: the code is at most 24 characters; shorten it");
  });
});
