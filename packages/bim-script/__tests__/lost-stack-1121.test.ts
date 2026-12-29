/**
 * @jest-environment node
 *
 * #1121: `plumbing.manageStack` "list" dropped a named stack whose pipe was
 * deleted, though the stack kept its number. It now returns it under `lost`
 * with its id, so a script can point it at a remaining pipe.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { stacksOf } from "@permitzip/bim-pack-plumbing";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, plumbing, runScript, sliceModel, type ScriptContext } from "../src";
import { stackRisers, STACK_SAN } from "../../bim-kernel/__tests__/fixtures/stack-risers";

installFirstPartyAddOns();

async function listed(b: ReturnType<typeof stackRisers>, recordsOnly = false) {
  let out: ReturnType<typeof plumbing.manageStack> | null = null;
  const script = defineScript({ kind: "route", reads: recordsOnly ? { kinds: ["vertical_run"] } : { all: true }, parameters: {}, run: (ctx: ScriptContext) => {
    out = plumbing.manageStack(ctx, { action: "list" });
    ctx.report("list", out);
  } });
  await runScript(script, { slice: { ...sliceModel(b.head, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "lost-stack-1121" });
  if (!out) throw new Error("list did not run");
  return out as ReturnType<typeof plumbing.manageStack>;
}

describe("#1121 manageStack list keeps a stack whose pipe was deleted", () => {
  it("lists it under lost with its id and number; a stack with its pipe has no lost entry", async () => {
    const b = stackRisers();
    const san = stacksOf(b.head.elements).stacks.find((s) => s.systemId === STACK_SAN.id);
    if (!san) throw new Error("fixture stack");
    b.ok({ type: "name_stacks", stacks: [{ stackId: "stk-a", pipeId: san.key, number: "B-01" }] });
    // A named, intact stack is not lost just because the script omitted its pipe.
    await expect(listed(b, true)).rejects.toThrow(/run_segment/);
    const intact = await listed(b);
    expect(intact.lost).toBeUndefined();
    expect(intact.stacks).toContainEqual(expect.objectContaining({ stack_id: "stk-a" }));

    b.ok({ type: "delete_elements", ids: [san.key], policy: "disconnect" });
    const after = await listed(b);
    expect(after.lost).toEqual([{ stack_id: "stk-a", number: "B-01", pipe_id: san.key, lost: "Stack B-01's pipe was deleted or redrawn; pick its pipe again" }]);
    expect((after.stacks ?? []).map((s) => (s as { number: string }).number)).not.toContain("B-01");
  });
});
