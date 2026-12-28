/**
 * @jest-environment node
 *
 * A stack's building drain taken to a sewer connection: the stored sanitary
 * flow should still count toward the drain, as it does while the drain's low
 * end is open.
 */
import { asElementId, DEFAULT_SETTINGS, executeCommand, fieldText, gravityOutfallNode, partNode, type Command, type ElementId, type ModelState } from "../src";
import { installFirstPartyPacks } from "../src/packs";
import { PLUMBING_GAS_PACK, outfallConnectionCommands, outfallWalk } from "@permitzip/bim-pack-plumbing";
import { STACK_TOTALS, stackLoadPointCommand, threeStoreyStack } from "./fixtures/three-storey-stack";

const FT = 304.8;

describe("a drain taken to a sewer connection", () => {
  beforeAll(() => installFirstPartyPacks([PLUMBING_GAS_PACK]));

  it("counts sanitary load toward the sewer connection, not up the stack", () => {
    let head: ModelState = { modelId: "sc", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const ok = (c: Command) => {
      const r = executeCommand(head, c);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      head = r.model;
    };
    const flow = (id: string) => {
      const el = head.elements[id];
      if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
      return el.flow;
    };
    const { setup, points } = threeStoreyStack();
    for (const c of setup) ok(c);
    ok(stackLoadPointCommand(points));

    // The fixture as built: the drain's low end is open, and the load counts toward it.
    const legs = ["stack-s1", "stack-s2", "stack-s3", "stack-s4", "bd-s1", "bd-s2"];
    expect(legs.map(flow)).toEqual([0, 10, 20, 30, 30, 30]);

    // Plumbing > Systems > Sewer connection: a new manhole past the drain's open end.
    const plan = outfallConnectionCommands(head, "bd-s2", { kind: "new", partId: "mh-1", mark: "SMH-1", invertMm: -8 * FT, rimMm: 0 }, "sc");
    if ("refused" in plan) throw new Error(plan.refused);
    for (const c of plan.first) ok(c);
    const next = plan.next?.(head) ?? [];
    if ("refused" in next) throw new Error(next.refused);
    for (const c of next) ok(c);

    // The drainage walk ends at the manhole.
    expect(outfallWalk(head, "san-L1-s1" as ElementId).outfall?.elementId).toBe("mh-1");

    // The stored flow should not change direction because the drain now ends at a manhole.
    // Before the fix this read [30, 30, 20, 10, 0, 0, 0].
    expect([...legs, "sc-s1"].map(flow)).toEqual([0, 10, 20, 30, 30, 30, STACK_TOTALS.dfuBase]);
    expect(fieldText(head.elements, "sc-s1", "pipe.flow")).toBe("30 DFU");
    expect(fieldText(head.elements, "stack-s1", "pipe.flow")).toBe("");

    // The "Carries…" walk (Properties, pipe.carries.dfu) roots at the manhole too.
    expect(["stack-s1", "stack-s4", "bd-s2", "sc-s1"].map((id) => fieldText(head.elements, id, "pipe.carries.dfu"))).toEqual(["0", "30", "30", "30"]);
  });

  it("chooses the lowest registered invert, breaking ties by node id regardless of traversal order", () => {
    let head: ModelState = { modelId: "roots", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const apply = (command: Command) => {
      const result = executeCommand(head, command);
      if (!result.ok) throw new Error(result.error.message);
      head = result.model;
    };
    threeStoreyStack().setup.forEach(apply);
    const plan = outfallConnectionCommands(head, "bd-s2", { kind: "new", partId: "mh", mark: "SMH", invertMm: null, rimMm: 0 }, "sc");
    if ("refused" in plan) throw new Error(plan.refused);
    plan.first.forEach(apply);
    const next = plan.next?.(head) ?? [];
    if ("refused" in next) throw new Error(next.refused);
    next.forEach(apply);
    const mh = head.elements.mh;
    if (mh?.kind !== "part") throw new Error("Missing sewer connection");
    const a = partNode("a", "in");
    const b = partNode("b", "in");
    const unknown = partNode("mh", "in");
    const candidates = {
      ...head.elements,
      a: { ...mh, id: asElementId("a"), values: { sewer_invert: -400 } },
      b: { ...mh, id: asElementId("b"), values: { sewer_invert: -600 } },
    };
    expect(gravityOutfallNode(candidates, [unknown, a, b])).toBe(b);
    expect(gravityOutfallNode(candidates, [unknown, "stack-s1"])).toBe(unknown);
    const tied = { ...candidates, a: { ...candidates.a, values: { sewer_invert: -600 } } };
    expect(gravityOutfallNode(tied, [b, a, unknown])).toBe(a);
  });
});
